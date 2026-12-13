import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Compartment, EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap, lineNumbers, type DecorationSet } from "@codemirror/view";
import { minimalSetup } from "codemirror";
import { historyField, historyKeymap, indentWithTab, invertedEffects, isolateHistory, redo } from "@codemirror/commands";
import { MergeView } from "@codemirror/merge";
import { detectLanguage } from "../highlighter";
import { rawDocumentField, restoreDocumentEndings, subscribeDocumentContent, updateDocument, type DocumentModel } from "../documents/store";
import { documentSyntaxHighlight } from "../documents/syntaxHighlight";
import { FindWidget } from "./FindWidget";
import { DEFAULT_FIND_OPTIONS, compileFindRegex, findMatchesInLine, type FindQueryOptions } from "../utils/inFileSearch";
import { registerFindHandler } from "../utils/findBridge";
import type { EditorTab } from "../types";

const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "#1f1f1f", color: "#cccccc" },
  ".cm-scroller": { overflow: "auto", fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace", fontSize: "12.5px", lineHeight: "20px" },
  ".cm-content": { padding: "8px 0", caretColor: "#fff" },
  ".cm-line": { padding: "0 14px" },
  ".cm-gutters": { backgroundColor: "#1f1f1f", color: "#858585", borderRight: "1px solid #2b2b2b" },
  ".cm-lineNumbers .cm-gutterElement": { minWidth: "42px" },
  "&.cm-focused": { outline: "none" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "#264f78" },
  ".document-find": { backgroundColor: "#765319" },
  ".document-find-active": { backgroundColor: "#a06519", outline: "1px solid #e2c08d" },
}, { dark: true });
const setSearchMarks = StateEffect.define<DecorationSet>();
const searchMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, transaction) => {
    value = value.map(transaction.changes);
    for (const effect of transaction.effects) if (effect.is(setSearchMarks)) value = effect.value;
    return value;
  },
  provide: field => EditorView.decorations.from(field),
});

