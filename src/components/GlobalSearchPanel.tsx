/**
 * 全局文件内容搜索侧栏面板（100% 对标 VS Code Search Viewlet，Tailwind v4 + Dark Modern）。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  X,
  ChevronsDownUp,
  ChevronsUpDown,
  Eraser,
  Filter,
  RefreshCw,
  Search,
  ShieldCheck,
  Square,
} from "lucide-react";
import { createApi } from "../api";
import { ContentSearchResults } from "./ContentSearchResults";
import { useContentSearch } from "../hooks/useContentSearch";
import { IconButton } from "./IconButton";
import type {
  ContentSearchFile,
  ContentSearchIssue,
  LineContentMatch,
  MatchRange,
  SearchHighlightSpec,
} from "../types";

const CONTENT_SEARCH_DEBOUNCE_MS = 300;
const MIN_AUTO_SEARCH_LEN = 2;

export interface GlobalSearchState {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  useRegex: boolean;
  includePattern: string;
  excludePattern: string;
  useIgnoreFiles: boolean;
  detailsOpen: boolean;
}

export function createDefaultGlobalSearchState(): GlobalSearchState {
  return {
    query: "",
    caseSensitive: false,
    wholeWord: false,
    useRegex: false,
    includePattern: "",
    excludePattern: "",
    useIgnoreFiles: true,
    detailsOpen: false,
  };
}

interface Props {
  workdir: string | null;
  searchState: GlobalSearchState;
  onSearchStateChange: (next: GlobalSearchState) => void;
  activePath: string | null;
  activeLine?: number;
  focusNonce?: number;
  onSelectMatch: (
    path: string,
    lineNumber: number,
    column: number,
    highlight: SearchHighlightSpec,
  ) => void;
  onCopyPath?: (path: string) => void;
}

function renderMatchedSnippet(
  text: string,
  ranges: MatchRange[],
  isActiveRow: boolean,
): React.ReactNode {
  if (!ranges || ranges.length === 0) return text;
  const parts: React.ReactNode[] = [];
  let cursor = 0;

  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    const start = Math.max(cursor, Math.min(r.start, text.length));
    const end = Math.max(start, Math.min(r.end, text.length));
    if (start > cursor) {
      parts.push(text.slice(cursor, start));
    }
    if (end > start) {
      parts.push(
        <span
          key={i}
          className={
            isActiveRow
              ? "rounded-[2px] bg-[#9e6a03] px-[1px] font-semibold text-white ring-1 ring-[#f8c555]/80"
              : "rounded-[2px] bg-[#613214] px-[1px] font-semibold text-[#f8c555]"
          }
        >
          {text.slice(start, end)}
        </span>,
      );
    }
    cursor = end;
  }

  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

export const GlobalSearchPanel = React.memo(function GlobalSearchPanel({
  workdir,
  searchState,
  onSearchStateChange,
  activePath,
  activeLine,
  focusNonce = 0,
  onSelectMatch,
  onCopyPath,
}: Props) {
  const api = useMemo(() => createApi(workdir), [workdir]);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<number | null>(null);
  const search = useContentSearch(api);
  const { progress: result, loading, error: errorMsg } = search;
  const [lastExecutedKey, setLastExecutedKey] = useState("");
  const [collapseAll, setCollapseAll] = useState(false);
  const [collapseExceptions, setCollapseExceptions] = useState<Set<string>>(new Set());
  const [dismissedFiles, setDismissedFiles] = useState<Set<string>>(new Set());
  const [issues, setIssues] = useState<ContentSearchIssue[] | null>(null);
  const [issueError, setIssueError] = useState<string | null>(null);
  const [issueOffset, setIssueOffset] = useState(0);
  const taskIdRef = useRef<string | null>(null);
  taskIdRef.current = result?.search_id ?? null;
  const currentStateKey = JSON.stringify([workdir, searchState.query, searchState.caseSensitive, searchState.wholeWord, searchState.useRegex, searchState.includePattern, searchState.excludePattern, searchState.useIgnoreFiles]);
  const effectiveLength = (searchState.useRegex ? searchState.query : searchState.query.trim()).length;
  const patchState = useCallback((patch: Partial<GlobalSearchState>) => onSearchStateChange({ ...searchState, ...patch }), [onSearchStateChange, searchState]);
  useEffect(() => { inputRef.current?.focus(); if (inputRef.current?.value) inputRef.current.select(); }, [focusNonce]);

  const executeSearch = useCallback((state: GlobalSearchState) => {
    if (debounceRef.current !== null) { window.clearTimeout(debounceRef.current); debounceRef.current = null; }
    if (!workdir || !(state.useRegex ? state.query : state.query.trim())) { search.clear(); return; }
    setLastExecutedKey(JSON.stringify([workdir, state.query, state.caseSensitive, state.wholeWord, state.useRegex, state.includePattern, state.excludePattern, state.useIgnoreFiles]));
    setDismissedFiles(new Set());
    setCollapseAll(false); setCollapseExceptions(new Set()); setIssues(null); setIssueOffset(0); setIssueError(null);
    void search.start({ query: state.query, case_sensitive: state.caseSensitive, whole_word: state.wholeWord, use_regex: state.useRegex, include_pattern: state.includePattern.trim() || undefined, exclude_pattern: state.excludePattern.trim() || undefined, use_ignore_files: state.useIgnoreFiles });
  }, [workdir, search.start, search.clear]);

  useEffect(() => {
    if (currentStateKey === lastExecutedKey) return;
    setLastExecutedKey("");
    search.clear();
    setIssues(null); setIssueError(null);
    if (!workdir || effectiveLength === 0 || (!searchState.useRegex && effectiveLength < MIN_AUTO_SEARCH_LEN)) return;
    debounceRef.current = window.setTimeout(() => { debounceRef.current = null; executeSearch(searchState); }, CONTENT_SEARCH_DEBOUNCE_MS);
    return () => { if (debounceRef.current !== null) { window.clearTimeout(debounceRef.current); debounceRef.current = null; } };
  }, [currentStateKey, lastExecutedKey, workdir, effectiveLength, executeSearch, search.clear]);

  const isCollapsed = useCallback((path: string) => collapseExceptions.has(path) ? !collapseAll : collapseAll, [collapseAll, collapseExceptions]);
  const visibleFiles = useMemo(() => search.files.filter(file => !dismissedFiles.has(file.path)), [search.files, dismissedFiles]);
  const allCollapsed = useMemo(() => visibleFiles.length > 0 && visibleFiles.every(file => isCollapsed(file.path)), [visibleFiles, isCollapsed]);
  const toggleCollapseAll = useCallback(() => { setCollapseAll(!allCollapsed); setCollapseExceptions(new Set()); }, [allCollapsed]);
  const toggleFile = useCallback((path: string) => setCollapseExceptions(old => {
    const next = new Set(old); if (next.has(path)) next.delete(path); else next.add(path); return next;
  }), []);
  const dismissFile = useCallback((path: string) => setDismissedFiles(old => new Set(old).add(path)), []);
  const renderSnippet = useCallback((match: LineContentMatch, active: boolean) => renderMatchedSnippet(match.line_text, match.ranges, active), []);
  const highlightSpec: SearchHighlightSpec = useMemo(() => ({ query: searchState.query, caseSensitive: searchState.caseSensitive, wholeWord: searchState.wholeWord, useRegex: searchState.useRegex }), [searchState.query, searchState.caseSensitive, searchState.wholeWord, searchState.useRegex]);
  const triggerJump = useCallback((file: ContentSearchFile, match: LineContentMatch) => onSelectMatch(file.path, match.line_number, match.column, { ...highlightSpec, activeLine: match.line_number, activeColumn: match.column }), [highlightSpec, onSelectMatch]);
  const handleClear = useCallback(() => {
    if (debounceRef.current !== null) { window.clearTimeout(debounceRef.current); debounceRef.current = null; }
    search.clear(); setLastExecutedKey(""); setIssues(null); setIssueError(null); setIssueOffset(0);
    setDismissedFiles(new Set()); setCollapseExceptions(new Set()); setCollapseAll(false);
    onSearchStateChange({ ...searchState, query: "" }); inputRef.current?.focus();
  }, [search.clear, onSearchStateChange, searchState]);
  const handleStopSearch = useCallback(() => {
    if (debounceRef.current !== null) { window.clearTimeout(debounceRef.current); debounceRef.current = null; }
    setLastExecutedKey(currentStateKey); search.stop();
  }, [currentStateKey, search.stop]);
  const readIssues = async (offset: number) => {
    if (!result) return;
    const id = result.search_id;
    try { const page = await api.contentSearchIssues(id, offset, 20); if (api.isCurrent() && taskIdRef.current === id) { setIssues(page); setIssueOffset(offset); setIssueError(null); } }
    catch (error) { if (taskIdRef.current === id) setIssueError(String(error)); }
  };

  const hasExtraFilters =
    Boolean(searchState.includePattern.trim()) ||
    Boolean(searchState.excludePattern.trim()) ||
    !searchState.useIgnoreFiles;

  const isTooShortAuto =
    !searchState.useRegex &&
    effectiveLength === 1 &&
    currentStateKey !== lastExecutedKey;

  const isPendingDebounce =
    effectiveLength > 0 &&
    !isTooShortAuto &&
    currentStateKey !== lastExecutedKey &&
    !loading &&
    !errorMsg;

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-[#181818]"
    >
      {/* 头部标题 + 纯图标工具栏 */}
      <div className="flex min-h-[35px] shrink-0 items-center justify-between px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#cccccc]">
          全局搜索
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            tooltip="刷新搜索结果"
            disabled={!workdir || effectiveLength === 0 || loading}
            icon={<RefreshCw size={13} className={loading ? "animate-spin" : ""} />}
            onClick={() => void executeSearch(searchState)}
          />
          <IconButton
            tooltip={allCollapsed ? "全部展开" : "全部折叠"}
            disabled={visibleFiles.length === 0}
            icon={allCollapsed ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
            onClick={toggleCollapseAll}
          />
          <IconButton
            tooltip="清空搜索与结果"
            align="right"
            disabled={!searchState.query && !result && !errorMsg}
            icon={<Eraser size={13} />}
            onClick={handleClear}
          />
        </div>
      </div>

      {/* 主搜索输入区（VS Code 内嵌 Aa / ab / .* 模式切换） */}
      <div className="shrink-0 bg-[#181818] px-2.5 py-2">
        <div className="flex h-[28px] items-center rounded-[2px] border border-[#3c3c3c] bg-[#313131] pl-2 pr-1 focus-within:border-[#0078d4]">
          <Search size={12} className="mr-1.5 shrink-0 text-[#868686]" />
          <input
            ref={inputRef}
            type="text"
            value={searchState.query}
            onChange={(e) => patchState({ query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                void executeSearch(searchState);
              } else if (e.key === "Escape" && searchState.query) {
                e.stopPropagation();
                handleClear();
              }
            }}
            placeholder="搜索文件内容（Enter 立即搜索）…"
            className="min-w-0 flex-1 border-none bg-transparent text-[12px] text-[#cccccc] placeholder-[#868686] outline-none"
          />
          {searchState.query && (
            <button
              type="button"
              title="清除输入"
              className="mr-0.5 flex h-[18px] w-[18px] shrink-0 cursor-pointer items-center justify-center rounded-[2px] border-none bg-transparent text-[#9d9d9d] hover:bg-[#3c3c3c] hover:text-white"
              onClick={handleClear}
            >
              <X size={11} />
            </button>
          )}
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              title="区分大小写 (Aa)"
              aria-pressed={searchState.caseSensitive}
              className={`flex h-[20px] min-w-[21px] cursor-pointer items-center justify-center rounded-[2px] px-1 font-mono text-[11px] font-semibold transition-colors ${
                searchState.caseSensitive
                  ? "border border-[#0078d4] bg-[#0078d4]/25 text-[#75beff]"
                  : "border border-transparent bg-transparent text-[#868686] hover:bg-[#3c3c3c] hover:text-white"
              }`}
              onClick={() => patchState({ caseSensitive: !searchState.caseSensitive })}
            >
              Aa
            </button>
            <button
              type="button"
              title="全词匹配 (ab)"
              aria-pressed={searchState.wholeWord}
              className={`flex h-[20px] min-w-[21px] cursor-pointer items-center justify-center rounded-[2px] px-1 font-mono text-[11px] font-semibold underline decoration-1 underline-offset-2 transition-colors ${
                searchState.wholeWord
                  ? "border border-[#0078d4] bg-[#0078d4]/25 text-[#75beff]"
                  : "border border-transparent bg-transparent text-[#868686] hover:bg-[#3c3c3c] hover:text-white"
              }`}
              onClick={() => patchState({ wholeWord: !searchState.wholeWord })}
            >
              ab
            </button>
            <button
              type="button"
              title="使用正则表达式 (.*)"
              aria-pressed={searchState.useRegex}
              className={`flex h-[20px] min-w-[21px] cursor-pointer items-center justify-center rounded-[2px] px-1 font-mono text-[11px] font-semibold transition-colors ${
                searchState.useRegex
                  ? "border border-[#0078d4] bg-[#0078d4]/25 text-[#75beff]"
                  : "border border-transparent bg-transparent text-[#868686] hover:bg-[#3c3c3c] hover:text-white"
              }`}
              onClick={() => patchState({ useRegex: !searchState.useRegex })}
            >
              .*
            </button>
          </div>
        </div>

        {/* 切换包含/排除过滤区按钮 */}
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
          <button
            type="button"
            className="flex cursor-pointer items-center gap-1 border-none bg-transparent p-0 text-[#9d9d9d] hover:text-white"
            onClick={() => patchState({ detailsOpen: !searchState.detailsOpen })}
          >
            {searchState.detailsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <Filter size={11} />
            <span>包含 / 排除文件</span>
            {hasExtraFilters && (
              <span className="ml-0.5 inline-block h-1.5 w-1.5 rounded-full bg-[#3794ff]" />
            )}
          </button>

          {(loading || isPendingDebounce) && (
            <span className="flex items-center gap-1.5 text-[#868686]">
              <RefreshCw size={10} className="animate-spin" />
              <span>搜索中…</span>
              {loading && (
                <button
                  type="button"
                  title="立即停止当前后台搜索"
                  className="inline-flex cursor-pointer items-center gap-1 rounded-[2px] border border-[#3c3c3c] bg-[#252526] px-1.5 py-[1px] text-[10.5px] text-[#cccccc] transition-colors hover:border-[#f14c4c]/60 hover:bg-[#5a1d1d] hover:text-white"
                  onClick={handleStopSearch}
                >
                  <Square size={8} className="fill-current" />
                  <span>停止</span>
                </button>
              )}
            </span>
          )}
        </div>

        {/* 包含与排除路径条件 */}
        {searchState.detailsOpen && (
          <div className="mt-2 flex flex-col gap-2">
            <div>
              <div className="mb-1 text-[11px] text-[#9d9d9d]">要包含的文件</div>
              <input
                type="text"
                value={searchState.includePattern}
                onChange={(e) => patchState({ includePattern: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void executeSearch(searchState);
                  }
                }}
                placeholder="例如: src/**, *.ts, !*.test.ts"
                className="h-[24px] w-full rounded-[2px] border border-[#3c3c3c] bg-[#313131] px-2 text-[11.5px] text-[#cccccc] placeholder-[#868686] outline-none focus:border-[#0078d4]"
              />
            </div>

            <div>
              <div className="mb-1 text-[11px] text-[#9d9d9d]">要排除的文件</div>
              <div className="flex h-[24px] items-center rounded-[2px] border border-[#3c3c3c] bg-[#313131] pl-2 pr-1 focus-within:border-[#0078d4]">
                <input
                  type="text"
                  value={searchState.excludePattern}
                  onChange={(e) => patchState({ excludePattern: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void executeSearch(searchState);
                    }
                  }}
                  placeholder="例如: dist/**, *.min.js"
                  className="min-w-0 flex-1 border-none bg-transparent text-[11.5px] text-[#cccccc] placeholder-[#868686] outline-none"
                />
                <button
                  type="button"
                  title="启用 .gitignore 与默认排除规则 (node_modules / target 等)"
                  aria-pressed={searchState.useIgnoreFiles}
                  className={`flex h-[18px] w-[20px] shrink-0 cursor-pointer items-center justify-center rounded-[2px] transition-colors ${
                    searchState.useIgnoreFiles
                      ? "border border-[#0078d4] bg-[#0078d4]/25 text-[#75beff]"
                      : "border border-transparent bg-transparent text-[#868686] hover:bg-[#3c3c3c] hover:text-white"
                  }`}
                  onClick={() => patchState({ useIgnoreFiles: !searchState.useIgnoreFiles })}
                >
                  <ShieldCheck size={12} />
                </button>
              </div>
            </div>
          </div>
        )}

        {isTooShortAuto && (
          <div className="mt-1.5 text-[11px] text-[#868686]">
            输入至少 {MIN_AUTO_SEARCH_LEN} 个字符自动搜索，或按 Enter 立即搜索
          </div>
        )}

        {errorMsg && (
          <div className="mt-1.5 rounded-[2px] border border-[#be1100] bg-[#5a1d1d] px-2 py-1 text-[11px] text-[#f48771] break-words">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Progress reports the entire scan, independently of loaded result pages. */}
      {result && <div className="shrink-0 px-3 py-1 text-[11px] text-[#868686]" data-testid="content-search-progress">
        <div>在 {result.total_files} 个文件中找到 {result.total_matches} 个结果{dismissedFiles.size > 0 ? `（隐藏 ${dismissedFiles.size} 个文件）` : ""}</div>
        <div>{({ running: "搜索中", completed: "搜索完成", stopped: "已停止，保留部分结果", partial: "扫描结束，部分文件未能搜索", failed: "搜索失败，保留部分结果" })[result.state]} · 已扫描 {result.searched_files} 个文件</div>
        {(result.skipped_binary > 0 || result.skipped_encoding > 0 || result.failed_files > 0) && <div>跳过二进制 {result.skipped_binary} · 编码不支持 {result.skipped_encoding} · 读取失败 {result.failed_files}
          {(result.skipped_encoding + result.failed_files > 0) && <button className="ml-2 text-[#75beff]" onClick={() => void readIssues(0)}>查看详情</button>}
        </div>}
        {issueError && <div className="text-[#f48771]">{issueError}</div>}
        {issues && <div className="mt-1 max-h-32 overflow-auto">
          {issues.map((issue, index) => <div className="break-all" key={index}>{issue.path || "目录遍历"}：{issue.reason}</div>)}
          <button className="mr-2 text-[#75beff]" onClick={() => setIssues(null)}>收起</button>
          {issueOffset > 0 && <button className="mr-2 text-[#75beff]" onClick={() => void readIssues(Math.max(0, issueOffset - 20))}>上一页</button>}
          {issueOffset + issues.length < result.skipped_encoding + result.failed_files && <button className="text-[#75beff]" onClick={() => void readIssues(issueOffset + 20)}>下一页</button>}
        </div>}
      </div>}
      {!workdir ? <div className="px-4 py-9 text-center text-xs text-[#868686]">请先打开一个工作区</div>
        : effectiveLength === 0 ? <div className="px-4 py-9 text-center text-xs text-[#868686]">输入关键词或正则表达式搜索工作区文件内容</div>
        : result ? <>
          {result.total_files === 0 && <div className="px-4 py-4 text-center text-xs text-[#868686]">{loading ? "正在扫描工作区…" : "未找到匹配结果"}</div>}
          <ContentSearchResults key={result.search_id} api={api} searchId={result.search_id} files={search.files} collapsed={isCollapsed} dismissed={dismissedFiles} activePath={activePath} activeLine={activeLine} onSelect={triggerJump} onCopyPath={onCopyPath}
            onCollapse={toggleFile}
            onDismiss={dismissFile}
            renderSnippet={renderSnippet} />
        </> : loading ? <div className="px-4 py-9 text-center text-xs text-[#868686]">正在启动搜索…</div> : null}
    </div>
  );
});
