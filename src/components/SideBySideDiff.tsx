/**
 * VS Code Dark Modern 100% 复刻双栏 / 行内全文对比器。
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ConflictResolution, EditorTab, Hunk, HunkLine, StageArea } from "../types";
import type { ConflictBlock, FilePair } from "../historyTypes";
import { detectLanguage, highlightLines, type LineTokens } from "../highlighter";
import { CodeLine, type CodeHighlightRange } from "./CodeLine";
import { CodeWrapButton, useCodeWrap } from "../hooks/useCodeWrap";
import { useCodeRows } from "../hooks/useCodeRows";
import { EditorBreadcrumbs } from "./EditorBreadcrumbs";
import { FindWidget } from "./FindWidget";
import { registerFindHandler } from "../utils/findBridge";
import { IconButton } from "./IconButton";
import {
  compileFindRegex,
  DEFAULT_FIND_OPTIONS,
  extractSingleLineSelection,
  findMatchesInLine,
  type FindQueryOptions,
} from "../utils/inFileSearch";
import {
  ChevronUp,
  ChevronDown,
  FileCode,
  Copy,
  Check,
  Plus,
  Minus,
  Undo2,
  RefreshCw,
  Search,
} from "lucide-react";

const ROW_HEIGHT = 20;
const OVERSCAN = 25;

interface Cell {
  no: number;
  text: string;
}

interface Row {
  left: Cell | null;
  right: Cell | null;
  isContext: boolean;
  hunk?: Hunk;
  isHunkStart?: boolean;
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function hunkLinesToRows(lines: HunkLine[]): Row[] {
  const rows: Row[] = [];
  let pendingDel: HunkLine[] = [];
  let pendingAdd: HunkLine[] = [];

  const flush = () => {
    const max = Math.max(pendingDel.length, pendingAdd.length);
    for (let i = 0; i < max; i++) {
      const d = pendingDel[i];
      const a = pendingAdd[i];
      rows.push({
        left: d ? { no: d.old_lineno ?? 0, text: d.content } : null,
        right: a ? { no: a.new_lineno ?? 0, text: a.content } : null,
        isContext: false,
      });
    }
    pendingDel = [];
    pendingAdd = [];
  };

  for (const line of lines) {
    if (line.kind === "deletion") pendingDel.push(line);
    else if (line.kind === "addition") pendingAdd.push(line);
    else {
      flush();
      rows.push({
        left: { no: line.old_lineno ?? 0, text: line.content },
        right: { no: line.new_lineno ?? 0, text: line.content },
        isContext: true,
      });
    }
  }
  flush();
  return rows;
}

export function ConflictEditor({
  pair,
  onResolve,
}: {
  pair: FilePair;
  onResolve?: (
    blockIndex: number | null,
    expectedStartLine: number | null,
    resolution: ConflictResolution,
  ) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const language = useMemo(() => detectLanguage(pair.path), [pair.path]);
  const [highlighted, setHighlighted] = useState<Map<string, LineTokens[]> | null>(null);

  useEffect(() => {
    let cancelled = false;
    const content = pair.conflict_working_content;
    if (!content || pair.binary || pair.truncated || !language) {
      setHighlighted(null);
      return;
    }

    const sources: Array<[string, string]> = [["working", content]];
    for (const block of pair.conflict_blocks) {
      sources.push([`${block.index}:current`, block.current_content]);
      sources.push([`${block.index}:incoming`, block.incoming_content]);
      if (block.base_content !== null) {
        sources.push([`${block.index}:base`, block.base_content]);
      }
    }

    void Promise.all(
      sources.map(async ([key, text]) => [key, await highlightLines(text, language)] as const),
    ).then((results) => {
      if (cancelled) return;
      const tokens = new Map<string, LineTokens[]>();
      for (const [key, value] of results) {
        if (value) tokens.set(key, value);
      }
      setHighlighted(tokens);
    });

    return () => {
      cancelled = true;
    };
  }, [pair, language]);

  const resolve = async (
    block: ConflictBlock | null,
    resolution: ConflictResolution,
  ) => {
    if (!onResolve || busy) return;
    setBusy(true);
    try {
      await onResolve(block?.index ?? null, block?.start_line ?? null, resolution);
    } finally {
      setBusy(false);
    }
  };

  const action = (
    label: string,
    block: ConflictBlock | null,
    resolution: ConflictResolution,
  ) => (
    <button
      key={`${block?.index ?? "file"}-${resolution}`}
      type="button"
      disabled={!onResolve || busy}
      className="px-1.5 py-0.5 rounded-sm text-[#4daafc] text-[11px] hover:bg-[#2a2d2e] disabled:text-[#6e7681] disabled:cursor-default"
      onClick={() => void resolve(block, resolution)}
    >
      {label}
    </button>
  );

  const renderConflictBlock = (block: ConflictBlock) => (
    <React.Fragment key={`${block.index}-${block.start_line}`}>
      <div className="flex items-center gap-0.5 min-h-[26px] pl-[58px] border-y border-[#333333] bg-[#181818] font-sans">
        <span className="mr-1 text-[10px] text-[#858585]">冲突</span>
        {action("接受当前更改", block, "current")}
        <span className="text-[#555555]">·</span>
        {action("接受传入更改", block, "incoming")}
        <span className="text-[#555555]">·</span>
        {action("接受双方更改", block, "both")}
      </div>
      <div className="grid grid-cols-2 border-l-2 border-[#4daafc]/55 bg-[#252526]">
        {([
          ["current", "当前分支（Current）", block.current_content],
          ["incoming", "合并分支（Incoming）", block.incoming_content],
        ] as const).map(([side, label, text]) => {
          const sideLines = splitLines(text);
          const sideTokens = highlighted?.get(`${block.index}:${side}`);
          return (
            <div key={side} className={`min-w-0 ${side === "current" ? "border-r border-[#3c3c3c]" : ""}`}>
              <div className="min-h-[22px] bg-[#2a2d2e] px-2 py-0.5 font-sans text-[10px] text-[#9d9d9d]">
                {label}
              </div>
              {(sideLines.length ? sideLines : [""]).map((line, index) => (
                <div key={`${side}-${index}`} className="flex min-h-[20px] bg-[#2a2d2e]/65">
                  <span className="w-[42px] shrink-0 pr-2 text-right text-[11px] text-[#6e7681] select-none">
                    {text ? block.start_line + 1 + index : ""}
                  </span>
                  <span className="min-w-0 whitespace-pre px-2 text-[#cccccc]">
                    <CodeLine tokens={sideTokens?.[index] ?? null} fallback={line} />
                  </span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {block.base_content !== null && (
        <details className="border-l-2 border-[#4daafc]/55 border-y border-[#333333] px-[58px] py-1 font-sans text-[10px] text-[#858585]">
          <summary className="cursor-pointer">查看共同祖先版本</summary>
          <pre className="m-0 whitespace-pre-wrap py-1 font-mono text-[11px] text-[#cccccc]">
            {splitLines(block.base_content).map((line, index) => (
              <React.Fragment key={index}>
                <CodeLine
                  tokens={highlighted?.get(`${block.index}:base`)?.[index] ?? null}
                  fallback={line}
                />
                {index < splitLines(block.base_content!).length - 1 ? "\n" : ""}
              </React.Fragment>
            ))}
          </pre>
        </details>
      )}
    </React.Fragment>
  );

  const content = pair.conflict_working_content;
  if (content === null) {
    return (
      <div className="flex flex-wrap items-center gap-1 border-b border-[#2b2b2b] px-3 py-2 font-sans text-[11px] text-[#9d9d9d]">
        <span className="mr-2">
          {pair.truncated ? "文件过大，请打开文件手动解决" : "无法显示此冲突文件"}
        </span>
        {!pair.truncated && (
          <>
            {action(pair.old_exists ? "接受当前版本" : "保留删除", null, "current")}
            {action(pair.new_exists ? "接受传入版本" : "保留删除", null, "incoming")}
          </>
        )}
      </div>
    );
  }

  const lines = splitLines(content);
  if (pair.conflict_blocks.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 border-b border-[#2b2b2b] px-3 py-1 font-sans text-[11px] text-[#9d9d9d]">
          冲突标记已处理，检查结果后暂存文件以完成合并
        </div>
        <div className="flex-1 overflow-auto py-2 font-mono text-[12px] leading-5">
          {lines.map((line, index) => (
            <div key={index} className="flex min-h-[20px]">
              <span className="w-[54px] shrink-0 pr-3 text-right text-[11px] text-[#6e7681] select-none">
                {index + 1}
              </span>
              <span className="whitespace-pre px-2 text-[#cccccc]">
                <CodeLine tokens={highlighted?.get("working")?.[index] ?? null} fallback={line} />
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  let lineCursor = 0;
  const sections: React.ReactNode[] = [];
  for (const block of pair.conflict_blocks) {
    const markerStart = Math.max(0, block.start_line - 1);
    for (; lineCursor < markerStart && lineCursor < lines.length; lineCursor++) {
      sections.push(
        <div key={`line-${lineCursor}`} className="flex min-h-[20px]">
          <span className="w-[54px] shrink-0 pr-3 text-right text-[11px] text-[#6e7681] select-none">
            {lineCursor + 1}
          </span>
          <span className="whitespace-pre px-2 text-[#cccccc]">
            <CodeLine tokens={highlighted?.get("working")?.[lineCursor] ?? null} fallback={lines[lineCursor] || " "} />
          </span>
        </div>,
      );
    }
    sections.push(renderConflictBlock(block));
    lineCursor = Math.max(lineCursor, block.end_line);
  }
  for (; lineCursor < lines.length; lineCursor++) {
    sections.push(
      <div key={`line-${lineCursor}`} className="flex min-h-[20px]">
        <span className="w-[54px] shrink-0 pr-3 text-right text-[11px] text-[#6e7681] select-none">
          {lineCursor + 1}
        </span>
        <span className="whitespace-pre px-2 text-[#cccccc]">
          <CodeLine tokens={highlighted?.get("working")?.[lineCursor] ?? null} fallback={lines[lineCursor] || " "} />
        </span>
      </div>,
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden font-mono text-[12px] leading-5">
      <div className="shrink-0 border-b border-[#2b2b2b] px-3 py-1 font-sans text-[11px] text-[#9d9d9d]">
        选择冲突处理方式；处理完后暂存文件以完成合并
      </div>
      <div className="flex-1 overflow-auto py-2">{sections}</div>
    </div>
  );
}

export function buildRows(
  oldContent: string,
  newContent: string,
  hunks: Hunk[],
): Row[] {
  const oldLines = splitLines(oldContent);
  const newLines = splitLines(newContent);
  const rows: Row[] = [];

  let oldCursor = 0;
  let newCursor = 0;

  const pushContext = (count: number) => {
    for (let i = 0; i < count; i++) {
      const oi = oldCursor + i;
      const ni = newCursor + i;
      rows.push({
        left: { no: oi + 1, text: oldLines[oi] ?? "" },
        right: { no: ni + 1, text: newLines[ni] ?? "" },
        isContext: true,
      });
    }
    oldCursor += count;
    newCursor += count;
  };

  for (const hunk of hunks) {
    const hunkOldStart = hunk.old_lines === 0 ? hunk.old_start : hunk.old_start - 1;
    const hunkNewStart = hunk.new_lines === 0 ? hunk.new_start : hunk.new_start - 1;

    const gap = hunkOldStart - oldCursor;
    if (gap > 0) pushContext(gap);

    const hunkRows = hunkLinesToRows(hunk.lines);
    for (const row of hunkRows) row.hunk = hunk;
    if (hunkRows.length > 0) {
      hunkRows[0].isHunkStart = true;
      hunkRows[0].hunk = hunk;
    }
    rows.push(...hunkRows);

    oldCursor = hunkOldStart + hunk.old_lines;
    newCursor = hunkNewStart + hunk.new_lines;
  }

  const tail = oldLines.length - oldCursor;
  if (tail > 0) pushContext(tail);

  return rows;
}

interface Props {
  pair: FilePair | null;
  loading: boolean;
  area?: StageArea;
  activeTab?: EditorTab | null;
  workdir?: string | null;
  onStageHunk?: (hunkIndex: number) => void;
  onUnstageHunk?: (hunkIndex: number) => void;
  onDiscardHunk?: (hunkIndex: number) => void;
  selectedHunkIndex?: number;
  onSelectHunk?: (hunkIndex: number, expectedVersion: string) => void;
  onStageFile?: () => void;
  onResolveConflict?: (
    blockIndex: number | null,
    expectedStartLine: number | null,
    resolution: ConflictResolution,
  ) => Promise<void>;
  onOpenConflictWorkspace?: () => void;
  onUnstageFile?: () => void;
  onDiscardFile?: () => void;
  onPrevFile?: () => void;
  onNextFile?: () => void;
  hasPrevFile?: boolean;
  hasNextFile?: boolean;
  onOpenFile?: () => void;
  onRevealInExplorer?: (path: string) => void;
  onCopyPath?: () => void;
}

export const SideBySideDiff = React.memo(function SideBySideDiff({
  pair,
  loading,
  area,
  activeTab = null,
  workdir = null,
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
  onRevealInExplorer,
  onCopyPath,
}: Props) {
  const [copiedPath, setCopiedPath] = useState(false);
  const [cachedPair, setCachedPair] = useState<FilePair | null>(pair);
  useEffect(() => {
    if (pair) setCachedPair(pair);
  }, [pair]);

  const handleCopyPath = useCallback(() => {
    if (!onCopyPath) return;
    onCopyPath();
    setCopiedPath(true);
    window.setTimeout(() => setCopiedPath(false), 1800);
  }, [onCopyPath]);

  const displayPair = pair ?? cachedPair;

  const isConflict = displayPair?.status === "conflicted";
  const canStageHunk = !isConflict && area === "unstaged" && !!onStageHunk;
  const canUnstageHunk = area === "staged" && !!onUnstageHunk;
  const canDiscardHunk =
    !isConflict && area === "unstaged" && !!onDiscardHunk && displayPair?.status !== "untracked";
  const hasHunkActions = canStageHunk || canUnstageHunk || canDiscardHunk;

  const rows = useMemo(() => {
    if (!displayPair || displayPair.binary || displayPair.truncated) return [];
    return buildRows(
      displayPair.old_content,
      displayPair.new_content,
      displayPair.hunks,
    );
  }, [displayPair]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const wrap = useCodeWrap();
  const rowLayout = useCodeRows(rows.length, scrollRef, rows, wrap);
  const horizontalBars = useRef<Partial<Record<"old" | "new", HTMLDivElement>>>({});
  const horizontalOffsets = useRef({ old: 0, new: 0 });
  const horizontalWidths = useMemo(() => {
    const columns = (text: string) => {
      let size = 0;
      for (const char of text) size += char === "\t" ? 8 - size % 8 : (char.codePointAt(0) ?? 0) >= 0x1100 ? 2 : 1;
      return size;
    };
    return rows.reduce((widths, row) => ({ old: Math.max(widths.old, columns(row.left?.text ?? "")), new: Math.max(widths.new, columns(row.right?.text ?? "")) }), { old: 0, new: 0 });
  }, [rows]);
  const syncHorizontal = useCallback((side: "old" | "new", left: number) => {
    horizontalOffsets.current[side] = left;
    scrollRef.current?.querySelectorAll<HTMLElement>(`[data-code-side="${side}"]`).forEach(cell => { cell.scrollLeft = left; });
  }, []);
  useLayoutEffect(() => {
    horizontalOffsets.current = { old: 0, new: 0 };
    for (const bar of Object.values(horizontalBars.current)) if (bar) bar.scrollLeft = 0;
  }, [displayPair?.path, wrap]);
  useLayoutEffect(() => {
    if (wrap) return;
    syncHorizontal("old", horizontalOffsets.current.old);
    syncHorizontal("new", horizontalOffsets.current.new);
  });
  const rulerRef = useRef<HTMLDivElement>(null);
  const lastAutoScrolledKeyRef = useRef<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const [contentHeight, setContentHeight] = useState(0);
  const [draggingRuler, setDraggingRuler] = useState(false);
  const [rulerHover, setRulerHover] = useState<{ top: number; label: string } | null>(null);
  const rafIdRef = useRef<number | null>(null);

  // Diff 内查找状态 (Ctrl+F)
  const [findOpen, setFindOpen] = useState(false);
  const [findOptions, setFindOptions] = useState<FindQueryOptions>(DEFAULT_FIND_OPTIONS);
  const [findFocusNonce, setFindFocusNonce] = useState(0);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [findNavNonce, setFindNavNonce] = useState(0);

  type OverviewKind = "add" | "del" | "mod";
  interface OverviewSpan {
    start: number;
    count: number;
    kind: OverviewKind;
  }

  const { firstChangeIndex, overviewSpans } = useMemo(() => {
    let firstIdx = -1;
    let firstHunkIdx = -1;
    const spans: OverviewSpan[] = [];

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.isHunkStart && firstHunkIdx === -1) firstHunkIdx = i;
      if (r.isContext) continue;

      if (firstIdx === -1) firstIdx = i;
      const kind: OverviewKind =
        !r.left && r.right ? "add" : r.left && !r.right ? "del" : "mod";
      const last = spans[spans.length - 1];
      if (last && last.kind === kind && last.start + last.count === i) {
        last.count += 1;
      } else {
        spans.push({ start: i, count: 1, kind });
      }
    }

    return {
      firstChangeIndex: firstIdx >= 0 ? firstIdx : firstHunkIdx,
      overviewSpans: spans,
    };
  }, [rows]);

  const scrollIdentity = useMemo(() => {
    if (!displayPair) return null;
    if (activeTab?.id) return activeTab.id;
    return `${displayPair.path}:${displayPair.old_exists}:${displayPair.new_exists}:${displayPair.hunks.length}:${displayPair.hunks[0]?.header ?? ""}:${displayPair.old_content.length}:${displayPair.new_content.length}`;
  }, [activeTab?.id, displayPair]);

  useLayoutEffect(() => {
    if (loading || !scrollIdentity || !displayPair || displayPair.binary || displayPair.truncated) {
      return;
    }
    const el = scrollRef.current;
    if (!el || el.clientHeight <= 0) return;
    if (lastAutoScrolledKeyRef.current === scrollIdentity) return;

    const vh = el.clientHeight;
    const total = Math.max(el.scrollHeight, rowLayout.total);
    let targetTop = 0;
    if (firstChangeIndex > 0) {
      const contextLead = Math.min(120, Math.max(60, Math.floor(vh * 0.22)));
      const maxTop = Math.max(0, total - vh);
      targetTop = Math.min(maxTop, Math.max(0, rowLayout.offsets[firstChangeIndex] - contextLead));
    }

    el.scrollTop = targetTop;
    setScrollTop(targetTop);
    if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
    if (el.scrollHeight > 0) setContentHeight(el.scrollHeight);
    lastAutoScrolledKeyRef.current = scrollIdentity;
  }, [loading, scrollIdentity, displayPair, rows.length, firstChangeIndex, viewportHeight, rowLayout.offsets, rowLayout.total]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const syncMetrics = () => {
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
      if (el.scrollHeight > 0) setContentHeight(el.scrollHeight);
    };
    const ro = new ResizeObserver(syncMetrics);
    ro.observe(el);
    syncMetrics();
    return () => ro.disconnect();
  }, [displayPair?.path, rows.length]);

  const handleScroll = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      const el = scrollRef.current;
      if (el) {
        setScrollTop(el.scrollTop);
        if (el.scrollHeight > 0) setContentHeight(el.scrollHeight);
      }
    });
  }, []);

  const jumpToRulerY = useCallback(
    (clientY: number) => {
      const ruler = rulerRef.current;
      const el = scrollRef.current;
      if (!ruler || !el || rows.length === 0) return;
      const rect = ruler.getBoundingClientRect();
      if (rect.height <= 0) return;
      const ratio = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
      const total = Math.max(el.scrollHeight, rowLayout.total);
      const vh = el.clientHeight > 0 ? el.clientHeight : viewportHeight;
      const targetTop = Math.min(
        Math.max(0, total - vh),
        Math.max(0, ratio * total - vh / 2),
      );
      el.scrollTop = targetTop;
      setScrollTop(targetTop);
    },
    [rows.length, viewportHeight, rowLayout.total],
  );

  useEffect(() => {
    if (!draggingRuler) return;
    const onMove = (e: MouseEvent) => {
      jumpToRulerY(e.clientY);
    };
    const onUp = () => setDraggingRuler(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [draggingRuler, jumpToRulerY]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, []);

  const canSearchDiff = Boolean(
    displayPair && !displayPair.binary && !displayPair.truncated && rows.length > 0,
  );

  const openFind = useCallback((query?: string) => {
    if (!canSearchDiff) return;
    if (query !== undefined) {
      setFindOptions((prev) => ({ ...prev, query }));
    } else {
      const sel = extractSingleLineSelection();
      if (sel) {
        setFindOptions((prev) => ({ ...prev, query: sel }));
      }
    }
    setFindOpen(true);
    setFindFocusNonce((n) => n + 1);
  }, [canSearchDiff]);

  // 命令面板的「在当前对比中查找」通过这里请求打开查找框。
  useEffect(() => {
    registerFindHandler(openFind);
    return () => registerFindHandler(null);
  }, [openFind]);

  const { regex: findRegex, error: findRegexError } = useMemo(
    () => (findOpen ? compileFindRegex(findOptions) : { regex: null, error: null }),
    [findOpen, findOptions],
  );

  interface DiffMatchOccurrence {
    rowIndex: number;
    side: "left" | "right";
    start: number;
    end: number;
  }

  const { diffMatches, leftHighlightsMap, rightHighlightsMap } = useMemo(() => {
    const occs: DiffMatchOccurrence[] = [];
    const leftMap = new Map<number, CodeHighlightRange[]>();
    const rightMap = new Map<number, CodeHighlightRange[]>();

    if (!findOpen || !findRegex || rows.length === 0) {
      return { diffMatches: occs, leftHighlightsMap: leftMap, rightHighlightsMap: rightMap };
    }

    for (let ri = 0; ri < rows.length; ri++) {
      const r = rows[ri];
      if (r.isContext) {
        const text = r.right?.text ?? r.left?.text ?? "";
        const spans = findMatchesInLine(text, findRegex);
        if (spans.length === 0) continue;
        const leftRanges: CodeHighlightRange[] = [];
        const rightRanges: CodeHighlightRange[] = [];
        for (const sp of spans) {
          const idx = occs.length;
          const isActive = idx === activeMatchIdx;
          occs.push({ rowIndex: ri, side: "right", start: sp.start, end: sp.end });
          leftRanges.push({ start: sp.start, end: sp.end, active: false });
          rightRanges.push({ start: sp.start, end: sp.end, active: isActive });
        }
        leftMap.set(ri, leftRanges);
        rightMap.set(ri, rightRanges);
      } else {
        if (r.left?.text) {
          const spans = findMatchesInLine(r.left.text, findRegex);
          if (spans.length > 0) {
            const ranges: CodeHighlightRange[] = [];
            for (const sp of spans) {
              const idx = occs.length;
              occs.push({ rowIndex: ri, side: "left", start: sp.start, end: sp.end });
              ranges.push({ start: sp.start, end: sp.end, active: idx === activeMatchIdx });
            }
            leftMap.set(ri, ranges);
          }
        }
        if (r.right?.text) {
          const spans = findMatchesInLine(r.right.text, findRegex);
          if (spans.length > 0) {
            const ranges: CodeHighlightRange[] = [];
            for (const sp of spans) {
              const idx = occs.length;
              occs.push({ rowIndex: ri, side: "right", start: sp.start, end: sp.end });
              ranges.push({ start: sp.start, end: sp.end, active: idx === activeMatchIdx });
            }
            rightMap.set(ri, ranges);
          }
        }
      }
    }

    return { diffMatches: occs, leftHighlightsMap: leftMap, rightHighlightsMap: rightMap };
  }, [findOpen, findRegex, rows, activeMatchIdx]);

  useEffect(() => {
    if (diffMatches.length === 0) {
      if (activeMatchIdx !== 0) setActiveMatchIdx(0);
    } else if (activeMatchIdx >= diffMatches.length) {
      setActiveMatchIdx(0);
    }
  }, [diffMatches.length, activeMatchIdx]);

  useEffect(() => {
    if (!findOpen) return;
    setActiveMatchIdx(0);
    setFindNavNonce((n) => n + 1);
  }, [
    findOptions.query,
    findOptions.caseSensitive,
    findOptions.wholeWord,
    findOptions.useRegex,
    findOpen,
  ]);

  const activeDiffMatch =
    findOpen && diffMatches.length > 0
      ? (diffMatches[activeMatchIdx] ?? diffMatches[0])
      : null;

  const goNextMatch = useCallback(() => {
    if (diffMatches.length === 0) return;
    setActiveMatchIdx((i) => (i + 1) % diffMatches.length);
    setFindNavNonce((n) => n + 1);
  }, [diffMatches.length]);

  const goPrevMatch = useCallback(() => {
    if (diffMatches.length === 0) return;
    setActiveMatchIdx((i) => (i - 1 + diffMatches.length) % diffMatches.length);
    setFindNavNonce((n) => n + 1);
  }, [diffMatches.length]);

  const closeFind = useCallback(() => {
    setFindOpen(false);
  }, []);

  useEffect(() => {
    if (!findOpen || !activeDiffMatch) return;
    const el = scrollRef.current;
    if (!el) return;
    const vh = el.clientHeight > 0 ? el.clientHeight : viewportHeight;
    const total = Math.max(el.scrollHeight, rowLayout.total);
    const maxTop = Math.max(0, total - vh);
    const targetTop = Math.min(
      maxTop,
      Math.max(0, rowLayout.offsets[activeDiffMatch.rowIndex] - vh / 2 + ROW_HEIGHT / 2),
    );
    el.scrollTop = targetTop;
    setScrollTop(targetTop);
    const raf = requestAnimationFrame(() => {
      const match = el.querySelector<HTMLElement>('[data-active-match="true"]');
      match?.scrollIntoView({
        block: "nearest",
        inline: "nearest",
      });
      const cell = match?.closest<HTMLElement>("[data-code-side]");
      const side = cell?.dataset.codeSide as "old" | "new" | undefined;
      if (!wrap && cell && side) {
        const bar = horizontalBars.current[side];
        if (bar) bar.scrollLeft = cell.scrollLeft;
        syncHorizontal(side, cell.scrollLeft);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [findOpen, activeDiffMatch, findNavNonce, viewportHeight, rows.length, rowLayout.offsets, rowLayout.total, wrap, syncHorizontal]);

  useEffect(() => {
    if (!canSearchDiff) return;
    const onKey = (e: KeyboardEvent) => {
      const inDialog = Boolean(
        (e.target as HTMLElement | null)?.closest?.('[role="dialog"], .modal-backdrop'),
      );
      if (inDialog) return;

      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && e.key.toLowerCase() === "f") {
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
  }, [canSearchDiff, findOpen, openFind, goNextMatch, goPrevMatch, closeFind]);

  const isVirtual = rows.length > 150;
  const { startIndex, paddingTop, paddingBottom, visibleRows } = useMemo(() => {
    if (!isVirtual) {
      return {
        startIndex: 0,
        paddingTop: 0,
        paddingBottom: 0,
        visibleRows: rows,
      };
    }
    const start = Math.max(0, rowLayout.indexAt(scrollTop) - OVERSCAN);
    const end = Math.min(rows.length, rowLayout.indexAt(scrollTop + viewportHeight) + OVERSCAN + 1);
    const top = rowLayout.offsets[start];
    const bottom = Math.max(0, rowLayout.total - rowLayout.offsets[end]);
    return {
      startIndex: start,
      paddingTop: top,
      paddingBottom: bottom,
      visibleRows: rows.slice(start, end),
    };
  }, [isVirtual, rows, scrollTop, viewportHeight, rowLayout.offsets, rowLayout.total]);

  const language = useMemo(
    () => (displayPair ? detectLanguage(displayPair.path) : null),
    [displayPair?.path],
  );

  const [oldTokens, setOldTokens] = useState<LineTokens[] | null>(null);
  const [newTokens, setNewTokens] = useState<LineTokens[] | null>(null);
  const [highlighting, setHighlighting] = useState(false);

  useEffect(() => {
    let cancelled = false;

    if (!displayPair || displayPair.binary || displayPair.truncated || !language) {
      setOldTokens(null);
      setNewTokens(null);
      setHighlighting(false);
      return;
    }

    setHighlighting(true);
    void (async () => {
      const [oldT, newT] = await Promise.all([
        highlightLines(displayPair.old_content, language),
        highlightLines(displayPair.new_content, language),
      ]);
      if (cancelled) return;
      setOldTokens(oldT);
      setNewTokens(newT);
      setHighlighting(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [displayPair, language]);

  const actionsSlot = displayPair ? (
    <>
      {loading && (
        <span className="inline-flex items-center mr-1 text-[#9d9d9d]" aria-label="刷新中">
          <RefreshCw size={11} className="animate-spin" />
        </span>
      )}
      {displayPair.additions > 0 && (
        <span className="font-mono text-[11px] font-medium text-[#73c991]">
          +{displayPair.additions}
        </span>
      )}
      {displayPair.deletions > 0 && (
        <span className="font-mono text-[11px] font-medium text-[#c74e39] mr-1">
          -{displayPair.deletions}
        </span>
      )}

      {(onPrevFile || onNextFile) && (
        <>
          <IconButton
            tooltip="上一个变更文件 (Alt+Up)"
            icon={<ChevronUp size={13} strokeWidth={2} />}
            disabled={!hasPrevFile}
            onClick={onPrevFile}
          />
          <IconButton
            tooltip="下一个变更文件 (Alt+Down)"
            icon={<ChevronDown size={13} strokeWidth={2} />}
            disabled={!hasNextFile}
            onClick={onNextFile}
          />
        </>
      )}

      {canSearchDiff && (
        <IconButton
          tooltip="在当前对比中查找 (Ctrl+F)"
          variant={findOpen ? "active" : "ghost"}
          icon={<Search size={13} strokeWidth={1.75} />}
          onClick={() => openFind()}
        />
      )}

      {onOpenFile && (
        <IconButton
          tooltip="打开文件"
          icon={<FileCode size={13} strokeWidth={1.75} />}
          onClick={onOpenFile}
        />
      )}
      {onCopyPath && (
        <IconButton
          tooltip={copiedPath ? "已复制路径" : "复制相对路径"}
          icon={
            copiedPath ? (
              <Check size={12.5} className="text-[#73c991]" />
            ) : (
              <Copy size={12.5} strokeWidth={1.75} />
            )
          }
          onClick={handleCopyPath}
        />
      )}
      {area === "unstaged" && onStageFile && (
        <IconButton
          tooltip="暂存文件"
          icon={<Plus size={13} strokeWidth={2.2} />}
          onClick={onStageFile}
        />
      )}
      {area === "staged" && onUnstageFile && (
        <IconButton
          tooltip="取消暂存"
          icon={<Minus size={13} strokeWidth={2.2} />}
          onClick={onUnstageFile}
        />
      )}
      {area === "unstaged" && onDiscardFile && displayPair.status !== "untracked" && (
        <IconButton
          tooltip="放弃更改"
          variant="danger"
          align="right"
          icon={<Undo2 size={12.5} strokeWidth={1.85} />}
          onClick={onDiscardFile}
        />
      )}
    </>
  ) : loading ? (
    <span className="inline-flex items-center text-[#9d9d9d]" aria-label="加载中">
      <RefreshCw size={11} className="animate-spin" />
    </span>
  ) : null;

  const topBar = activeTab ? (
    <EditorBreadcrumbs
      activeTab={activeTab}
      workdir={workdir}
      onRevealInExplorer={onRevealInExplorer}
      rightSlot={<><CodeWrapButton />{actionsSlot}</>}
    />
  ) : actionsSlot ? (
    <div className="flex items-center justify-end gap-1 min-h-[26px] px-3.5 py-0.5 bg-[#1f1f1f] shrink-0">
      <CodeWrapButton />{actionsSlot}
    </div>
  ) : null;

  if (loading && !displayPair) {
    return (
      <div className="flex flex-col flex-1 min-h-0 bg-[#1f1f1f]">
        {topBar}
        <div className="flex flex-col items-center justify-center flex-1 text-[#868686] text-[13px]">
          加载中…
        </div>
      </div>
    );
  }

  if (!displayPair) {
    return (
      <div className="flex flex-col flex-1 min-h-0 bg-[#1f1f1f]">
        {topBar}
        <div className="flex flex-col items-center justify-center flex-1 text-[#868686] text-[13px] gap-1">
          <p className="m-0 text-[#cccccc]">在左侧选择一个变更文件</p>
          <p className="m-0 text-[12px] text-[#868686]">右侧会显示该文件的修改前后对比</p>
        </div>
      </div>
    );
  }

  if (isConflict) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-[#1f1f1f]">
        {topBar}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-[#9d9d9d]">
          <span className="font-mono text-[12px]">{displayPair.path}</span>
          <span className="text-[12px]">此文件需要在三方合并工作区中解决</span>
          <button
            type="button"
            className="rounded border border-[#454545] bg-[#252526] px-3 py-1.5 font-sans text-[12px] text-[#cccccc] hover:bg-[#333333]"
            onClick={onOpenConflictWorkspace}
          >
            打开合并工作区…
          </button>
        </div>
      </div>
    );
  }

  if (displayPair.binary) {
    return (
      <div className="flex flex-col flex-1 min-h-0 bg-[#1f1f1f]">
        {topBar}
        <div className="flex flex-col items-center justify-center flex-1 text-[#868686] text-[13px] gap-1">
          <p className="m-0 text-[#cccccc]">二进制文件，无法以文本方式对比</p>
          <p className="m-0 text-[12px] font-mono text-[#868686]">{displayPair.path}</p>
        </div>
      </div>
    );
  }

  if (displayPair.truncated) {
    return (
      <div className="flex flex-col flex-1 min-h-0 bg-[#1f1f1f]">
        {topBar}
        <div className="flex flex-col items-center justify-center flex-1 text-[#868686] text-[13px] gap-1">
          <p className="m-0 text-[#cccccc]">文件过大，已跳过全文预览</p>
          <p className="m-0 text-[12px] text-[#868686]">
            {displayPair.path} · 共 {displayPair.additions} 行新增、{displayPair.deletions} 行删除
          </p>
        </div>
      </div>
    );
  }

  const totalOverviewHeight = Math.max(
    viewportHeight,
    contentHeight,
    rowLayout.total,
  );
  const thumbTopPct =
    totalOverviewHeight > 0
      ? Math.min(100, (scrollTop / totalOverviewHeight) * 100)
      : 0;
  const thumbHeightPct =
    totalOverviewHeight > 0
      ? Math.max(4, Math.min(100 - thumbTopPct, (viewportHeight / totalOverviewHeight) * 100))
      : 100;

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#1f1f1f] relative overflow-hidden">
      {topBar}

      {/* Diff 主区域 + 右侧文件变更鸟瞰缩略细条 */}
      <div className="flex flex-1 min-h-0 overflow-hidden relative">
        <FindWidget
          open={findOpen}
          options={findOptions}
          onOptionsChange={setFindOptions}
          totalMatches={diffMatches.length}
          activeIndex={activeMatchIdx}
          regexError={findRegexError}
          focusNonce={findFocusNonce}
          onNext={goNextMatch}
          onPrev={goPrevMatch}
          onClose={closeFind}
        />

        {/* Diff 内容滚动区 */}
        <div
          className="flex-1 min-w-0 overflow-auto bg-[#1f1f1f] font-mono text-[12.5px] leading-[20px]"
          ref={scrollRef}
          onScroll={handleScroll}
        >
        {rows.length === 0 && (
          <div className="flex items-center justify-center h-full text-[#868686] text-[13px] font-sans">
            没有文本差异
          </div>
        )}

        {paddingTop > 0 && <div style={{ height: paddingTop, flexShrink: 0 }} />}

        {visibleRows.map((row, i) => {
          const ri = startIndex + i;
          const showHunkBar = hasHunkActions && row.isHunkStart && row.hunk;

          const tokensFor = (side: "old" | "new", no: number | undefined) => {
            if (no === undefined) return null;
            const source = side === "old" ? oldTokens : newTokens;
            if (!source) return null;
            return source[no - 1] ?? null;
          };

          const hunkBarEl = showHunkBar && (
            <div className={`flex items-center justify-between px-3 py-1 border-y border-[#2b2b2b] text-[11px] font-sans ${row.hunk!.index === selectedHunkIndex ? "bg-[#04395e]" : "bg-[#181818]"}`}>
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="font-mono text-[#9d9d9d] truncate">{row.hunk!.header}</span>
                <span className="flex items-center gap-1.5 font-mono">
                  {row.hunk!.additions > 0 && (
                    <span className="text-[#73c991]">+{row.hunk!.additions}</span>
                  )}
                  {row.hunk!.deletions > 0 && (
                    <span className="text-[#c74e39]">-{row.hunk!.deletions}</span>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {canStageHunk && (
                  <IconButton
                    size="xs"
                    tooltip="暂存该变更块"
                    icon={<Plus size={12} strokeWidth={2} />}
                    onClick={(e) => {
                      e.stopPropagation();
                      onStageHunk?.(row.hunk!.index);
                    }}
                  />
                )}
                {canUnstageHunk && (
                  <IconButton
                    size="xs"
                    tooltip="取消暂存该变更块"
                    icon={<Minus size={12} strokeWidth={2} />}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUnstageHunk?.(row.hunk!.index);
                    }}
                  />
                )}
                {canDiscardHunk && (
                  <IconButton
                    size="xs"
                    variant="danger"
                    align="right"
                    tooltip="放弃该变更块"
                    icon={<Undo2 size={11.5} strokeWidth={1.85} />}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDiscardHunk?.(row.hunk!.index);
                    }}
                  />
                )}
              </div>
            </div>
          );

          return (
            <div key={ri} data-code-row={ri} onMouseDownCapture={() => {
              if (row.hunk && hasHunkActions) onSelectHunk?.(row.hunk.index, displayPair!.version_token!);
            }}>
              {hunkBarEl}

              {row.isContext ? (
                <div className="grid grid-cols-2 min-h-[20px]">
                  <div className="flex min-w-0 bg-[#1f1f1f] border-r border-[#2b2b2b]">
                    <span className="w-[54px] shrink-0 text-right pr-3 text-[#6e7681] select-none text-[11.5px]">
                      {row.left?.no}
                    </span>
                    <span data-code-side="old" className={`flex-1 px-2 text-[#cccccc] min-w-0 ${wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre overflow-x-hidden"}`}>
                      <CodeLine
                        tokens={tokensFor("old", row.left?.no)}
                        fallback={row.left?.text ?? ""}
                        highlights={leftHighlightsMap.get(ri)}
                      />
                    </span>
                  </div>
                  <div className="flex min-w-0 bg-[#1f1f1f]">
                    <span className="w-[54px] shrink-0 text-right pr-3 text-[#6e7681] select-none text-[11.5px]">
                      {row.right?.no}
                    </span>
                    <span data-code-side="new" className={`flex-1 px-2 text-[#cccccc] min-w-0 ${wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre overflow-x-hidden"}`}>
                      <CodeLine
                        tokens={tokensFor("new", row.right?.no)}
                        fallback={row.right?.text ?? ""}
                        highlights={rightHighlightsMap.get(ri)}
                      />
                    </span>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 min-h-[20px]">
                  <div
                    className={`flex min-w-0 border-r border-[#2b2b2b] ${
                      row.left ? "bg-[rgba(255,0,0,0.16)]" : "bg-diff-hatch"
                    }`}
                  >
                    {row.left && (
                      <>
                        <span className="w-[54px] shrink-0 flex items-center justify-end gap-1 pr-1.5 text-[#c74e39] bg-[rgba(255,0,0,0.12)] select-none text-[11.5px]">
                          <span>{row.left.no}</span>
                          <span className="w-2.5 text-center font-bold">-</span>
                        </span>
                        <span data-code-side="old" className={`flex-1 px-2 text-[#cccccc] min-w-0 ${wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre overflow-x-hidden"}`}>
                          <CodeLine
                            tokens={tokensFor("old", row.left.no)}
                            fallback={row.left.text}
                            highlights={leftHighlightsMap.get(ri)}
                          />
                        </span>
                      </>
                    )}
                  </div>
                  <div
                    className={`flex min-w-0 ${
                      row.right ? "bg-[rgba(155,185,85,0.16)]" : "bg-diff-hatch"
                    }`}
                  >
                    {row.right && (
                      <>
                        <span className="w-[54px] shrink-0 flex items-center justify-end gap-1 pr-1.5 text-[#73c991] bg-[rgba(155,185,85,0.12)] select-none text-[11.5px]">
                          <span>{row.right.no}</span>
                          <span className="w-2.5 text-center font-bold">+</span>
                        </span>
                        <span data-code-side="new" className={`flex-1 px-2 text-[#cccccc] min-w-0 ${wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre overflow-x-hidden"}`}>
                          <CodeLine
                            tokens={tokensFor("new", row.right.no)}
                            fallback={row.right.text}
                            highlights={rightHighlightsMap.get(ri)}
                          />
                        </span>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}

        {paddingBottom > 0 && <div style={{ height: paddingBottom, flexShrink: 0 }} />}
        </div>

        {/* 右侧变更鸟瞰概览细条 (VS Code Overview Ruler) */}
        {rows.length > 0 && (
          <div
            ref={rulerRef}
            className="w-[14px] shrink-0 bg-[#181818] border-l border-[#2b2b2b] relative select-none cursor-pointer"
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              setDraggingRuler(true);
              jumpToRulerY(e.clientY);
            }}
            onMouseMove={(e) => {
              const ruler = rulerRef.current;
              if (!ruler) return;
              const rect = ruler.getBoundingClientRect();
              if (rect.height <= 0) return;
              const ratio = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
              const idx = rowLayout.indexAt(ratio * rowLayout.total);
              const r = rows[idx];
              const lineNo = r?.right?.no || r?.left?.no || idx + 1;
              const kindText = r && !r.isContext
                ? !r.left && r.right
                  ? " · 新增"
                  : r.left && !r.right
                    ? " · 删除"
                    : " · 修改"
                : "";
              setRulerHover({
                top: Math.max(12, Math.min(rect.height - 14, e.clientY - rect.top)),
                label: `第 ${lineNo} 行${kindText}`,
              });
            }}
            onMouseLeave={() => setRulerHover(null)}
          >
            {/* 变更色块标记 */}
            {overviewSpans.map((span, idx) => {
              const topPct = (rowLayout.offsets[span.start] / Math.max(1, rowLayout.total)) * 100;
              const heightPct = ((rowLayout.offsets[span.start + span.count] - rowLayout.offsets[span.start]) / Math.max(1, rowLayout.total)) * 100;
              const barColor =
                span.kind === "add"
                  ? "bg-[#73c991]/90"
                  : span.kind === "del"
                    ? "bg-[#f14c4c]/90"
                    : "bg-[#e2c08d]/90";
              return (
                <div
                  key={idx}
                  className={`pointer-events-none absolute left-[2px] right-[2px] rounded-[1px] min-h-[3px] ${barColor}`}
                  style={{
                    top: `${topPct}%`,
                    height: `${heightPct}%`,
                  }}
                />
              );
            })}

            {/* 查找命中鸟瞰指示点 */}
            {findOpen &&
              diffMatches.slice(0, 400).map((m, i) => {
                const topPct = (rowLayout.offsets[m.rowIndex] / Math.max(1, rowLayout.total)) * 100;
                const isActive = i === activeMatchIdx;
                return (
                  <div
                    key={`fm-${m.rowIndex}-${m.side}-${i}`}
                    className={`pointer-events-none absolute left-[4px] right-[4px] min-h-[2px] rounded-[1px] ${
                      isActive ? "z-20 min-h-[3px] bg-[#f8c555]" : "z-10 bg-[#3794ff]/90"
                    }`}
                    style={{ top: `${topPct}%` }}
                  />
                );
              })}

            {/* 当前视口范围指示框 */}
            <div
              className={`pointer-events-none absolute left-0 right-0 bg-white/[0.12] border-y border-white/25 ${
                draggingRuler ? "" : "transition-[top] duration-75"
              }`}
              style={{
                top: `${thumbTopPct}%`,
                height: `${thumbHeightPct}%`,
              }}
            />

            {/* 悬浮定位提示 */}
            {rulerHover && (
              <div
                className="pointer-events-none absolute right-[18px] z-30 -translate-y-1/2 whitespace-nowrap rounded-[3px] border border-[#454545] bg-[#252526] px-2 py-1 text-[11px] font-sans text-[#cccccc] shadow-[0_4px_12px_rgba(0,0,0,0.55)]"
                style={{ top: rulerHover.top }}
              >
                {rulerHover.label}
              </div>
            )}
          </div>
        )}
      </div>

      {!wrap && <div className="grid shrink-0 grid-cols-2 border-t border-[#2b2b2b] pr-[14px] font-mono text-[12.5px]">
        {(["old", "new"] as const).map(side => <div key={side} className="min-w-0 pl-[54px]">
          <div ref={element => { if (element) horizontalBars.current[side] = element; }}
            role="region" aria-label={side === "old" ? "修改前横向滚动" : "修改后横向滚动"}
            className="overflow-x-auto overflow-y-hidden" onScroll={event => syncHorizontal(side, event.currentTarget.scrollLeft)}>
            <div style={{ width: `calc(${horizontalWidths[side]}ch + 16px)`, height: 1 }} />
          </div>
        </div>)}
      </div>}
      {highlighting && (
        <div className="absolute bottom-2 right-6 px-2.5 py-1 rounded-[3px] bg-[#252526] border border-[#3c3c3c] text-[11px] text-[#9d9d9d] shadow-md pointer-events-none">
          正在应用语法高亮…
        </div>
      )}
    </div>
  );
});
