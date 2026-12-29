import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Compartment, EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap, lineNumbers, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";
import { minimalSetup } from "codemirror";
import { historyField, historyKeymap, indentWithTab, invertedEffects, isolateHistory, redo } from "@codemirror/commands";
import { MergeView } from "@codemirror/merge";
import { detectLanguage } from "../highlighter";
import { rawDocumentField, restoreDocumentEndings, subscribeDocumentContent, updateDocument, type DocumentModel } from "../documents/store";
import { documentSyntaxHighlight } from "../documents/syntaxHighlight";
import { FindWidget } from "./FindWidget";
import { compileFindRegex, findMatchesInLine } from "../utils/inFileSearch";
import { registerFindHandler } from "../utils/findBridge";
import { useFileFindSession } from "../hooks/useFileFindSession";
import type { EditorTab } from "../types";
import type { FileBlameHunk } from "../historyTypes";
import { EditorDiffMinimap } from "./EditorDiffMinimap";
import { diffColors } from "../utils/diffAppearance";
import { createDiffGeometry, type DiffGeometry } from "../utils/diffGeometry";
import { useResolvedTheme } from "../theme/themeStore";
import { importLinksExtension } from "../editor/importLinks";

/**
 * 编辑器基础主题只引用语义 CSS 变量，主题切换不需要重建编辑器。
 * `EditorView.darkTheme` 是 CodeMirror 的布尔 facet，由使用方放进
 * Compartment 随解析主题 reconfigure（见 DocumentCodeEditor）。
 */
export const editorTheme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--color-vsc-editor)", color: "var(--color-vsc-fg)" },
  ".cm-scroller": { overflow: "auto", fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace", fontSize: "12.5px", lineHeight: "20px" },
  ".cm-content": { padding: "8px 0", caretColor: "var(--color-vsc-fg-bright)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--color-vsc-fg-bright)" },
  ".cm-line": { padding: "0 14px", position: "relative" },
  ".cm-gutters": { backgroundColor: "var(--color-vsc-editor)", color: "var(--color-vsc-gutter)", borderRight: "1px solid var(--color-vsc-border)" },
  ".cm-lineNumbers .cm-gutterElement": { minWidth: "42px" },
  "&.cm-focused": { outline: "none" },
  ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": { backgroundColor: "var(--color-vsc-selection)" },
  ".document-find": { backgroundColor: "var(--color-vsc-find-bg)", borderRadius: "3px" },
  ".document-find-active": { backgroundColor: "var(--color-vsc-find-active-bg)", borderRadius: "3px", outline: "1px solid var(--color-vsc-find-fg)" },
  "&.cm-merge-a .cm-changedLine": { backgroundColor: diffColors.deleted.background },
  "&.cm-merge-b .cm-changedLine": { backgroundColor: diffColors.added.background },
  ".cm-insertedLine, .cm-deletedLine": { textDecoration: "none" },
  ".cm-blame-inline": { display: "inline-block", marginLeft: "1.5em", padding: "0 2px", borderRadius: "4px", color: "var(--color-vsc-fg-dim)", fontStyle: "italic", fontSize: "10px", lineHeight: "20px", whiteSpace: "nowrap", cursor: "pointer", userSelect: "none" },
});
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

