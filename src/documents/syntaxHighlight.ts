import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { detectLanguage, highlightLines } from "../highlighter";
import { rangeSyntaxDecorations } from "../highlight/decorations";
import { MAX_HIGHLIGHT_CHARS } from "../highlight/languages";

const setSyntax = StateEffect.define<DecorationSet>();
const syntax = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    value = value.map(transaction.changes);
    for (const effect of transaction.effects) if (effect.is(setSyntax)) value = effect.value;
    return value;
  },
  provide: field => EditorView.decorations.from(field),
});

/** Lines highlighted ahead of the viewport so small scrolls need no new request. */
const VIEWPORT_MARGIN_LINES = 40;

/** Use the same TextMate tokens and Dark+ colors as the original file and diff previews. */
export function documentSyntaxHighlight(path: string) {
  return [
    // Suppress minimalSetup's default palette while keeping language parsing/indentation.
    syntaxHighlighting(HighlightStyle.define([])),
    syntax,
    ViewPlugin.fromClass(class {
      private timer: ReturnType<typeof setTimeout> | undefined;
      private sequence = 0;
      private destroyed = false;
      private running = false;
      private ready = false;
      /** Tokens per line number for the current document version. */
      private cache = new Map<number, import("../highlighter").LineTokens>();
      private cachedDoc: Text | null = null;
      constructor(private view: EditorView) { this.schedule(0); }
      update(update: ViewUpdate) {
        if (update.docChanged) this.schedule(120);
        else if (update.viewportChanged) this.schedule(40);
      }
      private schedule(delay: number) {
        clearTimeout(this.timer);
        const sequence = ++this.sequence;
        this.ready = false;
        this.timer = setTimeout(() => { this.ready = true; if (!this.running) void this.highlight(sequence); }, delay);
      }
      /** Visible line range plus margin, or null when the document is too large to highlight. */
      private target(): [number, number] | null {
        const doc = this.view.state.doc;
        if (doc.length > MAX_HIGHLIGHT_CHARS || doc.lines === 0) return null;
        let from = doc.lines, to = 1;
        for (const range of this.view.visibleRanges) {
          from = Math.min(from, doc.lineAt(range.from).number);
          to = Math.max(to, doc.lineAt(Math.min(range.to, doc.length)).number);
        }
        return [Math.max(1, from - VIEWPORT_MARGIN_LINES), Math.min(doc.lines, to + VIEWPORT_MARGIN_LINES)];
      }
      private async highlight(sequence: number) {
        this.running = true; this.ready = false;
        const doc = this.view.state.doc;
        try {
          if (this.cachedDoc !== doc) { this.cachedDoc = doc; this.cache.clear(); }
          const range = this.target();
          if (!range) {
            this.view.dispatch({ effects: setSyntax.of(Decoration.none) });
            return;
          }
          const [from, to] = range;
          const missing: number[] = [];
          for (let line = from; line <= to; line++) if (!this.cache.has(line)) missing.push(line);
          if (missing.length) {
            // One request covers the contiguous span of unknown lines; the
            // worker returns tokens only for that span instead of the whole file.
            const start = missing[0], end = missing[missing.length - 1];
            const text = doc.sliceString(doc.line(start).from, doc.line(end).to);
            const tokens = await highlightLines(text, detectLanguage(path));
            if (this.destroyed || sequence !== this.sequence || this.view.state.doc !== doc) return;
            for (let line = start; line <= end; line++) this.cache.set(line, tokens?.[line - start] ?? []);
          }
        } finally {
          this.running = false;
        }
        if (this.destroyed) return;
        if (sequence !== this.sequence || this.view.state.doc !== doc) {
          if (this.ready) void this.highlight(this.sequence);
          return;
        }
        const current = this.target() ?? [1, 1];
        this.view.dispatch({ effects: setSyntax.of(rangeSyntaxDecorations(this.cache, doc, current[0], current[1])) });
      }
      destroy() { this.destroyed = true; clearTimeout(this.timer); }
    }),
  ];
}
