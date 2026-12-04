import { useEffect, useLayoutEffect, useRef } from "react";
import { basicSetup, EditorView } from "codemirror";
import { Compartment, EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, WidgetType, type DecorationSet } from "@codemirror/view";
import { detectLanguage, highlightLines } from "../highlighter";
import { MERGE_LINE_HEIGHT, type MergeLayout, type MergeSide } from "../utils/mergeLayout";

function decorationField() {
  const effect = StateEffect.define<DecorationSet>();
  const field = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, transaction) {
      value = value.map(transaction.changes);
      for (const item of transaction.effects) if (item.is(effect)) value = item.value;
      return value;
    },
    provide: field => EditorView.decorations.from(field),
  });
  return { effect, field };
}
const syntax = decorationField(), alignment = decorationField();
class Spacer extends WidgetType {
  constructor(readonly height: number) { super(); }
  eq(other: Spacer) { return this.height === other.height; }
  get estimatedHeight() { return this.height; }
  toDOM() {
    const element = document.createElement("div");
    element.className = "merge-alignment-spacer";
    element.style.height = `${this.height}px`;
    element.setAttribute("aria-hidden", "true");
    return element;
  }
  ignoreEvent() { return true; }
}
const NO_CONFLICTS: { from: number; to: number }[] = [];
export interface MergeScroll { top: number; left: number; origin: MergeSide }
export function MergeCodePane({ value, path, compare, editable = false, locked = false, onChange, scroll, onScroll, pane, reveal, layout, conflicts = NO_CONFLICTS }: {
  conflicts?: { from: number; to: number }[];
  layout: MergeLayout; compare: string; value: string; path: string; editable?: boolean; locked?: boolean;
  onChange?: (value: string) => void; scroll: MergeScroll | null;
  onScroll: (value: MergeScroll) => void; pane: MergeSide; reveal?: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const current = useRef({ onChange, onScroll });
  current.current = { onChange, onScroll };
  const syncing = useRef(false);
  const applyingValue = useRef(false);
  const permission = useRef(new Compartment());
  useLayoutEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({ doc: value, extensions: [
        basicSetup, syntax.field, alignment.field,
        permission.current.of([EditorState.readOnly.of(!editable || locked), EditorView.editable.of(editable && !locked)]),
        EditorView.updateListener.of(update => {
          if (update.docChanged && editable && !applyingValue.current) current.current.onChange?.(update.state.doc.toString());
        }),
        EditorView.domEventHandlers({ scroll: (_event, editor) => {
          if (!syncing.current) current.current.onScroll({ origin: pane, top: editor.scrollDOM.scrollTop, left: editor.scrollDOM.scrollLeft });
        } }),
        EditorView.theme({
          "&": { height: "100%", backgroundColor: "#1e1e1e", color: "#d4d4d4" },
          ".cm-scroller": { overflow: "scroll", fontFamily: "Consolas, 'Courier New', monospace", fontSize: "12px", lineHeight: `${MERGE_LINE_HEIGHT}px` },
          ".cm-content": { padding: "0", minHeight: "0" },
          ".cm-line": { height: `${MERGE_LINE_HEIGHT}px`, lineHeight: `${MERGE_LINE_HEIGHT}px`, padding: "0 4px" },
          ".cm-gutters": { backgroundColor: "#1e1e1e", color: "#6e7681", border: "none" },
          ".merge-source-change": { backgroundColor: "#29443688" },
          ".merge-result-change": { backgroundColor: "#35465e88" },
          ".merge-word-change": { backgroundColor: "#728c4655", borderRadius: "2px" },
          ".merge-unresolved": { backgroundColor: "#683b3b88", boxShadow: "inset 2px 0 #c97567" },
          ".merge-alignment-spacer": { background: "repeating-linear-gradient(135deg, #ffffff06 0px, #ffffff06 1px, transparent 1px, transparent 6px)" },
          "&.cm-focused": { outline: "none" },
        }, { dark: true }),
      ] }),
    });
    viewRef.current = view;
    return () => { view.destroy(); viewRef.current = null; };
    // Document and permissions update in place to preserve selection and undo history.
  }, [path, editable, pane]);
  useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: permission.current.reconfigure([EditorState.readOnly.of(!editable || locked), EditorView.editable.of(editable && !locked)]) });
  }, [editable, locked]);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const normalized = value.replace(/\r\n/g, "\n");
    if (view.state.doc.toString() !== normalized) {
      applyingValue.current = true;
      try { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: normalized } }); }
      finally { applyingValue.current = false; }
    }
    const doc = view.state.doc;
    const decorations: ReturnType<ReturnType<typeof Decoration.mark>["range"]>[] = [];
    for (const spacer of layout.spacers[pane]) {
      const atEnd = spacer.before >= doc.lines;
      const position = atEnd ? doc.length : doc.line(spacer.before + 1).from;
      decorations.push(Decoration.widget({ block: true, side: atEnd ? 1 : -1, widget: new Spacer(spacer.rows * MERGE_LINE_HEIGHT) }).range(position));
    }
    const other = compare.replace(/\r\n/g, "\n").split("\n");
    for (const block of layout.blocks) {
      if (pane !== "result" && !block.changed[pane]) continue;
      const range = block[pane];
      for (let line = range.from; line < range.to && line < doc.lines; line++) {
        const own = doc.line(line + 1);
        decorations.push(Decoration.line({ class: editable ? "merge-result-change" : "merge-source-change" }).range(own.from));
        const peer = block[editable ? "ours" : "result"];
        const peerIndex = peer.from + line - range.from;
        const counterpart = peerIndex < peer.to ? other[peerIndex] ?? "" : "";
        let start = 0, end = own.text.length, otherEnd = counterpart.length;
        while (start < end && start < otherEnd && own.text[start] === counterpart[start]) start++;
        while (end > start && otherEnd > start && own.text[end - 1] === counterpart[otherEnd - 1]) { end--; otherEnd--; }
        if (end > start) decorations.push(Decoration.mark({ class: "merge-word-change" }).range(own.from + start, own.from + end));
      }
    }
    for (const conflict of conflicts) {
      const offset = (position: number) => Math.min(value.slice(0, position).replace(/\r\n/g, "\n").length, doc.length);
      for (let line = doc.lineAt(offset(conflict.from)).number; line <= doc.lineAt(offset(Math.max(conflict.from, conflict.to - 1))).number; line++) {
        decorations.push(Decoration.line({ class: "merge-unresolved" }).range(doc.line(line).from));
      }
    }
    view.dispatch({ effects: alignment.effect.of(Decoration.set(decorations, true)) });
  }, [value, compare, layout, pane, editable, conflicts]);
  useEffect(() => {
    let cancelled = false;
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc;
    void highlightLines(doc.toString(), detectLanguage(path)).then(tokens => {
      if (cancelled || view.state.doc !== doc) return;
      const decorations: ReturnType<ReturnType<typeof Decoration.mark>["range"]>[] = [];
      tokens?.forEach((line, index) => {
        if (index >= doc.lines) return;
        let offset = doc.line(index + 1).from;
        for (const token of line) {
          const end = Math.min(offset + token.content.length, doc.line(index + 1).to);
          if (end > offset) decorations.push(Decoration.mark({ attributes: { style: `color:${token.color ?? "inherit"};font-style:${(token.fontStyle ?? 0) & 1 ? "italic" : "normal"};font-weight:${(token.fontStyle ?? 0) & 2 ? "bold" : "normal"};text-decoration:${(token.fontStyle ?? 0) & 4 ? "underline" : "none"}` } }).range(offset, end));
          offset = end;
        }
      });
      view.dispatch({ effects: syntax.effect.of(Decoration.set(decorations, true)) });
    });
    return () => { cancelled = true; };
  }, [value, path]);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || !scroll || scroll.origin === pane) return;
    syncing.current = true;
    view.scrollDOM.scrollTop = scroll.top;
    view.scrollDOM.scrollLeft = scroll.left;
    const frame = requestAnimationFrame(() => { syncing.current = false; });
    return () => { cancelAnimationFrame(frame); syncing.current = false; };
  }, [scroll, pane, layout]);
  useEffect(() => {
    const view = viewRef.current;
    if (!view || reveal === undefined) return;
    view.dispatch({ effects: EditorView.scrollIntoView(Math.min(value.slice(0, reveal).replace(/\r\n/g, "\n").length, view.state.doc.length), { y: "center" }) });
  }, [reveal]);
  return <div ref={host} className="h-full min-h-0 overflow-hidden text-[12px]" />;
}
