import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Compartment, EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, lineNumbers, type DecorationSet } from "@codemirror/view";
import { minimalSetup } from "codemirror";
import { MergeView } from "@codemirror/merge";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileCode,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Undo2,
} from "lucide-react";
import type { Hunk } from "../types";
import { documentKey } from "../documents/store";
import { documentSyntaxHighlight } from "../documents/syntaxHighlight";
import { compileFindRegex, findMatchesInLine } from "../utils/inFileSearch";
import { createDiffGeometry, type DiffGeometry } from "../utils/diffGeometry";
import { CodeWrapButton, useCodeWrap } from "../hooks/useCodeWrap";
import { useFileFindSession } from "../hooks/useFileFindSession";
import { useImportNavigation } from "../hooks/useImportNavigation";
import { importLinksExtension } from "../editor/importLinks";
import { EditorBreadcrumbs } from "./EditorBreadcrumbs";
import { EditorDiffMinimap } from "./EditorDiffMinimap";
import { FindWidget } from "./FindWidget";
import { IconButton } from "./IconButton";
import { editorTheme, loadEditorLanguage } from "./DocumentCodeEditor";
import { WorkdirHunkRail } from "./WorkdirHunkRail";
import type { SideBySideDiffProps } from "./SideBySideDiff";
import { useResolvedTheme } from "../theme/themeStore";

const setSearchMarks = StateEffect.define<DecorationSet>();
const searchMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, transaction) => {
    for (const effect of transaction.effects) if (effect.is(setSearchMarks)) value = effect.value;
    return value;
  },
  provide: field => EditorView.decorations.from(field),
});

function normalized(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

function replaceDocument(editor: EditorView, text: string) {
  if (editor.state.doc.toString() === text) return;
  editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } });
}

function hunkAtLine(hunks: readonly Hunk[], line: number, side: "old" | "new"): Hunk | undefined {
  return hunks.find(hunk => side === "new"
    ? hunk.new_lines === 0
      ? line === Math.max(1, hunk.new_start)
      : line >= hunk.new_start && line < hunk.new_start + hunk.new_lines
    : hunk.old_lines === 0
      ? line === Math.max(1, hunk.old_start)
      : line >= hunk.old_start && line < hunk.old_start + hunk.old_lines);
}

interface SearchMatch {
  from: number;
  to: number;
  side: "old" | "new";
}

/**
 * Immutable diffs use the same CodeMirror MergeView, editor theme, hunk rail,
 * find widget and minimap as the editable workdir diff. Only an actual working
 * file is editable; staged, commit and stash content stays read-only here.
 */
