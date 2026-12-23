import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { detectLanguage, openSyntaxSession, type LineTokens, type SyntaxSession } from "../highlighter";
import { rangeSyntaxDecorations } from "../highlight/decorations";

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

/** Use the same incremental TextMate tokens and Dark+ colors as file previews. */
export function documentSyntaxHighlight(path: string) {
  const lang = detectLanguage(path);
  return [
    // Suppress minimalSetup's default palette while keeping language parsing/indentation.
    syntaxHighlighting(HighlightStyle.define([])),
    syntax,
    ViewPlugin.fromClass(class {
      private timer: ReturnType<typeof setTimeout> | undefined;
      private sequence = 0;
      private destroyed = false;
      private session: SyntaxSession | null = null;
      private sessionDoc: Text | null = null;
      constructor(private view: EditorView) { this.schedule(0); }
      update(update: ViewUpdate) {
        if (update.docChanged) {
          // Parser state belongs to the old text. Reset now so an in-flight
          // response cannot decorate the edited document after it resolves.
          this.session?.close();
          this.session = null;
          this.sessionDoc = null;
          this.schedule(120);
        }
        else if (update.viewportChanged) this.schedule(40);
      }
      private schedule(delay: number) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.highlight(), delay);
      }
      /** Visible line range plus margin, as one-based inclusive CodeMirror line numbers. */
      private target(): [number, number] | null {
        const doc = this.view.state.doc;
        if (doc.lines === 0) return null;
        let from = doc.lines, to = 1;
        for (const range of this.view.visibleRanges) {
          from = Math.min(from, doc.lineAt(range.from).number);
          to = Math.max(to, doc.lineAt(Math.min(range.to, doc.length)).number);
        }
        return [Math.max(1, from - VIEWPORT_MARGIN_LINES), Math.min(doc.lines, to + VIEWPORT_MARGIN_LINES)];
      }
      private async highlight() {
        if (this.destroyed) return;
        const doc = this.view.state.doc;
        if (this.sessionDoc !== doc) {
          this.session?.close();
          this.session = lang ? openSyntaxSession(lang, doc.toString()) : null;
          this.sessionDoc = doc;
        }
        const session = this.session;
        const range = this.target();
        if (!session || !range) {
          this.view.dispatch({ effects: setSyntax.of(Decoration.none) });
          return;
        }
        const sequence = ++this.sequence;
        const [from, to] = range;
        try {
          const tokens = await session.requestRange(from - 1, to - 1);
          if (
            this.destroyed
            || this.session !== session
            || sequence !== this.sequence
            || this.view.state.doc !== doc
          ) return;
          if (!tokens) {
            this.view.dispatch({ effects: setSyntax.of(Decoration.none) });
            return;
          }
          const byLine = new Map<number, LineTokens>();
          for (let index = 0; index < tokens.length; index++) {
            byLine.set(from + index, tokens[index]);
          }
          this.view.dispatch({
            effects: setSyntax.of(rangeSyntaxDecorations(byLine, doc, from, to)),
          });
        } catch {
          if (!this.destroyed && this.session === session && this.view.state.doc === doc) {
            this.view.dispatch({ effects: setSyntax.of(Decoration.none) });
          }
        }
      }
      destroy() {
        this.destroyed = true;
        clearTimeout(this.timer);
        this.session?.close();
        this.session = null;
      }
    }),
  ];
}