async function language(path: string): Promise<Extension> {
  switch (detectLanguage(path)) {
    case "typescript": case "tsx": case "javascript": case "jsx": return (await import("@codemirror/lang-javascript")).javascript({ typescript: /\.tsx?$/.test(path), jsx: /\.[jt]sx$/.test(path) });
    case "json": case "jsonc": return (await import("@codemirror/lang-json")).json();
    case "html": case "vue": case "svelte": return (await import("@codemirror/lang-html")).html();
    case "css": case "scss": case "less": return (await import("@codemirror/lang-css")).css();
    case "markdown": return (await import("@codemirror/lang-markdown")).markdown();
    case "rust": return (await import("@codemirror/lang-rust")).rust();
    case "python": return (await import("@codemirror/lang-python")).python();
    case "yaml": return (await import("@codemirror/lang-yaml")).yaml();
    case "xml": return (await import("@codemirror/lang-xml")).xml();
    case "sql": return (await import("@codemirror/lang-sql")).sql();
    default: return [];
  }
}
interface Props { doc: DocumentModel; wrap: boolean; original?: string; activeTab?: EditorTab | null; readOnly?: boolean; onSelectLine?: (line: number) => void }
export function DocumentCodeEditor({ doc, wrap, original, activeTab, readOnly = false, onSelectLine }: Props) {
  const contentVersion = useSyncExternalStore(fn => subscribeDocumentContent(doc.key, fn), () => doc.contentRevision);
  const host = useRef<HTMLDivElement>(null), view = useRef<EditorView | null>(null);
  const leftView = useRef<EditorView | null>(null);
  const configuration = useRef({ wrap: new Compartment(), leftWrap: new Compartment(), syntax: new Compartment(), permission: new Compartment() });
  const props = useRef({ onSelectLine }); props.current = { onSelectLine };
  const [findOpen, setFindOpen] = useState(false), [focusNonce, setFocusNonce] = useState(0);
  const [options, setOptions] = useState<FindQueryOptions>(DEFAULT_FIND_OPTIONS), [index, setIndex] = useState(0);
  const [dismissedHighlight, setDismissedHighlight] = useState(false);
  const query = findOpen ? options : !dismissedHighlight ? activeTab?.searchHighlight : undefined;
  const compiled = useMemo(() => query ? compileFindRegex(query) : {regex: null, error: null}, [query]);
  const matches = useMemo(() => {
    const result: {from: number; to: number; side: "left" | "right"}[] = [];
    if (!compiled.regex) return result;
    const sources: ["left" | "right", string][] = original === undefined ? [["right", doc.text]] : [["left", original.replace(/\r\n/g, "\n")], ["right", doc.text]];
    for (const [side, text] of sources) {
      let offset = 0;
      for (const line of text.split("\n")) {
        for (const match of findMatchesInLine(line, compiled.regex)) if (result.length < 5000) result.push({from: offset + match.start, to: offset + match.end, side});
        offset += line.length + 1;
      }
    }
    return result;
  }, [compiled, original, doc.key, doc.generation, contentVersion]);
  const active = matches.length ? Math.min(index, matches.length - 1) : 0;
  useLayoutEffect(() => {
    if (!host.current) return;
    const config = configuration.current;
    const rawField = rawDocumentField(doc);
    const extensions: Extension[] = [minimalSetup, lineNumbers(), theme, keymap.of([{key: "Mod-Shift-z", run: redo, preventDefault: true}, ...historyKeymap, indentWithTab]),
      config.wrap.of(wrap ? EditorView.lineWrapping : []), config.syntax.of([]), searchMarks, documentSyntaxHighlight(doc.path),
      config.permission.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
      rawField,
      invertedEffects.of(transaction => transaction.docChanged && !readOnly ? [restoreDocumentEndings.of(transaction.startState.field(rawField))] : []),
      EditorView.contentAttributes.of({ "aria-label": original === undefined ? "文件内容编辑器" : "工作区内容编辑器" }),
      EditorView.updateListener.of(update => {
        if (!readOnly) {
          for (const transaction of update.transactions) updateDocument(doc, transaction, transaction.state.field(rawField));
          doc.state = update.state;
        }
        if (update.selectionSet) props.current.onSelectLine?.(update.state.doc.lineAt(update.state.selection.main.head).number);
      }),
    ];
    if (doc.state) extensions.push(historyField.init(() => doc.state!.field(historyField)));
    const selection = doc.state?.selection;
    let merge: MergeView | undefined;
    if (original !== undefined) {
      merge = new MergeView({ parent: host.current,
        a: { doc: original.replace(/\r\n/g, "\n"), extensions: [minimalSetup, lineNumbers(), theme, searchMarks, documentSyntaxHighlight(doc.path), EditorState.readOnly.of(true), EditorView.editable.of(false), config.leftWrap.of(wrap ? EditorView.lineWrapping : [])] },
        b: { doc: doc.normalized, selection, extensions }, gutter: true, highlightChanges: true,
      });
      view.current = merge.b;
      leftView.current = merge.a;
      merge.dom.style.height = "100%";
      merge.dom.style.overflow = "auto";
    } else view.current = new EditorView({ parent: host.current, state: EditorState.create({doc: doc.normalized, selection, extensions}) });
    const editor = view.current;
    editor.dispatch({annotations: isolateHistory.of("full")});
    editor.scrollDOM.scrollTop = doc.scrollTop; editor.scrollDOM.scrollLeft = doc.scrollLeft;
    void language(doc.path).then(extension => { if (view.current === editor) { editor.dispatch({effects: config.syntax.reconfigure(extension)}); if (merge) merge.a.dispatch({effects: StateEffect.appendConfig.of(extension)}); } }).catch(() => { /* Editing remains available if a language chunk fails to load. */ });
    return () => {
      if (!readOnly && doc.normalized.eq(editor.state.doc)) { doc.state = editor.state; doc.scrollTop = editor.scrollDOM.scrollTop; doc.scrollLeft = editor.scrollDOM.scrollLeft; }
      view.current = null; leftView.current = null; if (merge) merge.destroy(); else editor.destroy();
    };
    // Mounts preserve document selection and history across both editor surfaces.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.key, doc.generation, original, readOnly]);
  useEffect(() => {
    view.current?.dispatch({ effects: configuration.current.wrap.reconfigure(wrap ? EditorView.lineWrapping : []) });
    leftView.current?.dispatch({ effects: configuration.current.leftWrap.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap]);
  useEffect(() => {
    const editor = view.current; if (!editor) return;
    for (const [side, pane] of [["left", leftView.current], ["right", editor]] as const) {
      const decorations = matches.flatMap((match, i) => match.side === side ? [Decoration.mark({class: findOpen && i === active ? "document-find-active" : "document-find"}).range(match.from, match.to)] : []);
      pane?.dispatch({effects: setSearchMarks.of(Decoration.set(decorations, true))});
    }
  }, [contentVersion, doc.generation, original, readOnly, options, findOpen, active, activeTab?.searchHighlight, dismissedHighlight]);
  const openFind = (query?: string) => {
    const editor = leftView.current?.hasFocus ? leftView.current : view.current; const selection = editor?.state.selection.main;
    const selected = selection && editor?.state.sliceDoc(selection.from, selection.to);
    setOptions(previous => ({...previous, query: query ?? (selected && !selected.includes("\n") ? selected : previous.query || activeTab?.searchHighlight?.query || "")}));
    setFindOpen(true); setFocusNonce(n => n + 1);
  };
  const navigate = (direction: number) => {
    const next = matches.length ? (active + direction + matches.length) % matches.length : 0; setIndex(next);
    const match = matches[next]; if (match) (match.side === "left" ? leftView.current : view.current)?.dispatch({effects: EditorView.scrollIntoView(match.from, {y: "center"})});
  };
  useEffect(() => {
    if (!readOnly) registerFindHandler(openFind);
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement)?.closest('[role="dialog"], .modal-backdrop') || event.isComposing) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") { event.preventDefault(); openFind(); }
      if (findOpen && event.key === "F3") { event.preventDefault(); navigate(event.shiftKey ? -1 : 1); }
      if (findOpen && event.key === "Escape") { event.preventDefault(); setFindOpen(false); setDismissedHighlight(true); view.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => { if (!readOnly) registerFindHandler(null); window.removeEventListener("keydown", onKey); };
  });
  useEffect(() => {
    const editor = view.current; if (!editor || !activeTab?.targetLine) return;
    const line = editor.state.doc.line(Math.max(1, Math.min(editor.state.doc.lines, activeTab.targetLine)));
    const at = Math.min(line.to, line.from + Math.max(0, (activeTab.targetColumn ?? 1) - 1));
    editor.dispatch({ selection: {anchor: at}, effects: EditorView.scrollIntoView(at, {y: "center"}) });
    setDismissedHighlight(false);
  }, [activeTab?.jumpNonce, activeTab?.targetLine]);
  useEffect(() => { setIndex(0); }, [options]);
  useEffect(() => {
    const match = matches[active];
    if (findOpen && match) (match.side === "left" ? leftView.current : view.current)?.dispatch({effects: EditorView.scrollIntoView(match.from, {y: "center"})});
  }, [options, findOpen, active]);
  return <div className="relative min-h-0 flex-1 overflow-hidden">
    <FindWidget open={findOpen} options={options} onOptionsChange={setOptions} totalMatches={matches.length} activeIndex={active} regexError={compiled.error} focusNonce={focusNonce}
      onNext={() => navigate(1)} onPrev={() => navigate(-1)} onClose={() => { setFindOpen(false); setDismissedHighlight(true); view.current?.focus(); }} />
    <div ref={host} className="h-full min-h-0" />
  </div>;
}