class BlameWidget extends WidgetType {
  constructor(readonly label: string, readonly title: string, readonly onClick: (element: HTMLElement) => void) { super(); }
  toDOM() { const span = document.createElement("span"); span.className = "cm-blame-inline"; span.textContent = this.label; span.title = this.title; span.addEventListener("click", () => this.onClick(span)); return span; }
  eq(other: BlameWidget) { return this.label === other.label && this.title === other.title; }
}
function blameExtension(hunks: FileBlameHunk[], activeLine: number, onClick: (hunk: FileBlameHunk, element: HTMLElement) => void) {
  const byLine = new Map<number, FileBlameHunk>();
  for (const hunk of hunks) for (let line = hunk.start_line; line < hunk.start_line + hunk.line_count; line++) byLine.set(line, hunk);
  const build = (view: EditorView) => {
    const ranges = [];
    for (const {from, to} of view.visibleRanges) {
      let line = view.state.doc.lineAt(from);
      while (line.from <= to) {
        const hunk = line.number === activeLine && line.text.trim().length > 0 ? byLine.get(line.number) : undefined;
        if (hunk) {
          const pending = /^0+$/.test(hunk.oid);
          const when = new Intl.DateTimeFormat("zh-CN", {month:"2-digit", day:"2-digit"}).format(new Date(hunk.timestamp * 1000));
          const label = pending ? (hunk.timestamp ? "未提交 · " + when : "未提交") : hunk.author + " · " + when;
          const title = pending
            ? (hunk.timestamp ? "该行尚未提交 · 文件修改于 " + new Date(hunk.timestamp * 1000).toLocaleString() : "该行尚未提交")
            : hunk.author + (hunk.email ? " <" + hunk.email + ">" : "") + " · " + new Date(hunk.timestamp * 1000).toLocaleString() + " · " + hunk.summary + " · " + hunk.oid;
          ranges.push(Decoration.widget({widget:new BlameWidget(label, title, element => onClick(hunk, element)), side:1}).range(line.to));
        }
        if (line.to >= to || line.number === view.state.doc.lines) break;
        line = view.state.doc.line(line.number + 1);
      }
    }
    return Decoration.set(ranges, true);
  };
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view); }
    update(update: {view: EditorView; docChanged: boolean; viewportChanged: boolean}) { if (update.docChanged || update.viewportChanged) this.decorations = build(update.view); }
  }, {decorations: value => value.decorations});
}

