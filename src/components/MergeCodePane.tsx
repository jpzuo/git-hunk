import { useEffect, useLayoutEffect, useRef } from "react";
import { minimalSetup, EditorView } from "codemirror";
import { Compartment, EditorState, Prec, RangeSet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, GutterMarker, keymap, lineNumbers, gutterLineClass, type DecorationSet } from "@codemirror/view";
import { detectLanguage, highlightLines } from "../highlighter";
import { MERGE_LINE_HEIGHT, buildMergeScrollRegions, mergeScrollTarget, type MergeLayout, type MergeScrollAnchor, type MergeSide } from "../utils/mergeLayout";
import type { MergeTextEdit } from "../utils/mergeModel";
import type { MergeFragment } from "../utils/mergeDisplay";
import { mergeColors } from "../utils/mergeAppearance";
import { MERGE_BOUNDARY_HEIGHT, type MergeBoundary, type MergeGeometry } from "../utils/mergeGeometry";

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
const syntax = decorationField(), differences = decorationField();
class ChangeGutter extends GutterMarker {
  constructor(readonly elementClass: string) { super(); }
}
const gutterEffect = StateEffect.define<RangeSet<GutterMarker>>();
const changeGutters = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, transaction) {
    value = value.map(transaction.changes);
    for (const effect of transaction.effects) if (effect.is(gutterEffect)) value = effect.value;
    return value;
  },
  provide: field => gutterLineClass.from(field),
});
export interface MergeMetrics {
  frame: number; text: string; fragments: MergeFragment[]; layout: MergeLayout; wrap: boolean; font: string;
  scrollTop: number; documentOffset: number; width: number; viewportHeight: number; geometry: MergeGeometry[];
}
export type MergeScroll = MergeScrollAnchor;
export interface MergePaneControl {
  scrollTo: (anchor: MergeScroll) => void; anchor: () => MergeScroll;
  read: (frame: number) => MergeMetrics;
}
export function MergeCodePane({ value, path, editable = false, locked = false, onChange, onScroll, pane, layout, wrap, fragments, onMeasure, onUndo, onRedo, onNavigate, onInspect, onReady }: {
  value: string; path: string; editable?: boolean; locked?: boolean; pane: MergeSide;
  layout: MergeLayout; wrap: boolean; fragments: MergeFragment[];
  onChange?: (value: string, edits: MergeTextEdit[]) => void;
  onScroll: (value: MergeScroll, immediate?: boolean) => void;
  onMeasure: () => void;
  onUndo: () => boolean; onRedo: () => boolean; onNavigate: (direction: 1 | -1) => void;
  onInspect: (position: number, x: number, y: number) => boolean;
  onReady: (pane: MergeSide, view: EditorView | null, control?: MergePaneControl) => void;
}) {
  const host = useRef<HTMLDivElement>(null), viewRef = useRef<EditorView | null>(null);
  const current = useRef({ onChange, onScroll, onMeasure, onUndo, onRedo, onNavigate, onInspect, onReady, fragments, layout, wrap, value });
  current.current = { onChange, onScroll, onMeasure, onUndo, onRedo, onNavigate, onInspect, onReady, fragments, layout, wrap, value };
  const applyingValue = useRef(false);
  const permission = useRef(new Compartment()), wrapping = useRef(new Compartment());
  const lastTop = useRef(0);
  const blockTop = (editor: EditorView, line: number) => line >= editor.state.doc.lines ? editor.contentHeight
    : editor.lineBlockAt(editor.state.doc.line(Math.max(1, line + 1)).from).top;
  const readAnchor = (editor: EditorView): MergeScroll => {
    const scrollY = () => Math.max(0, editor.scrollDOM.getBoundingClientRect().top - editor.documentTop);
    let y = scrollY(), block = editor.lineBlockAtHeight(y);
    // Resolving a pending measurement can adjust the editor's scroll position.
    const measuredY = scrollY();
    if (Math.abs(measuredY - y) > 0.01) { y = measuredY; block = editor.lineBlockAtHeight(y); }
    const line = editor.state.doc.lineAt(block.from).number - 1;
    const fraction = Math.max(0, Math.min(1, (y - block.top) / Math.max(1, block.height)));
    const regions = buildMergeScrollRegions(current.current.layout, editor.scrollDOM.clientHeight / (2 * MERGE_LINE_HEIGHT));
    for (const region of regions) {
      const top = blockTop(editor, region[pane].from), bottom = blockTop(editor, region[pane].to);
      if (y >= top && y < bottom) return { origin: pane, line, fraction, region, progress: (y - top) / (bottom - top) };
    }
    return { origin: pane, line, fraction };
  };
  const readMetrics = (editor: EditorView, frame: number): MergeMetrics => {
    const documentOffset = editor.documentTop - editor.scrollDOM.getBoundingClientRect().top;
    const viewportHeight = editor.scrollDOM.clientHeight, width = editor.scrollDOM.clientWidth;
    const text = editor.state.doc.toString();
    const valid = text === current.current.value.replace(/\r\n/g, "\n") && width > 0 && viewportHeight > 0;
    const boundary = (position: number, end: boolean, eof = false): MergeBoundary => {
      if (!valid) return { documentY: null, visibility: "unmeasured" };
      if (position < editor.viewport.from) return { documentY: null, visibility: "above" };
      if (position > editor.viewport.to) return { documentY: null, visibility: "below" };
      const block = editor.lineBlockAt(position);
      const documentY = eof ? editor.contentHeight - MERGE_BOUNDARY_HEIGHT : end ? block.bottom : block.top;
      const screenY = documentY + documentOffset;
      return { documentY, visibility: screenY < 0 ? "above" : screenY > viewportHeight ? "below" : "visible" };
    };
    const geometry = current.current.fragments.filter(fragment => fragment.pending).map(fragment => {
      const range = fragment.offsets[pane];
      const from = Math.max(0, Math.min(range.from, editor.state.doc.length)), to = Math.max(from, Math.min(range.to, editor.state.doc.length));
      const empty = from === to;
      const start = boundary(from, false, empty && fragment[pane].from >= editor.state.doc.lines);
      const end = empty ? start : boundary(to - 1, true);
      return { id: fragment.id, start, end, empty };
    });
    return { frame, text, fragments: current.current.fragments, layout: current.current.layout, wrap: current.current.wrap,
      font: editor.defaultCharacterWidth + ":" + editor.defaultLineHeight, scrollTop: editor.scrollDOM.scrollTop,
      documentOffset, width, viewportHeight, geometry };
  };
  const measure = (view: EditorView) => view.requestMeasure({
    key: current, read: () => null, write: () => current.current.onMeasure(),
  });
  const scrollTo = (anchor: MergeScroll) => {
    const view = viewRef.current;
    if (!view || anchor.origin === pane || !view.scrollDOM.clientHeight) return;
    const target = mergeScrollTarget(current.current.layout, anchor, pane);
    const top = blockTop(view, target.from), bottom = blockTop(view, target.to);
    const y = top + (bottom - top) * target.progress;
    const padding = view.documentTop - view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.scrollTop;
    view.scrollDOM.scrollTop = Math.max(0, y + padding);
    lastTop.current = view.scrollDOM.scrollTop;
  };
  useLayoutEffect(() => {
    if (!host.current) return;
    const view = new EditorView({ parent: host.current, state: EditorState.create({ doc: value, extensions: [
      minimalSetup, lineNumbers(), syntax.field, differences.field, changeGutters,
      Prec.highest(keymap.of([
        { key: "Mod-z", run: () => { current.current.onUndo(); return true; } },
        { key: "Mod-Shift-z", run: () => { current.current.onRedo(); return true; } },
        { key: "Mod-y", run: () => { current.current.onRedo(); return true; } },
        { key: "F7", run: () => { current.current.onNavigate(1); return true; } },
        { key: "Shift-F7", run: () => { current.current.onNavigate(-1); return true; } },
      ])),
      wrapping.current.of(wrap ? EditorView.lineWrapping : []),
      permission.current.of([EditorState.readOnly.of(!editable || locked), EditorView.editable.of(editable && !locked)]),
      EditorView.updateListener.of(update => {
        if (update.docChanged && editable && !applyingValue.current) {
          const edits: MergeTextEdit[] = [];
          update.changes.iterChanges((from, to, _fromB, _toB, insert) => { edits.push({ from, to, insert: insert.toString() }); });
          current.current.onChange?.(update.state.doc.toString(), edits);
        }
        if (update.geometryChanged || update.viewportChanged || update.docChanged || update.transactions.some(transaction => transaction.effects.some(effect => effect.is(differences.effect)))) measure(update.view);
      }),
      EditorView.domEventHandlers({
        contextmenu: (event, editor) => {
          if (!editable) return false;
          const position = editor.posAtCoords({ x: event.clientX, y: event.clientY });
          if (position == null) return false;
          const handled = current.current.onInspect(position, event.clientX, event.clientY);
          if (handled) event.preventDefault();
          return handled;
        },
        scroll: (_event, editor) => {
          measure(editor);
          const top = editor.scrollDOM.scrollTop;
          if (Math.abs(top - lastTop.current) < 0.5 || !editor.scrollDOM.clientHeight) { lastTop.current = top; return; }
          lastTop.current = top;
          current.current.onScroll(readAnchor(editor), true);
        },
      }),
      EditorView.theme({
        "&": { height: "100%", backgroundColor: "#1e1f22", color: "#bcbec4" },
        ".cm-scroller": { overflow: "auto", scrollbarWidth: "none", fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace", fontSize: "13px", lineHeight: MERGE_LINE_HEIGHT + "px" },
        ".cm-scroller::-webkit-scrollbar": { display: "none", width: "0", height: "0" },
        ".cm-content": { padding: "0", minHeight: "0", tabSize: "4" },
        ".cm-line": { minHeight: MERGE_LINE_HEIGHT + "px", lineHeight: MERGE_LINE_HEIGHT + "px", padding: "0 6px", overflowWrap: "anywhere" },
        ".cm-gutters": { backgroundColor: "#1e1f22", color: "#6f737a", border: "none" },
        ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 5px", minWidth: "32px" },
        ...Object.fromEntries(Object.entries(mergeColors).flatMap(([kind, colors]) => [
          [".merge-" + kind, { backgroundColor: colors.background }],
          [".merge-word-" + kind, { backgroundColor: colors.word }],
          [".merge-empty-" + kind + "::before", { backgroundColor: colors.border }],
          [".merge-empty-gutter-" + kind + "::before", { backgroundColor: colors.border }],
        ])),
        ".cm-line.merge-empty-boundary": { position: "relative" },
        ".cm-gutterElement.merge-empty-gutter": { position: "relative" },
        ".merge-empty-boundary::before, .merge-empty-gutter::before": { content: '""', position: "absolute", left: "0", right: "0", top: "0", height: MERGE_BOUNDARY_HEIGHT + "px", opacity: "0.75", pointerEvents: "none", zIndex: "2" },
        ".merge-empty-boundary.merge-empty-end::before, .merge-empty-gutter.merge-empty-end::before": { top: "auto", bottom: "0" },
        ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "transparent" },
        "&.cm-focused": { outline: "none" },
      }, { dark: true }),
    ] }) });
    viewRef.current = view; current.current.onReady(pane, view, { scrollTo, anchor: () => readAnchor(view), read: frame => readMetrics(view, frame) }); measure(view);
    const resize = new ResizeObserver(() => { if (view.scrollDOM.clientWidth) measure(view); });
    resize.observe(view.dom);
    void document.fonts.ready.then(() => { if (viewRef.current === view) measure(view); });
    return () => { resize.disconnect(); current.current.onReady(pane, null); viewRef.current = null; view.destroy(); };
  }, [path, editable, pane]);
  useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: permission.current.reconfigure([EditorState.readOnly.of(!editable || locked), EditorView.editable.of(editable && !locked)]) });
  }, [editable, locked]);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: wrapping.current.reconfigure(wrap ? EditorView.lineWrapping : []) });
    if (wrap) view.scrollDOM.scrollLeft = 0;
    measure(view);
  }, [wrap]);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const normalized = value.replace(/\r\n/g, "\n");
    if (view.state.doc.toString() !== normalized) {
      applyingValue.current = true;
      try {
        const before = view.state.doc.toString();
        let from = 0, oldEnd = before.length, newEnd = normalized.length;
        while (from < oldEnd && from < newEnd && before[from] === normalized[from]) from++;
        while (oldEnd > from && newEnd > from && before[oldEnd - 1] === normalized[newEnd - 1]) { oldEnd--; newEnd--; }
        view.dispatch({ changes: { from, to: oldEnd, insert: normalized.slice(from, newEnd) } });
      } finally { applyingValue.current = false; }
    }
    const doc = view.state.doc;
    const decorations: ReturnType<ReturnType<typeof Decoration.mark>["range"]>[] = [];
    const markers = new Map<number, GutterMarker>();
    if (wrap) for (let number = 1; number <= doc.lines; number++) {
      const line = doc.line(number), indent = Math.min(16, (line.text.match(/^\s*/)?.[0] ?? "").replace(/\t/g, "    ").length + 2);
      decorations.push(Decoration.line({ attributes: { style: "padding-left:calc(6px + " + indent + "ch);text-indent:-" + indent + "ch" } }).range(line.from));
    }
    for (const fragment of fragments) {
      if (!fragment.pending || !fragment.painted[pane]) continue;
      if (fragment.offsets[pane].from === fragment.offsets[pane].to) {
        const atEnd = fragment[pane].from >= doc.lines;
        const line = doc.line(Math.min(doc.lines, fragment[pane].from + 1));
        decorations.push(Decoration.line({ class: "merge-empty-boundary merge-empty-" + fragment.kind + (atEnd ? " merge-empty-end" : ""),
          attributes: { "data-merge-empty": String(fragment.id) } }).range(line.from));
        markers.set(line.from, new ChangeGutter("merge-empty-gutter merge-empty-gutter-" + fragment.kind + (atEnd ? " merge-empty-end" : "")));
      }
      for (let line = fragment[pane].from; line < fragment[pane].to && line < doc.lines; line++) {
        const at = doc.line(line + 1).from, className = "merge-" + fragment.kind;
        decorations.push(Decoration.line({ class: className, attributes: { "data-merge-highlight": String(fragment.id) } }).range(at));
        markers.set(at, new ChangeGutter(className));
      }
      for (const span of fragment.words[pane]) {
        const from = Math.max(0, Math.min(span.from, doc.length)), to = Math.min(span.to, doc.length);
        if (to > from) decorations.push(Decoration.mark({ class: "merge-word-" + fragment.kind }).range(from, to));
      }
    }
    view.dispatch({ effects: [differences.effect.of(Decoration.set(decorations, true)), gutterEffect.of(RangeSet.of([...markers].map(([at, marker]) => marker.range(at)), true))] });
  }, [value, layout, pane, wrap, fragments]);
  useEffect(() => {
    let cancelled = false;
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc;
    void highlightLines(doc.toString(), detectLanguage(path), "webstorm").then(tokens => {
      if (cancelled || view.state.doc !== doc) return;
      const decorations: ReturnType<ReturnType<typeof Decoration.mark>["range"]>[] = [];
      tokens?.forEach((line, index) => {
        if (index >= doc.lines) return;
        let offset = doc.line(index + 1).from;
        for (const token of line) {
          const end = Math.min(offset + token.content.length, doc.line(index + 1).to);
          if (end > offset) decorations.push(Decoration.mark({ attributes: { style: "color:" + (token.color ?? "inherit") + ";font-style:" + ((token.fontStyle ?? 0) & 1 ? "italic" : "normal") + ";font-weight:" + ((token.fontStyle ?? 0) & 2 ? "bold" : "normal") } }).range(offset, end));
          offset = end;
        }
      });
      view.dispatch({ effects: syntax.effect.of(Decoration.set(decorations, true)) });
    });
    return () => { cancelled = true; };
  }, [value, path]);
  return <div ref={host} data-merge-pane={pane} data-merge-fragments={fragments.filter(fragment => fragment.pending && fragment.painted[pane]).map(fragment => fragment.id).join(" ")} className="h-full min-h-0 min-w-0 overflow-hidden" />;
}