export function ReadOnlyMergeDiff({
  pair,
  loading,
  area,
  activeTab = null,
  workdir = null,
  isActive = true,
  onStageHunk,
  onUnstageHunk,
  onDiscardHunk,
  selectedHunkIndex,
  onSelectHunk,
  onStageFile,
  onOpenConflictWorkspace,
  onUnstageFile,
  onDiscardFile,
  onPrevFile,
  onNextFile,
  hasPrevFile,
  hasNextFile,
  onOpenFile,
  onOpenImport,
  onShowToast,
  onCopyPath,
}: SideBySideDiffProps) {
  const [cachedPair, setCachedPair] = useState(pair);
  useEffect(() => {
    if (pair) setCachedPair(pair);
  }, [pair]);
  const displayPair = pair ?? cachedPair;
  const isConflict = displayPair?.status === "conflicted";
  const canRenderText = Boolean(displayPair && !isConflict && !displayPair.binary && !displayPair.truncated);

  const hostRef = useRef<HTMLDivElement>(null);
  const mergeRef = useRef<MergeView | null>(null);
  const configRef = useRef<{ a: Compartment; b: Compartment } | null>(null);
  const themeScheme = useRef(new Compartment()).current;
  const resolvedTheme = useResolvedTheme();
  const [mergeView, setMergeView] = useState<MergeView | null>(null);
  const [geometry, setGeometry] = useState<DiffGeometry | null>(null);
  const wrap = useCodeWrap();
  const [copiedPath, setCopiedPath] = useState(false);
  // 同一工作区共享查找会话；隐藏的差异标签不显示查找框、不监听快捷键。
  const {
    open: findOpen,
    options: findOptions,
    focusNonce: findFocusNonce,
    openFind: openSessionFind,
    closeFind: closeSessionFind,
    setOptions: setFindOptions,
  } = useFileFindSession(workdir);
  const findActive = isActive && findOpen;
  // 只读 diff 的新侧同样允许 Ctrl/Meta+点击源码引用；旧侧保持纯只读快照。
  const importDoc = useMemo(
    () => workdir && displayPair?.path
      ? { key: documentKey(workdir, displayPair.path), path: displayPair.path }
      : null,
    [workdir, displayPair?.path],
  );
  const onImportActivate = useImportNavigation(workdir, importDoc, onOpenImport, onShowToast);
  const importActivateRef = useRef(onImportActivate);
  importActivateRef.current = onImportActivate;
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);

  const interactionRef = useRef({
    hunks: displayPair?.hunks ?? [],
    versionToken: displayPair?.version_token ?? null,
    onSelectHunk,
  });
  interactionRef.current = {
    hunks: displayPair?.hunks ?? [],
    versionToken: displayPair?.version_token ?? null,
    onSelectHunk,
  };

  // Rebuild only when the file or text-renderability changes. Content refreshes
  // are applied in place below so scroll position, find and editor geometry survive.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !displayPair || !canRenderText) return;
    const path = displayPair.path;
    const wrapA = new Compartment();
    const wrapB = new Compartment();
    const initialWrap = wrap ? EditorView.lineWrapping : [];
    const handleSelection = (side: "old" | "new", line: number) => {
      const current = interactionRef.current;
      if (!current.versionToken || !current.onSelectHunk) return;
      const hunk = hunkAtLine(current.hunks, line, side);
      if (hunk) current.onSelectHunk(hunk.index, current.versionToken);
    };
    const readOnlyExtensions = (side: "old" | "new", exists: boolean): Extension[] => [
      minimalSetup,
      ...(exists ? [lineNumbers()] : []),
      editorTheme,
      themeScheme.of(EditorView.darkTheme.of(resolvedTheme === "dark")),
      searchMarks,
      documentSyntaxHighlight(path),
      side === "new" && onOpenImport && /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(path)
        ? importLinksExtension({ onActivate: specifier => importActivateRef.current?.(specifier) })
        : [],
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      (side === "old" ? wrapA : wrapB).of(initialWrap),
      EditorView.updateListener.of(update => {
        if (!update.selectionSet) return;
        const line = update.state.doc.lineAt(update.state.selection.main.head).number;
        handleSelection(side, line);
      }),
    ];
    const merge = new MergeView({
      parent: host,
      a: { doc: normalized(displayPair.old_content), extensions: readOnlyExtensions("old", displayPair.old_exists) },
      b: { doc: normalized(displayPair.new_content), extensions: readOnlyExtensions("new", displayPair.new_exists) },
      gutter: false,
      highlightChanges: false,
    });
    mergeRef.current = merge;
    configRef.current = { a: wrapA, b: wrapB };
    merge.dom.style.height = "100%";
    merge.dom.style.overflow = "auto";
    merge.dom.classList.add("cm-merge-with-center-rail");
    merge.dom.dataset.diffScroller = "merge";
    merge.dom.dataset.diffSurface = "merge";
    merge.dom.dataset.diffMode = "readonly";
    const diffGeometry = createDiffGeometry(merge, host);
    setMergeView(merge);
    setGeometry(diffGeometry);
    void loadEditorLanguage(path).then(extension => {
      if (mergeRef.current !== merge) return;
      merge.a.dispatch({ effects: StateEffect.appendConfig.of(extension) });
      merge.b.dispatch({ effects: StateEffect.appendConfig.of(extension) });
    }).catch(() => { /* Read-only fallback highlighting remains available. */ });
    return () => {
      mergeRef.current = null;
      configRef.current = null;
      diffGeometry.dispose();
      merge.destroy();
      setMergeView(null);
      setGeometry(null);
    };
    // `wrap` changes are applied to the live editors by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayPair?.path, canRenderText, Boolean(onOpenImport)]);

  // Switch CodeMirror's base light/dark theme in both panes without rebuilding
  // the MergeView, so scroll, selection and read-only content stay untouched.
  useLayoutEffect(() => {
    const merge = mergeView;
    if (!merge) return;
    const extension = themeScheme.reconfigure(EditorView.darkTheme.of(resolvedTheme === "dark"));
    merge.a.dispatch({ effects: extension });
    merge.b.dispatch({ effects: extension });
  }, [resolvedTheme, mergeView, themeScheme]);

  useLayoutEffect(() => {
    const merge = mergeView;
    if (!merge || !displayPair || !canRenderText) return;
    replaceDocument(merge.a, normalized(displayPair.old_content));
    replaceDocument(merge.b, normalized(displayPair.new_content));
  }, [displayPair?.old_content, displayPair?.new_content, canRenderText, mergeView]);

  useEffect(() => {
    const merge = mergeRef.current;
    const config = configRef.current;
    if (!merge || !config) return;
    const extension = wrap ? EditorView.lineWrapping : [];
    merge.a.dispatch({ effects: config.a.reconfigure(extension) });
    merge.b.dispatch({ effects: config.b.reconfigure(extension) });
  }, [wrap, mergeView]);

  const canSearchDiff = Boolean(canRenderText && displayPair && (displayPair.old_content || displayPair.new_content));
  const { regex: findRegex, error: findRegexError } = useMemo(
    () => findActive ? compileFindRegex(findOptions) : { regex: null, error: null },
    [findActive, findOptions],
  );
  const matches = useMemo<SearchMatch[]>(() => {
    if (!findActive || !findRegex || !displayPair) return [];
    const result: SearchMatch[] = [];
    for (const [side, text] of [
      ["old", normalized(displayPair.old_content)],
      ["new", normalized(displayPair.new_content)],
    ] as const) {
      let offset = 0;
      for (const line of text.split("\n")) {
        for (const span of findMatchesInLine(line, findRegex)) {
          if (result.length < 5000) result.push({ from: offset + span.start, to: offset + span.end, side });
        }
        offset += line.length + 1;
      }
    }
    return result;
  }, [findActive, findRegex, displayPair?.old_content, displayPair?.new_content]);
  const activeMatch = matches.length ? Math.min(activeMatchIndex, matches.length - 1) : 0;

  useEffect(() => {
    const merge = mergeRef.current;
    if (!merge) return;
    for (const [side, editor] of [["old", merge.a], ["new", merge.b]] as const) {
      const decorations = matches.flatMap((match, index) => match.side === side
        ? [Decoration.mark({
          class: findActive && index === activeMatch ? "document-find-active" : "document-find",
        }).range(match.from, match.to)]
        : []);
      editor.dispatch({ effects: setSearchMarks.of(Decoration.set(decorations, true)) });
    }
  }, [matches, activeMatch, findActive, mergeView]);

  const openFind = useCallback((query?: string) => {
    if (!canSearchDiff || !isActive) return;
    openSessionFind(query);
  }, [canSearchDiff, isActive, openSessionFind]);

  const navigateMatch = useCallback((direction: number) => {
    if (!matches.length) return;
    const next = (activeMatch + direction + matches.length) % matches.length;
    setActiveMatchIndex(next);
    const merge = mergeRef.current;
    const match = matches[next];
    if (!merge || !match) return;
    const editor = match.side === "old" ? merge.a : merge.b;
    editor.dispatch({
      selection: { anchor: match.from },
      effects: EditorView.scrollIntoView(match.from, { y: "center" }),
    });
  }, [activeMatch, matches]);

  useEffect(() => setActiveMatchIndex(0), [findOptions, displayPair?.path, isActive]);
  useEffect(() => {
    if (!isActive || !canSearchDiff) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement | null)?.closest?.('[role="dialog"], .modal-backdrop')) return;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "f") {
        if (event.defaultPrevented) return;
        event.preventDefault();
        openFind();
      } else if (event.key === "F3" && findOpen) {
        event.preventDefault();
        navigateMatch(event.shiftKey ? -1 : 1);
      } else if (event.key === "Escape" && findOpen) {
        event.preventDefault();
        closeSessionFind();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canSearchDiff, findOpen, isActive, navigateMatch, openFind, closeSessionFind]);

  const canStageHunk = !isConflict && (area === "unstaged" || area === "untracked") && !!onStageHunk;
  const canUnstageHunk = area === "staged" && !!onUnstageHunk;
  const canDiscardHunk = !isConflict && area === "unstaged" && !!onDiscardHunk && displayPair?.status !== "untracked";
  const [pendingHunk, setPendingHunk] = useState<number | null>(null);
  const pendingRef = useRef(false);
  const runHunkAction = (index: number, action: ((hunkIndex: number) => void | Promise<void>) | undefined) => {
    if (!action || pendingRef.current || !displayPair?.version_token) return;
    pendingRef.current = true;
    setPendingHunk(index);
    onSelectHunk?.(index, displayPair.version_token);
    let result: void | Promise<void>;
    try {
      result = action(index);
    } catch (cause) {
      pendingRef.current = false;
      setPendingHunk(null);
      throw cause;
    }
    void Promise.resolve(result).catch(() => {
      /* App reports the failed Git action and refreshes the diff. */
    }).finally(() => {
      pendingRef.current = false;
      setPendingHunk(null);
    });
  };

  const handleCopyPath = useCallback(() => {
    if (!onCopyPath) return;
    onCopyPath();
    setCopiedPath(true);
    window.setTimeout(() => setCopiedPath(false), 1800);
  }, [onCopyPath]);

  const actionsSlot = displayPair ? (
    <>
      {loading && (
        <span className="mr-1 inline-flex items-center text-vsc-fg-muted" aria-label="刷新中">
          <RefreshCw size={11} className="animate-spin" />
        </span>
      )}
      {(onPrevFile || onNextFile) && (
        <>
          <IconButton tooltip="上一个变更文件 (Alt+Up)" icon={<ChevronUp size={13} strokeWidth={2} />}
            disabled={!hasPrevFile} onClick={onPrevFile} />
          <IconButton tooltip="下一个变更文件 (Alt+Down)" icon={<ChevronDown size={13} strokeWidth={2} />}
            disabled={!hasNextFile} onClick={onNextFile} />
        </>
      )}
      {canSearchDiff && (
        <IconButton tooltip="在当前对比中查找 (Ctrl+F)" variant={findOpen ? "active" : "ghost"}
          icon={<Search size={13} strokeWidth={1.75} />} onClick={() => openFind()} />
      )}
      {onOpenFile && (
        <IconButton tooltip="打开工作区文件" icon={<FileCode size={13} strokeWidth={1.75} />} onClick={onOpenFile} />
      )}
      {onCopyPath && (
        <IconButton tooltip={copiedPath ? "已复制路径" : "复制相对路径"}
          icon={copiedPath ? <Check size={12.5} className="text-vsc-git-added" /> : <Copy size={12.5} strokeWidth={1.75} />}
          onClick={handleCopyPath} />
      )}
      {area === "unstaged" && onStageFile && (
        <IconButton tooltip="暂存文件" icon={<Plus size={13} strokeWidth={2.2} />} onClick={onStageFile} />
      )}
      {area === "staged" && onUnstageFile && (
        <IconButton tooltip="取消暂存" icon={<Minus size={13} strokeWidth={2.2} />} onClick={onUnstageFile} />
      )}
      {area === "unstaged" && onDiscardFile && displayPair.status !== "untracked" && (
        <IconButton tooltip="放弃更改" variant="danger" align="right"
          icon={<Undo2 size={12.5} strokeWidth={1.85} />} onClick={onDiscardFile} />
      )}
    </>
  ) : loading ? (
    <span className="inline-flex items-center text-vsc-fg-muted" aria-label="加载中">
      <RefreshCw size={11} className="animate-spin" />
    </span>
  ) : null;

  const topBar: ReactNode = activeTab ? (
    <EditorBreadcrumbs activeTab={activeTab} workdir={workdir} rightSlot={<><CodeWrapButton />{actionsSlot}</>} />
  ) : actionsSlot ? (
    <div className="flex min-h-[26px] shrink-0 items-center justify-end gap-1 bg-vsc-editor px-3.5 py-0.5">
      <CodeWrapButton />{actionsSlot}
    </div>
  ) : null;

  if (loading && !displayPair) {
    return <div className="flex min-h-0 flex-1 flex-col bg-vsc-editor">{topBar}
      <div className="flex flex-1 flex-col items-center justify-center text-[13px] text-vsc-fg-dim">加载中…</div>
    </div>;
  }
  if (!displayPair) {
    return <div className="flex min-h-0 flex-1 flex-col bg-vsc-editor">{topBar}
      <div className="flex flex-1 flex-col items-center justify-center gap-1 text-[13px] text-vsc-fg-dim">
        <p className="m-0 text-vsc-fg">在左侧选择一个变更文件</p>
        <p className="m-0 text-[12px] text-vsc-fg-dim">右侧会显示该文件的修改前后对比</p>
      </div>
    </div>;
  }
  if (isConflict) {
    return <div className="flex min-h-0 flex-1 flex-col bg-vsc-editor">{topBar}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-vsc-fg-muted">
        <span className="font-mono text-[12px]">{displayPair.path}</span>
        <span className="text-[12px]">此文件需要在三方合并工作区中解决</span>
        <button type="button"
          className="rounded-lg bg-vsc-elevated px-3 py-1.5 font-sans text-[12px] text-vsc-fg hover:bg-vsc-hover hover:text-vsc-fg-bright"
          onClick={onOpenConflictWorkspace}>打开合并工作区…</button>
      </div>
    </div>;
  }
  if (displayPair.binary) {
    return <div className="flex min-h-0 flex-1 flex-col bg-vsc-editor">{topBar}
      <div className="flex flex-1 flex-col items-center justify-center gap-1 text-[13px] text-vsc-fg-dim">
        <p className="m-0 text-vsc-fg">二进制文件，无法以文本方式对比</p>
        <p className="m-0 font-mono text-[12px] text-vsc-fg-dim">{displayPair.path}</p>
      </div>
    </div>;
  }
  if (displayPair.truncated) {
    return <div className="flex min-h-0 flex-1 flex-col bg-vsc-editor">{topBar}
      <div className="flex flex-1 flex-col items-center justify-center gap-1 text-[13px] text-vsc-fg-dim">
        <p className="m-0 text-vsc-fg">文件过大，已跳过全文预览</p>
        <p className="m-0 text-[12px] text-vsc-fg-dim">{displayPair.path} · 共 {displayPair.additions} 行新增、{displayPair.deletions} 行删除</p>
      </div>
    </div>;
  }

  return <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-vsc-editor">
    {topBar}
    <FindWidget open={findActive && canSearchDiff} options={findOptions} onOptionsChange={setFindOptions}
      totalMatches={matches.length} activeIndex={activeMatch} regexError={findRegexError} focusNonce={findFocusNonce}
      onNext={() => navigateMatch(1)} onPrev={() => navigateMatch(-1)} onClose={closeSessionFind} />
    <div className="flex min-h-0 flex-1">
      <div className="relative h-full min-h-0 min-w-0 flex-1">
        <div ref={hostRef} className="h-full w-full min-w-0" />
        {geometry && <WorkdirHunkRail
          geometry={geometry}
          hunks={displayPair.hunks}
          enabled
          versionToken={displayPair.version_token}
          selectedHunkIndex={selectedHunkIndex}
          pending={pendingHunk !== null}
          onSelectHunk={onSelectHunk}
          onStageHunk={canStageHunk && onStageHunk ? index => runHunkAction(index, onStageHunk) : undefined}
          onUnstageHunk={canUnstageHunk && onUnstageHunk ? index => runHunkAction(index, onUnstageHunk) : undefined}
          onDiscardHunk={canDiscardHunk && onDiscardHunk ? index => runHunkAction(index, onDiscardHunk) : undefined}
          onRestoreFocus={() => mergeRef.current?.b.focus()}
        />}
      </div>
      {mergeView && <EditorDiffMinimap merge={mergeView} />}
    </div>
  </div>;
}
