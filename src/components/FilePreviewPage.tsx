/**
 * 全格式只读预览页面组件（VS Code Dark Modern 100% 原子化实现）。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Lock,
  Eye,
  Code,
  Copy,
  Check,
  ExternalLink,
  RefreshCw,
  FileWarning,
  FileText,
  Image as ImageIcon,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Search,
  GitCommitHorizontal,
} from "lucide-react";
import { marked } from "marked";
import { createApi } from "../api";
import { detectLanguage, highlightLines, type LineTokens } from "../highlighter";
import { CodeLine } from "./CodeLine";
import { CodeWrapButton, useCodeWrap } from "../hooks/useCodeWrap";
import { useCodeBlame } from "../hooks/useCodeBlame";
import { useCodeRows } from "../hooks/useCodeRows";
import { usePreviewSearch } from "../hooks/usePreviewSearch";
import { useFileFindSession } from "../hooks/useFileFindSession";
import { EditorBreadcrumbs } from "./EditorBreadcrumbs";
import { FindWidget } from "./FindWidget";
import { IconButton } from "./IconButton";
import { extractSingleLineSelection } from "../utils/inFileSearch";
import { sanitizeMarkdownHtml } from "../utils/sanitizeHtml";
import { registerFindHandler } from "../utils/findBridge";
import type { EditorTab, FilePreviewResult } from "../types";
import type { FileBlameHunk } from "../historyTypes";
import { WorkspaceFilePage } from "./WorkspaceFilePage";

const OVERSCAN = 30;

interface Props {
  commitOid?: string;
  refreshNonce?: number;
  path: string | null;
  activeTab?: EditorTab | null;
  workdir?: string | null;
  onOpenFileExternal?: (path: string) => void;
  onNavigateFile?: (path: string) => void;
  onOpenImport?: (path: string) => void;
  onOpenWorkdirFile?: (path: string) => void;
  onShowToast?: (kind: "info" | "error", text: string) => void;
  onOpenFileHistory?: (path: string) => void;
  onOpenCommit?: (oid: string) => void;
}

export function FilePreviewPage(props: Props) {
  const fallback = <ReadOnlyFilePreview {...props}/>;
  return props.workdir && props.path && !props.commitOid
    ? <WorkspaceFilePage workspace={props.workdir} path={props.path} refreshNonce={props.refreshNonce ?? 0} activeTab={props.activeTab}
        onNavigateFile={props.onNavigateFile} onOpenImport={props.onOpenImport} onOpenFileExternal={props.onOpenFileExternal} onShowToast={props.onShowToast} onOpenFileHistory={props.onOpenFileHistory} onOpenCommit={props.onOpenCommit} fallback={fallback}/>
    : fallback;
}

const ReadOnlyFilePreview = React.memo(function ReadOnlyFilePreview({
  path,
  commitOid,
  refreshNonce = 0,
  activeTab = null,
  workdir = null,
  onOpenFileExternal,
  onNavigateFile,
  onOpenWorkdirFile,
  onShowToast,
  onOpenFileHistory,
  onOpenCommit,
}: Props) {
  const api = useMemo(() => createApi(workdir), [workdir]);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<FilePreviewResult | null>(null);
  const [blame, setBlame] = useState<FileBlameHunk[]>([]);
  const [blameError, setBlameError] = useState<string | null>(null);
  const [blameRetry, setBlameRetry] = useState(0);
  const [activeBlameLine, setActiveBlameLine] = useState(1);
  const [blameCard, setBlameCard] = useState<{hunk: FileBlameHunk; top: number; left: number} | null>(null);
  const [commitHighlights, setCommitHighlights] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [codeTokens, setCodeTokens] = useState<LineTokens[] | null>(null);
  const [highlighting, setHighlighting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [imageScale, setImageScale] = useState(1);
  const codeContainerRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const loadSeqRef = useRef(0);
  const scrollRafRef = useRef<number | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const wrap = useCodeWrap();
  const blameEnabled = useCodeBlame();

  // 文件内查找状态 (Ctrl+F)：查询、选项与打开状态来自工作区共享会话，
  // 当前匹配索引与滚动位置仍属于本文件视图。
  const {
    open: findOpen,
    options: findOptions,
    focusNonce: findFocusNonce,
    openFind: openSessionFind,
    closeFind: closeSessionFind,
    setOptions: setFindOptions,
  } = useFileFindSession(workdir);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [findNavNonce, setFindNavNonce] = useState(0);
  const [dismissedTabHighlight, setDismissedTabHighlight] = useState(false);

  const targetLine = activeTab?.targetLine;
  const jumpNonce = activeTab?.jumpNonce;
  const targetLineRef = useRef<number | undefined>(targetLine);
  targetLineRef.current = targetLine;

  useEffect(() => {
    setDismissedTabHighlight(false);
    setActiveMatchIdx(0);
  }, [path, jumpNonce]);

  const loadFile = useCallback(async () => {
    const reqSeq = ++loadSeqRef.current;
    if (!path) {
      setLoading(false);
      setData(null);
      setError(null);
      return;
    }
    setLoading(true);
    setData(null);
    setError(null);
    try {
      const res = commitOid ? await api.commitFilePreview(commitOid, path) : await api.readFile(path);
      if (!api.isCurrent() || reqSeq !== loadSeqRef.current) return;
      setData(res);
      setViewMode(res.is_markdown ? "preview" : "source");
      if (codeContainerRef.current) {
        codeContainerRef.current.scrollTop = 0;
        codeContainerRef.current.scrollLeft = 0;
      }
      setScrollTop(0);
    } catch (e) {
      if (!api.isCurrent() || reqSeq !== loadSeqRef.current) return;
      console.error("读取文件失败:", e);
      setError(String(e));
      setData(null);
    } finally {
      if (reqSeq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [api, path, commitOid]);

  useEffect(() => {
    void loadFile();
    return () => { loadSeqRef.current++; };
  }, [loadFile, refreshNonce]);

  useEffect(() => {
    if (!blameEnabled || !path || data?.is_binary || data?.is_image || data?.is_markdown) { setBlame([]); return; }
    let current = true;
    setBlame([]);
    setBlameError(null);
    const timer = window.setTimeout(() => {
      void api.fileBlame(commitOid ?? null, path).then(value => { if (current && api.isCurrent()) setBlame(value); }).catch(cause => { if (current && api.isCurrent()) setBlameError(String(cause)); });
    }, 0);
    return () => { current = false; window.clearTimeout(timer); };
  }, [api, commitOid, path, blameEnabled, blameRetry, data?.is_binary, data?.is_image, data?.is_markdown]);
  useEffect(() => {
    const close = (event: MouseEvent) => { if (!(event.target as HTMLElement).closest(".preview-blame-card, .preview-blame-marker")) setBlameCard(null); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setBlameCard(null); };
    window.addEventListener("mousedown", close); window.addEventListener("keydown", key);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", key); };
  }, []);
  useEffect(() => {
    if (!commitOid || !path || activeTab?.kind !== "commit-preview") { setCommitHighlights(new Set()); return; }
    let current = true;
    void api.commitFilePair(commitOid, path).then(pair => {
      if (!current || !api.isCurrent()) return;
      const changed = new Set<number>();
      for (const hunk of pair.hunks) {
        let added = false;
        for (const line of hunk.lines) if (line.kind === "addition" && line.new_lineno !== null) { changed.add(line.new_lineno); added = true; }
        if (!added && hunk.new_start > 0) changed.add(hunk.new_start);
      }
      setCommitHighlights(changed);
    }).catch(() => setCommitHighlights(new Set()));
    return () => { current = false; };
  }, [api, commitOid, path, activeTab?.id]);
  const blameByLine = useMemo(() => {
    const map = new Map<number, FileBlameHunk>();
    for (const hunk of blame) for (let line = hunk.start_line; line < hunk.start_line + hunk.line_count; line++) map.set(line, hunk);
    return map;
  }, [blame]);

  const markdownHtml = useMemo(() => {
    if (!data?.is_markdown || !data.text_content) return "";
    try {
      const rawHtml = marked.parse(data.text_content, {
        gfm: true,
        breaks: true,
      }) as string;
      return sanitizeMarkdownHtml(rawHtml);
    } catch (e) {
      console.error("Markdown 解析异常:", e);
      return "<p>Markdown 解析失败，请查看源码。</p>";
    }
  }, [data]);

  const lines = useMemo(() => {
    if (!data?.text_content) return [];
    return data.text_content.split(/\r?\n/);
  }, [data?.text_content]);
  const rowLayout = useCodeRows(lines.length, codeContainerRef, lines, wrap);

  const scrollToLineNumber = useCallback(
    (lineNumber: number) => {
      const container = codeContainerRef.current;
      if (!container || lines.length === 0) return;
      const vh = container.clientHeight > 0 ? container.clientHeight : viewportHeight;
      const totalHeight = Math.max(container.scrollHeight, rowLayout.total + 16);
      const maxTop = Math.max(0, totalHeight - vh);
      const targetTop = Math.min(
        maxTop,
        Math.max(0, (rowLayout.offsets[lineNumber - 1] ?? 0) - Math.floor(vh * 0.42)),
      );
      container.scrollTop = targetTop;
      setScrollTop(targetTop);
      return requestAnimationFrame(() => {
        const activeSpan = container.querySelector<HTMLElement>('[data-active-match="true"]');
        activeSpan?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" });
      });
    },
    [lines.length, viewportHeight, rowLayout.offsets, rowLayout.total],
  );

  // 全局搜索跳行定位（非文件内主动 Find 状态时执行）
  useEffect(() => {
    if (findOpen) return;
    if (!targetLine || !data || data.is_binary || data.is_image) return;
    let innerRaf: number | undefined;
    const outerRaf = requestAnimationFrame(() => {
      innerRaf = scrollToLineNumber(targetLine);
    });
    return () => {
      cancelAnimationFrame(outerRaf);
      if (innerRaf !== undefined) cancelAnimationFrame(innerRaf);
    };
  }, [
    findOpen,
    targetLine,
    jumpNonce,
    data?.path,
    data?.is_binary,
    data?.is_image,
    scrollToLineNumber,
  ]);

  // Markdown 仅提供富文本预览，无源码视图，因此文件内查找（依赖源码行高亮定位）暂不提供
  const canSearchText = Boolean(
    path &&
      data &&
      !data.is_binary &&
      !data.is_image &&
      !data.is_markdown &&
      data.text_content !== undefined,
  );

  const openFind = useCallback(
    (explicitQuery?: string) => {
      if (!canSearchText) return;
      const selected = explicitQuery === undefined ? extractSingleLineSelection() : "";
      const highlight = !dismissedTabHighlight ? activeTab?.searchHighlight : undefined;
      const fallback = highlight
        ? {
            query: highlight.query,
            caseSensitive: highlight.caseSensitive,
            wholeWord: highlight.wholeWord,
            useRegex: highlight.useRegex,
          }
        : null;
      // 显式命令查询 > 当前选中文本 > 已有查询 > 全局搜索高亮（仅在没有查询时）。
      openSessionFind(explicitQuery ?? (selected || undefined), fallback);
    },
    [canSearchText, activeTab?.searchHighlight, dismissedTabHighlight, openSessionFind],
  );

  // 命令面板的「在当前文件查找」通过这里请求打开查找框，不再伪造快捷键事件。
  useEffect(() => {
    registerFindHandler(openFind);
    return () => registerFindHandler(null);
  }, [openFind]);

  const effectiveFindSpec = useMemo(() => {
    if (findOpen) {
      return findOptions;
    }
    if (!dismissedTabHighlight && activeTab?.searchHighlight) {
      return {
        query: activeTab.searchHighlight.query,
        caseSensitive: activeTab.searchHighlight.caseSensitive,
        wholeWord: activeTab.searchHighlight.wholeWord,
        useRegex: activeTab.searchHighlight.useRegex,
      };
    }
    return null;
  }, [findOpen, findOptions, dismissedTabHighlight, activeTab?.searchHighlight]);

  const globalTarget = !findOpen && !dismissedTabHighlight && activeTab?.searchHighlight?.activeLine
    ? { lineNumber: activeTab.searchHighlight.activeLine, column: activeTab.searchHighlight.activeColumn }
    : null;
  const { occurrences: findOccurrences, highlightsForLine, error: findRegexError } = usePreviewSearch(
    lines, effectiveFindSpec, findOpen ? activeMatchIdx : null, globalTarget,
  );

  // 索引越界保护
  useEffect(() => {
    if (findOccurrences.length === 0) {
      if (activeMatchIdx !== 0) setActiveMatchIdx(0);
    } else if (activeMatchIdx >= findOccurrences.length) {
      setActiveMatchIdx(0);
    }
  }, [findOccurrences.length, activeMatchIdx]);

  // 查找条件变更后自动归位到当前文件第 1 处命中（若刚从全局搜索跳转来则优先对齐全局搜索行）
  useEffect(() => {
    if (!findOpen) return;
    if (findOccurrences.length === 0) {
      setActiveMatchIdx(0);
      return;
    }
    setActiveMatchIdx(0);
    setFindNavNonce((n) => n + 1);
  }, [
    findOptions.query,
    findOptions.caseSensitive,
    findOptions.wholeWord,
    findOptions.useRegex,
    findOpen,
    path,
  ]);

  const activeFindMatch =
    findOpen && findOccurrences.length > 0
      ? (findOccurrences[activeMatchIdx] ?? findOccurrences[0])
      : null;

  const goNextMatch = useCallback(() => {
    if (findOccurrences.length === 0) return;
    setActiveMatchIdx((i) => (i + 1) % findOccurrences.length);
    setFindNavNonce((n) => n + 1);
  }, [findOccurrences.length]);

  const goPrevMatch = useCallback(() => {
    if (findOccurrences.length === 0) return;
    setActiveMatchIdx((i) => (i - 1 + findOccurrences.length) % findOccurrences.length);
    setFindNavNonce((n) => n + 1);
  }, [findOccurrences.length]);

  const closeFind = useCallback(() => {
    closeSessionFind();
    setDismissedTabHighlight(true);
  }, [closeSessionFind]);

  // 文件内查找导航：滚至当前活跃命中行与水平列位置
  useEffect(() => {
    if (!findOpen || !activeFindMatch) return;
    let innerRaf: number | undefined;
    const outerRaf = requestAnimationFrame(() => {
      innerRaf = scrollToLineNumber(activeFindMatch.lineNumber);
    });
    return () => {
      cancelAnimationFrame(outerRaf);
      if (innerRaf !== undefined) cancelAnimationFrame(innerRaf);
    };
  }, [findOpen, activeFindMatch, findNavNonce, scrollToLineNumber]);

  useEffect(() => {
    const el = codeContainerRef.current;
    if (!el) return;
    const syncViewport = () => {
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
    };
    const ro = new ResizeObserver(syncViewport);
    ro.observe(el);
    syncViewport();
    return () => ro.disconnect();
  }, [data?.path, viewMode, lines.length]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const handleCodeScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = codeContainerRef.current;
      if (el) {
        setScrollTop(el.scrollTop);
        if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
      }
    });
  }, []);

  // 快捷键绑定：Ctrl+F 打开查找、F3/Shift+F3 切换命中、Esc 关闭
  useEffect(() => {
    if (!canSearchText) return;
    const onKey = (e: KeyboardEvent) => {
      const inDialog = Boolean(
        (e.target as HTMLElement | null)?.closest?.('[role="dialog"], .modal-backdrop'),
      );
      if (inDialog) return;

      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && e.key.toLowerCase() === "f") {
        if (e.defaultPrevented) return;
        e.preventDefault();
        openFind();
      } else if (e.key === "F3" && findOpen) {
        e.preventDefault();
        if (e.shiftKey) goPrevMatch();
        else goNextMatch();
      } else if (e.key === "Escape" && findOpen) {
        e.preventDefault();
        e.stopPropagation();
        closeFind();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canSearchText, findOpen, openFind, goNextMatch, goPrevMatch, closeFind]);

  useEffect(() => {
    let cancelled = false;
    if (
      !data ||
      data.is_binary ||
      data.is_image ||
      !data.text_content ||
      (data.is_markdown && viewMode === "preview")
    ) {
      setCodeTokens(null);
      setHighlighting(false);
      return;
    }

    const lang = detectLanguage(data.path);
    setHighlighting(true);
    void (async () => {
      try {
        const tokens = await highlightLines(data.text_content!, lang);
        if (!cancelled) setCodeTokens(tokens);
      } catch (e) {
        console.error("代码高亮异常:", e);
        if (!cancelled) setCodeTokens(null);
      } finally {
        if (!cancelled) setHighlighting(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [data, viewMode]);

  const handleCopy = useCallback(() => {
    if (!data?.text_content) return;
    void navigator.clipboard.writeText(data.text_content);
    setCopied(true);
    onShowToast?.("info", "已复制文件内容至剪贴板");
    window.setTimeout(() => setCopied(false), 2000);
  }, [data?.text_content, onShowToast]);

  if (!path) {
    return (
      <div className="flex items-center justify-center flex-1 h-full bg-vsc-editor text-vsc-fg-dim">
        <div className="flex flex-col items-center max-w-[440px] px-5 py-8 text-center">
          <FileText size={48} strokeWidth={1.25} className="text-vsc-fg-dim opacity-80 mb-4" />
          <h2 className="text-[18px] font-semibold text-vsc-fg m-0 mb-1.5">文件编辑与预览</h2>
          <p className="text-vsc-fg-dim m-0 text-[13px]">请在左侧文件目录中选择一个文件以开启预览标签页</p>
          <div className="flex flex-col gap-2.5 mt-6 text-left w-full">
            <div className="flex items-center gap-2.5 text-[12px] text-vsc-fg px-3 py-2 bg-vsc-inset rounded-xl">
              <Eye size={15} className="text-vsc-fg-muted shrink-0" />
              <span>Markdown 渲染：支持 GFM 表格、列表与代码块</span>
            </div>
            <div className="flex items-center gap-2.5 text-[12px] text-vsc-fg px-3 py-2 bg-vsc-inset rounded-xl">
              <Code size={15} className="text-vsc-fg-muted shrink-0" />
              <span>代码语法高亮：VS Code Dark+ 配色与行号</span>
            </div>
            <div className="flex items-center gap-2.5 text-[12px] text-vsc-fg px-3 py-2 bg-vsc-inset rounded-xl">
              <ImageIcon size={15} className="text-vsc-fg-muted shrink-0" />
              <span>图片查看：支持 PNG、JPG、SVG、WebP 透明缩放预览</span>
            </div>
            <div className="flex items-center gap-2.5 text-[12px] text-vsc-fg px-3 py-2 bg-vsc-inset rounded-xl">
              <Lock size={15} className="text-vsc-fg-muted shrink-0" />
              <span>文本文件支持编辑，使用 Ctrl+S 保存修改</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const breadcrumbTab: EditorTab = activeTab ?? {
    id: `preview:${path}`,
    kind: "preview",
    title: path.split("/").pop() ?? path,
    path,
    isReadOnly: true,
  };

  const actionsBar = (
    <>
      {commitOid && onOpenWorkdirFile && <IconButton tooltip="打开工作区文件" icon={<FileText size={13}/>} onClick={() => onOpenWorkdirFile(path)}/>}
      {blameError && <button type="button" title={blameError} className="cursor-pointer text-[10px] text-vsc-git-modified" onClick={() => setBlameRetry(n => n + 1)}>读取失败 · 重试</button>}
      {!commitOid && onOpenFileHistory && <IconButton tooltip="查看文件历史" icon={<GitCommitHorizontal size={13}/>} onClick={() => onOpenFileHistory(path)}/>}
      {canSearchText && <CodeWrapButton />}
      {canSearchText && (
        <IconButton
          tooltip="在当前文件中查找 (Ctrl+F)"
          variant={findOpen ? "active" : "ghost"}
          icon={<Search size={13} />}
          onClick={() => openFind()}
        />
      )}

      {data?.text_content && (
        <IconButton
          tooltip={copied ? "已复制内容" : "复制文件内容"}
          icon={copied ? <Check size={13} className="text-vsc-git-added" /> : <Copy size={13} />}
          onClick={handleCopy}
        />
      )}

      {!commitOid && onOpenFileExternal && <IconButton
        tooltip="外部打开"
        icon={<ExternalLink size={13} />}
        onClick={() => onOpenFileExternal?.(path)}
      />}

      <IconButton
        tooltip="刷新文件"
        align="right"
        icon={<RefreshCw size={12} className={loading ? "animate-spin" : ""} />}
        onClick={() => void loadFile()}
      />
    </>
  );

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-vsc-editor">
      <EditorBreadcrumbs
        activeTab={breadcrumbTab}
        workdir={workdir}
        onOpenFile={commitOid ? undefined : onNavigateFile}
        rightSlot={actionsBar}
      />

      <div className="flex-1 overflow-hidden min-h-0 relative bg-vsc-editor flex flex-col">
        <FindWidget
          open={findOpen && canSearchText}
          options={findOptions}
          onOptionsChange={setFindOptions}
          totalMatches={findOccurrences.length}
          activeIndex={activeMatchIdx}
          regexError={findRegexError}
          focusNonce={findFocusNonce}
          onNext={goNextMatch}
          onPrev={goPrevMatch}
          onClose={closeFind}
        />
        {loading ? (
          <div className="flex flex-col items-center justify-center h-full p-10 text-center text-vsc-fg-dim gap-2">
            <RefreshCw size={22} className="animate-spin text-vsc-fg-dim" />
            <p className="m-0 text-[13px]">正在读取文件…</p>
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center h-full p-10 text-center text-vsc-fg-dim gap-2">
            <FileWarning size={32} className="text-vsc-danger" />
            <h3 className="m-0 text-vsc-fg text-[15px]">读取文件失败</h3>
            <p className="m-0 text-[12px] text-vsc-fg-dim">{error}</p>
            <button
              type="button"
              className="mt-2 px-3 py-1.5 text-[12px] rounded-lg bg-vsc-accent hover:bg-vsc-accent-hover text-vsc-fg-on-accent border-none cursor-pointer"
              onClick={() => void loadFile()}
            >
              重试
            </button>
          </div>
        ) : !data ? null : data.is_image ? (
          <div className="flex flex-col h-full">
            <div className="flex items-center justify-center gap-1 py-1.5 bg-vsc-inset text-[11px]">
              <IconButton
                tooltip="缩小"
                icon={<ZoomOut size={13} />}
                onClick={() => setImageScale((s) => Math.max(0.2, s - 0.25))}
              />
              <span className="min-w-[44px] text-center text-[11px] text-vsc-fg font-mono">
                {Math.round(imageScale * 100)}%
              </span>
              <IconButton
                tooltip="放大"
                icon={<ZoomIn size={13} />}
                onClick={() => setImageScale((s) => Math.min(4, s + 0.25))}
              />
              <IconButton
                tooltip="还原 100%"
                icon={<Maximize2 size={12} />}
                onClick={() => setImageScale(1)}
              />
            </div>
            <div className="flex-1 flex items-center justify-center overflow-auto p-6 bg-checkerboard">
              {data.base64_content ? (
                <img
                  src={`data:${data.mime_type || "image/png"};base64,${data.base64_content}`}
                  alt={data.name}
                  style={{
                    transform: `scale(${imageScale})`,
                    transformOrigin: "center center",
                  }}
                  className="max-w-[85%] max-h-[85%] object-contain shadow-vsc-dialog rounded-lg transition-transform duration-100"
                />
              ) : (
                <div className="flex flex-col items-center gap-3 text-vsc-fg-dim">
                  <FileWarning size={36} className="text-vsc-git-modified" />
                  <p className="m-0">{commitOid ? "图片超出了内置预览大小限制（25MB）" : "图片体积较大，建议在系统查看器中浏览"}</p>
                  {!commitOid && onOpenFileExternal && <button
                    type="button"
                    className="px-3 py-1.5 text-[12px] rounded-lg bg-vsc-elevated hover:bg-vsc-hover text-vsc-fg cursor-pointer"
                    onClick={() => onOpenFileExternal?.(path)}
                  >
                    外部查看
                  </button>}
                </div>
              )}
            </div>
          </div>
        ) : data.is_binary ? (
          <div className="flex flex-col items-center justify-center h-full p-10 text-center max-w-[480px] mx-auto">
            <FileWarning size={40} className="text-vsc-git-modified" />
            <h3 className="mt-3 mb-1.5 text-[15px] text-vsc-fg">无法在内置视图中预览此文件</h3>
            <p className="m-0 text-[12.5px] text-vsc-fg-dim">
              该文件为二进制文件或超出了内置文本预览大小限制（5MB）。
            </p>
            {!commitOid && onOpenFileExternal && <div className="flex gap-3 mt-5">
              <button
                type="button"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] rounded-lg bg-vsc-elevated hover:bg-vsc-hover text-vsc-fg cursor-pointer"
                onClick={() => onOpenFileExternal?.(path)}
              >
                <ExternalLink size={14} />
                在系统默认应用中打开
              </button>
            </div>}
          </div>
        ) : data.is_markdown ? (
          <div className="h-full overflow-y-auto px-10 py-7 box-border bg-vsc-editor">
            <div
              className="markdown-body"
              dangerouslySetInnerHTML={{ __html: markdownHtml }}
            />
          </div>
        ) : (
          <div className="flex flex-1 min-h-0 overflow-hidden relative bg-vsc-editor">
            {(() => {
              const totalRows = lines.length;
              const startIndex = Math.max(0, rowLayout.indexAt(scrollTop - 8) - OVERSCAN);
              const endIndex = Math.min(totalRows, rowLayout.indexAt(scrollTop + viewportHeight) + OVERSCAN + 1);
              const paddingTop = rowLayout.offsets[startIndex];
              const paddingBottom = Math.max(0, rowLayout.total - rowLayout.offsets[endIndex]);
              const visibleLines = lines.slice(startIndex, endIndex);

              return (
                <div
                  ref={codeContainerRef}
                  onScroll={handleCodeScroll}
                  className="flex-1 min-w-0 h-full overflow-auto bg-vsc-editor relative"
                >
                  {highlighting && (
                    <div className="sticky top-0 left-0 right-0 bg-vsc-elevated text-vsc-fg-muted text-[11px] py-0.5 px-3 text-center z-20">
                      正在分析代码语法…
                    </div>
                  )}
                  <div className={`${wrap ? "w-full" : "min-w-full w-max"} py-2 font-mono text-[12.5px] leading-[20px]`}>
                    {paddingTop > 0 && <div style={{ height: paddingTop }} />}
                    {visibleLines.map((lineText, offset) => {
                      const idx = startIndex + offset;
                      const lineNumber = idx + 1;
                      const tokens = codeTokens ? codeTokens[idx] : null;
                      const isTargetRow = findOpen
                        ? activeFindMatch?.lineNumber === lineNumber
                        : !dismissedTabHighlight && targetLine === lineNumber;
                      const lineHighlights = highlightsForLine(lineNumber);
                      return (
                        <div
                          key={idx}
                          data-code-row={idx}
                          onClick={() => setActiveBlameLine(lineNumber)}
                          className={`flex min-h-[20px] items-stretch ${
                            commitHighlights.has(lineNumber)
                              ? "bg-vsc-selection/50 ring-1 ring-inset ring-vsc-fg-bright/10"
                              : isTargetRow
                              ? "bg-vsc-selection"
                              : "hover:bg-vsc-fg-bright/5"
                          }`}
                        >
                          <div
                            className={`sticky left-0 z-10 w-[54px] min-w-[54px] h-full shrink-0 text-right pr-3.5 select-none border-r border-vsc-border text-[11.5px] leading-[20px] ${
                              isTargetRow
                                ? "bg-vsc-selection text-vsc-fg-bright font-semibold"
                                : "bg-vsc-editor text-vsc-gutter"
                            }`}
                            data-line={lineNumber}
                          >
                            {lineNumber}
                          </div>
                          <div className={`relative pl-3.5 pr-5 text-vsc-fg ${wrap ? "min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre"}`}>
                            {/* 代码文本单独包一层：行归属标注不能混进代码文本，否则按整行文本定位会失败。 */}
                            <span>
                              <CodeLine
                                tokens={tokens}
                                fallback={lineText}
                                highlights={lineHighlights}
                              />
                            </span>
                            {blameEnabled && lineNumber === activeBlameLine && Boolean(lineText.trim()) && blameByLine.has(lineNumber) && <button type="button" className="preview-blame-marker ml-6 cursor-pointer border-0 bg-transparent p-0 text-[10px] italic text-vsc-gutter hover:text-vsc-fg-muted" title="查看提交信息" onClick={event => { event.stopPropagation(); const hunk = blameByLine.get(lineNumber)!; const rect = event.currentTarget.getBoundingClientRect(); setBlameCard({hunk, top: rect.bottom + 6, left: rect.left}); }}>{/^0+$/.test(blameByLine.get(lineNumber)!.oid) ? "未提交" : `${blameByLine.get(lineNumber)!.author} · ${new Date(blameByLine.get(lineNumber)!.timestamp * 1000).toLocaleDateString(undefined, {month:"2-digit",day:"2-digit"})}`}</button>}
                          </div>
                        </div>
                      );
                    })}
                    {paddingBottom > 0 && <div style={{ height: paddingBottom }} />}
                  </div>
                </div>
              );
            })()}

            {/* 查找命中鸟瞰缩略细条 */}
            {findOpen && findOccurrences.length > 0 && lines.length > 0 && (
              <div
                ref={rulerRef}
                className="relative w-[12px] shrink-0 cursor-pointer select-none border-l border-vsc-border bg-vsc-inset"
                title="点击定位到查找匹配行"
                onClick={(e) => {
                  const ruler = rulerRef.current;
                  const container = codeContainerRef.current;
                  if (!ruler || !container) return;
                  const rect = ruler.getBoundingClientRect();
                  if (rect.height <= 0) return;
                  const ratio = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
                  const targetLn = rowLayout.indexAt(ratio * rowLayout.total) + 1;
                  let bestIdx = 0;
                  let bestDist = Infinity;
                  for (let i = 0; i < findOccurrences.length; i++) {
                    const d = Math.abs(findOccurrences[i].lineNumber - targetLn);
                    if (d < bestDist) {
                      bestDist = d;
                      bestIdx = i;
                    }
                  }
                  setActiveMatchIdx(bestIdx);
                  setFindNavNonce((n) => n + 1);
                }}
              >
                {findOccurrences.slice(0, 400).map((occ, i) => {
                  const topPct = ((rowLayout.offsets[occ.lineNumber - 1] ?? 0) / Math.max(1, rowLayout.total)) * 100;
                  const isActive = i === activeMatchIdx;
                  return (
                    <div
                      key={`${occ.lineNumber}-${occ.start}-${i}`}
                      className={`pointer-events-none absolute left-[2px] right-[2px] min-h-[2px] rounded-full ${
                        isActive ? "z-10 min-h-[3px] bg-vsc-fg-bright" : "bg-vsc-fg-bright/30"
                      }`}
                      style={{ top: `${topPct}%` }}
                    />
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
      {blameCard && <div className="preview-blame-card fixed z-[100] w-[300px] rounded-xl border border-vsc-fg-bright/10 bg-vsc-elevated p-2.5 text-[11px] text-vsc-fg shadow-xl" style={{top: Math.min(blameCard.top, window.innerHeight - 180), left: Math.min(blameCard.left, window.innerWidth - 320)}}>
        <div className="font-medium">{blameCard.hunk.author}{blameCard.hunk.email ? ` <${blameCard.hunk.email}>` : ""}</div>
        <div className="mt-1 text-vsc-fg-muted">{blameCard.hunk.timestamp ? new Date(blameCard.hunk.timestamp * 1000).toLocaleString() : "未提交"}</div>
        <div className="mt-1 truncate" title={blameCard.hunk.summary}>{blameCard.hunk.summary}</div>
        <code className="mt-1 block text-[10px] text-vsc-gutter">{blameCard.hunk.oid.slice(0, 7)}</code>
        {onOpenCommit && !/^0+$/.test(blameCard.hunk.oid) && <button type="button" className="mt-2 cursor-pointer text-vsc-accent-fg hover:underline" onClick={() => { setBlameCard(null); onOpenCommit(blameCard.hunk.oid); }}>跳转到提交详情</button>}
      </div>}
    </div>
  );
});