export async function loadEditorLanguage(path: string): Promise<Extension> {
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
    // Shiki 只负责 .env 着色；CodeMirror 没有对应语言包，需单独声明 # 行注释供 Ctrl+/ 使用。
    case "dotenv": return EditorState.languageData.of(() => [{ commentTokens: { line: "#" } }]);
    default: return [];
  }
}
interface Props { doc: DocumentModel; wrap: boolean; original?: string; originalExists?: boolean; activeTab?: EditorTab | null; isActive?: boolean; readOnly?: boolean; onSelectLine?: (line: number) => void; onSelectBaselineLine?: (line: number) => void; blame?: FileBlameHunk[]; blameEnabled?: boolean; onOpenCommit?: (oid: string) => void; onImportActivate?: (specifier: string) => void; renderMergeOverlay?: (geometry: DiffGeometry, restoreFocus: () => void) => ReactNode }
export function DocumentCodeEditor({ doc, wrap, original, originalExists = true, activeTab, isActive = true, readOnly = false, onSelectLine, onSelectBaselineLine, blame = [], blameEnabled = true, onOpenCommit, onImportActivate, renderMergeOverlay }: Props) {
  const contentVersion = useSyncExternalStore(fn => subscribeDocumentContent(doc.key, fn), () => doc.contentRevision);
  const resolvedTheme = useResolvedTheme();
  const host = useRef<HTMLDivElement>(null), view = useRef<EditorView | null>(null);
  const leftView = useRef<EditorView | null>(null);
  const [mergeView, setMergeView] = useState<MergeView | null>(null);
  const [diffGeometry, setDiffGeometry] = useState<DiffGeometry | null>(null);
  const configuration = useRef({ wrap: new Compartment(), leftWrap: new Compartment(), syntax: new Compartment(), permission: new Compartment(), blame: new Compartment(), themeMode: new Compartment() });
  const props = useRef({ onSelectLine, onSelectBaselineLine, onImportActivate }); props.current = { onSelectLine, onSelectBaselineLine, onImportActivate };
  // Query/options/open state lives in the workspace-wide find session so switching
  // files (which remounts this editor) or diff tabs keeps the same find request.
  // The active match index is per file and resets below when the file or activity changes.
  const { open: findOpen, options, focusNonce, openFind: openSessionFind, closeFind: closeSessionFind, setOptions } = useFileFindSession(doc.workspace);
  const findActive = isActive && findOpen;
  const [index, setIndex] = useState(0);
  const [dismissedHighlight, setDismissedHighlight] = useState(false);
  const [activeLine, setActiveLine] = useState(1);
  const [blameCard, setBlameCard] = useState<{hunk: FileBlameHunk; top: number; left: number} | null>(null);
  const handleBlameClick = (hunk: FileBlameHunk, element: HTMLElement) => {
    const hostRect = host.current?.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    if (!hostRect) return;
    setBlameCard({hunk, top: rect.bottom - hostRect.top + 6, left: Math.max(8, rect.left - hostRect.left)});
  };
  const query = findActive ? options : !dismissedHighlight ? activeTab?.searchHighlight : undefined;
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
  // A different file starts with fresh view state. Only the query/options/open flag
  // is shared; a dismissed global-search highlight may apply again in the new file.
  useEffect(() => {
    setDismissedHighlight(false);
    setIndex(0);
  }, [doc.key]);
  useEffect(() => {
    if (isActive) setDismissedHighlight(false);
  }, [isActive]);
  useLayoutEffect(() => {
    if (!host.current) return;
    const config = configuration.current;
    const rawField = rawDocumentField(doc);
    const importLinks = onImportActivate && /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(doc.path)
      ? importLinksExtension({ onActivate: specifier => props.current.onImportActivate?.(specifier) })
      : [];
    const extensions: Extension[] = [minimalSetup, lineNumbers(), editorTheme, config.themeMode.of(EditorView.darkTheme.of(resolvedTheme === "dark")), keymap.of([{key: "Mod-Shift-z", run: redo, preventDefault: true}, ...historyKeymap, indentWithTab]),
      config.wrap.of(wrap ? EditorView.lineWrapping : []), config.syntax.of([]), searchMarks, documentSyntaxHighlight(doc.path),
      importLinks,
      config.permission.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
      config.blame.of(blameEnabled ? blameExtension(blame, activeLine, handleBlameClick) : []),
      rawField,
      invertedEffects.of(transaction => transaction.docChanged && !readOnly ? [restoreDocumentEndings.of(transaction.startState.field(rawField))] : []),
      EditorView.contentAttributes.of({ "aria-label": original === undefined ? "文件内容编辑器" : "工作区内容编辑器" }),
      EditorView.updateListener.of(update => {
        if (!readOnly) {
          // Selection/viewport/focus transactions carry no text change; skip them.
          if (update.docChanged) for (const transaction of update.transactions) {
            if (transaction.docChanged) updateDocument(doc, transaction, transaction.state.field(rawField));
          }
          doc.state = update.state;
        }
        if (update.selectionSet) {
          const line = update.state.doc.lineAt(update.state.selection.main.head).number;
          setActiveLine(line);
          setBlameCard(null);
          props.current.onSelectLine?.(line);
        }
      }),
    ];
    if (doc.state) extensions.push(historyField.init(() => doc.state!.field(historyField)));
    const selection = doc.state?.selection;
    let merge: MergeView | undefined;
    let mergeGeometry: (DiffGeometry & { dispose(): void }) | null = null;
    if (original !== undefined) {
      merge = new MergeView({ parent: host.current,
        a: { doc: original.replace(/\r\n/g, "\n"), extensions: [minimalSetup, ...(originalExists ? [lineNumbers()] : []), editorTheme, config.themeMode.of(EditorView.darkTheme.of(resolvedTheme === "dark")), searchMarks, documentSyntaxHighlight(doc.path), EditorState.readOnly.of(true), EditorView.editable.of(false), config.leftWrap.of(wrap ? EditorView.lineWrapping : []),
          EditorView.updateListener.of(update => {
            if (!update.selectionSet) return;
            const line = update.state.doc.lineAt(update.state.selection.main.head).number;
            props.current.onSelectBaselineLine?.(line);
          })] },
        b: { doc: doc.normalized, selection, extensions }, gutter: false, highlightChanges: false,
      });
      view.current = merge.b;
      leftView.current = merge.a;
      merge.dom.style.height = "100%";
      merge.dom.style.overflow = "auto";
      merge.dom.dataset.diffScroller = "merge";
      merge.dom.dataset.diffMode = "editable";
      if (renderMergeOverlay) {
        merge.dom.classList.add("cm-merge-with-center-rail");
        mergeGeometry = createDiffGeometry(merge, host.current);
        setDiffGeometry(mergeGeometry);
      }
      setMergeView(merge);
    } else view.current = new EditorView({ parent: host.current, state: EditorState.create({doc: doc.normalized, selection, extensions}) });
    const editor = view.current;
    // MergeView scrolls as one document; its CodeMirror views expand to their
    // full height and do not own vertical scroll state.
    const verticalScroller = merge ? merge.dom : editor.scrollDOM;
    const rememberScroll = () => { if (!readOnly) doc.scrollTop = verticalScroller.scrollTop; };
    editor.dispatch({annotations: isolateHistory.of("full")});
    verticalScroller.scrollTop = doc.scrollTop; editor.scrollDOM.scrollLeft = doc.scrollLeft;
    verticalScroller.addEventListener("scroll", rememberScroll, { passive: true });
    void loadEditorLanguage(doc.path).then(extension => { if (view.current === editor) { editor.dispatch({effects: config.syntax.reconfigure(extension)}); if (merge) merge.a.dispatch({effects: StateEffect.appendConfig.of(extension)}); } }).catch(() => { /* Editing remains available if a language chunk fails to load. */ });
    return () => {
      verticalScroller.removeEventListener("scroll", rememberScroll);
      if (!readOnly && doc.normalized.eq(editor.state.doc)) { doc.state = editor.state; doc.scrollTop = verticalScroller.scrollTop; doc.scrollLeft = editor.scrollDOM.scrollLeft; }
      mergeGeometry?.dispose();
      view.current = null; leftView.current = null; setDiffGeometry(null); setMergeView(null); if (merge) merge.destroy(); else editor.destroy();
    };
    // Mounts preserve document selection and history across both editor surfaces.
    // `original` is deliberately not a dependency: baseline updates are applied in place below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.key, doc.generation, original !== undefined, originalExists, readOnly, Boolean(renderMergeOverlay)]);
  // A refreshed baseline only replaces the read-only side's text; both editor
  // instances, the undo history and the selection of the editable side stay alive.
  useLayoutEffect(() => {
    const merge = mergeView;
    if (!merge || original === undefined) return;
    const text = original.replace(/\r\n/g, "\n");
    if (merge.a.state.doc.length === text.length && merge.a.state.doc.toString() === text) return;
    merge.a.dispatch({ changes: { from: 0, to: merge.a.state.doc.length, insert: text } });
  }, [original, mergeView]);
  useEffect(() => {
    view.current?.dispatch({ effects: configuration.current.wrap.reconfigure(wrap ? EditorView.lineWrapping : []) });
    leftView.current?.dispatch({ effects: configuration.current.leftWrap.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap]);
  useEffect(() => {
    // Only the darkTheme facet changes: content, selection, undo history and scroll stay untouched.
    const darkTheme = EditorView.darkTheme.of(resolvedTheme === "dark");
    view.current?.dispatch({ effects: configuration.current.themeMode.reconfigure(darkTheme) });
    leftView.current?.dispatch({ effects: configuration.current.themeMode.reconfigure(darkTheme) });
  }, [resolvedTheme]);
  useEffect(() => {
    const editor = view.current; if (!editor) return;
    for (const [side, pane] of [["left", leftView.current], ["right", editor]] as const) {
      const decorations = matches.flatMap((match, i) => match.side === side ? [Decoration.mark({class: findActive && i === active ? "document-find-active" : "document-find"}).range(match.from, match.to)] : []);
      pane?.dispatch({effects: setSearchMarks.of(Decoration.set(decorations, true))});
    }
  }, [contentVersion, doc.generation, original, readOnly, options, findActive, active, activeTab?.searchHighlight, dismissedHighlight]);
  const openFind = (query?: string) => {
    const editor = leftView.current?.hasFocus ? leftView.current : view.current; const selection = editor?.state.selection.main;
    const selected = selection && editor?.state.sliceDoc(selection.from, selection.to);
    const explicit = query ?? (selected && !selected.includes("\n") ? selected : undefined);
    // Keep the historical editor behaviour: a global-search highlight only
    // supplies the query when the session is empty and keeps the toggle state.
    openSessionFind(explicit ?? (!options.query ? activeTab?.searchHighlight?.query || undefined : undefined));
  };
  const navigate = (direction: number) => {
    const next = matches.length ? (active + direction + matches.length) % matches.length : 0; setIndex(next);
    const match = matches[next]; if (match) (match.side === "left" ? leftView.current : view.current)?.dispatch({effects: EditorView.scrollIntoView(match.from, {y: "center"})});
  };
  const closeFind = () => { closeSessionFind(); setDismissedHighlight(true); view.current?.focus(); };
  useEffect(() => {
    if (!isActive) return;
    if (!readOnly) registerFindHandler(openFind);
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement)?.closest('[role="dialog"], .modal-backdrop') || event.isComposing) return;
      // Ctrl+Shift+F 留给全局搜索；这里只处理不带 Shift 的文件内查找。
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "f") {
        if (event.defaultPrevented) return;
        event.preventDefault(); openFind();
      }
      if (findOpen && event.key === "F3") { event.preventDefault(); navigate(event.shiftKey ? -1 : 1); }
      if (findOpen && event.key === "Escape") { event.preventDefault(); closeFind(); }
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
  useEffect(() => {
    view.current?.dispatch({effects: configuration.current.blame.reconfigure(blameEnabled ? blameExtension(blame, activeLine, handleBlameClick) : [])});
  }, [blame, activeLine, blameEnabled]);
  useEffect(() => { setIndex(0); }, [options, doc.key, isActive]);
  useEffect(() => {
    if (!findActive) return;
    const match = matches[active];
    if (match) (match.side === "left" ? leftView.current : view.current)?.dispatch({effects: EditorView.scrollIntoView(match.from, {y: "center"})});
  }, [options, findActive, active, doc.key]);
  useEffect(() => {
    const close = (event: MouseEvent) => { if (!(event.target as HTMLElement).closest(".cm-blame-card, .cm-blame-inline")) setBlameCard(null); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setBlameCard(null); };
    window.addEventListener("mousedown", close); window.addEventListener("keydown", key);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", key); };
  }, []);
  return <div className="relative min-h-0 flex-1 overflow-hidden">
    <FindWidget open={findActive} options={options} onOptionsChange={setOptions} totalMatches={matches.length} activeIndex={active} regexError={compiled.error} focusNonce={focusNonce}
      onNext={() => navigate(1)} onPrev={() => navigate(-1)} onClose={closeFind} />
    <div className="flex h-full min-h-0">
      <div className="relative h-full min-h-0 min-w-0 flex-1">
        <div ref={host} className="h-full w-full min-w-0" />
        {original !== undefined && mergeView && diffGeometry && renderMergeOverlay?.(diffGeometry, () => mergeView.b.focus())}
      </div>
      {original !== undefined && mergeView && <EditorDiffMinimap merge={mergeView} />}
    </div>
    {blameCard && <div className="cm-blame-card absolute z-50 w-[300px] rounded-xl border border-vsc-fg-bright/10 bg-vsc-elevated p-2.5 text-[11px] text-vsc-fg shadow-xl" style={{top: Math.min(blameCard.top, 260), left: Math.min(blameCard.left, 420)}}>
      <div className="font-medium">{blameCard.hunk.author}{blameCard.hunk.email ? " <" + blameCard.hunk.email + ">" : ""}</div>
      <div className="mt-1 text-vsc-fg-muted">{blameCard.hunk.timestamp ? new Date(blameCard.hunk.timestamp * 1000).toLocaleString() : "未提交"}</div>
      <div className="mt-1 truncate text-vsc-fg" title={blameCard.hunk.summary}>{blameCard.hunk.summary}</div>
      <code className="mt-1 block text-[10px] text-vsc-gutter">{blameCard.hunk.oid.slice(0, 7)}</code>
      {onOpenCommit && !/^0+$/.test(blameCard.hunk.oid) && <button type="button" className="mt-2 cursor-pointer text-vsc-accent-fg hover:underline" onClick={() => { setBlameCard(null); onOpenCommit(blameCard.hunk.oid); }}>跳转到提交详情</button>}
    </div>}
  </div>;
}
