import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { detectLanguage, highlightLines } from "../highlighter";
import { syntaxDecorations } from "../highlight/decorations";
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
      constructor(private view: EditorView) { this.schedule(0); }
      update(update: ViewUpdate) { if (update.docChanged) this.schedule(120); }
      private schedule(delay: number) {
        clearTimeout(this.timer);
        const sequence = ++this.sequence;
        this.ready = false;
        this.timer = setTimeout(() => { this.ready = true; if (!this.running) void this.highlight(sequence); }, delay);
      }
      private async highlight(sequence: number) {
        this.running = true; this.ready = false;
        const doc = this.view.state.doc;
        const tokens = doc.length > MAX_HIGHLIGHT_CHARS ? null : await highlightLines(doc.toString(), detectLanguage(path));
        this.running = false;
        if (!this.destroyed && sequence !== this.sequence && this.ready) void this.highlight(this.sequence);
        if (this.destroyed || sequence !== this.sequence || this.view.state.doc !== doc) return;
        this.view.dispatch({ effects: setSyntax.of(syntaxDecorations(tokens, doc)) });
      }
      destroy() { this.destroyed = true; clearTimeout(this.timer); }
    }),
  ];
}
