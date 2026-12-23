/**
 * 提交历史列表，保留虚拟滚动、搜索和提交选择。
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GitMerge } from "lucide-react";
import type { CommitRef, HistoryCommit } from "../historyTypes";

const ROW_HEIGHT = 30;
const OVERSCAN = 12;

function formatTime(ts: number): string {
  const now = Date.now() / 1000;
  const diff = now - ts;
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`;
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function refBadgeClass(kind: CommitRef["kind"]): string {
  if (kind === "head") return "bg-vsc-fg-bright/15 text-vsc-fg-bright font-semibold ring-1 ring-inset ring-vsc-fg-bright/10";
  if (kind === "local_branch") return "bg-vsc-fg-bright/10 text-vsc-fg";
  if (kind === "remote_branch") return "bg-vsc-fg-bright/5 text-vsc-fg-muted";
  return "bg-vsc-warning/15 text-vsc-git-modified";
}

function renderMatchHighlight(
  text: string,
  query: string,
  isSelected: boolean,
): React.ReactNode {
  if (!query) return text;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return text;
  const end = idx + query.length;
  return (
    <>
      {text.slice(0, idx)}
      <span
        className={
          isSelected
            ? "rounded-md bg-vsc-find-active-bg px-[1px] font-semibold text-vsc-find-active-fg"
            : "rounded-md bg-vsc-find-bg px-[1px] font-semibold text-vsc-find-fg"
        }
      >
        {text.slice(idx, end)}
      </span>
      {text.slice(end)}
    </>
  );
}

interface Props {
  commits: HistoryCommit[];
  selectedOid: string | null;
  loading: boolean;
  hasMore: boolean;
  searchQuery?: string;
  initialScrollTop?: number;
  onScrollTopChange?: (scrollTop: number) => void;
  onSelect: (oid: string) => void;
  onDoubleClick?: (oid: string) => void;
  onLoadMore: () => void;
}

export const CommitList = memo(function CommitList({
  commits,
  selectedOid,
  loading,
  hasMore,
  searchQuery = "",
  initialScrollTop = 0,
  onScrollTopChange,
  onSelect,
  onDoubleClick,
  onLoadMore,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollRaf = useRef<number | null>(null);
  const restoredRef = useRef(false);
  const prevSearchQueryRef = useRef(searchQuery);
  const [scrollTop, setScrollTop] = useState(initialScrollTop);
  const [viewportHeight, setViewportHeight] = useState(600);

  const normalizedSearch = searchQuery.trim();
  const isSearchMode = normalizedSearch.length > 0;
  const onScrollTopChangeRef = useRef(onScrollTopChange);
  onScrollTopChangeRef.current = onScrollTopChange;

  // 仅当筛选词变化时重置滚动条回顶部；切回视图恢复 initialScrollTop 不受影响
  useEffect(() => {
    if (prevSearchQueryRef.current === searchQuery) return;
    prevSearchQueryRef.current = searchQuery;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = 0;
    }
    setScrollTop(0);
    onScrollTopChangeRef.current?.(0);
  }, [searchQuery]);

  useLayoutEffect(() => {
    if (restoredRef.current || commits.length === 0) return;
    const el = scrollRef.current;
    if (!el || el.clientHeight <= 0) return;
    const vh = el.clientHeight;
    if (initialScrollTop > 0) {
      const maxTop = Math.max(0, commits.length * ROW_HEIGHT - vh);
      const clamped = Math.min(maxTop, Math.max(0, initialScrollTop));
      el.scrollTop = clamped;
      setScrollTop(clamped);
    }
    setViewportHeight(vh);
    restoredRef.current = true;
  }, [commits.length, initialScrollTop]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewportHeight(el.clientHeight));
    ro.observe(el);
    setViewportHeight(el.clientHeight);
    return () => ro.disconnect();
  }, [commits.length]);

  const { start, end } = useMemo(() => {
    const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
    const visible = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
    return { start: first, end: Math.min(commits.length, first + visible) };
  }, [scrollTop, viewportHeight, commits.length]);

  const visible = useMemo(() => commits.slice(start, end), [commits, start, end]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el) {
      onScrollTopChange?.(el.scrollTop);
    }
    if (scrollRaf.current !== null) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = null;
      const currentEl = scrollRef.current;
      if (!currentEl) return;
      setScrollTop(currentEl.scrollTop);
      onScrollTopChange?.(currentEl.scrollTop);
      if (hasMore && !loading) {
        const bottom = currentEl.scrollHeight - currentEl.scrollTop - currentEl.clientHeight;
        if (bottom < ROW_HEIGHT * 10) onLoadMore();
      }
    });
  }, [hasMore, loading, onLoadMore, onScrollTopChange]);

  useEffect(() => {
    return () => {
      if (scrollRaf.current !== null) {
        cancelAnimationFrame(scrollRaf.current);
      }
    };
  }, []);

  if (loading && commits.length === 0) {
    return (
      <div className="flex items-center justify-center flex-1 h-full bg-vsc-editor text-vsc-fg-dim text-[13px]">
        加载提交历史…
      </div>
    );
  }

  if (commits.length === 0) {
    if (isSearchMode) {
      return (
        <div className="flex flex-col items-center justify-center flex-1 h-full bg-vsc-editor text-vsc-fg-dim text-[13px] gap-1 px-6 text-center">
          <p className="m-0 text-vsc-fg">未找到匹配的提交记录</p>
          <p className="m-0 text-[12px] text-vsc-fg-dim">
            当前分支范围内没有包含 “{normalizedSearch}” 的提交、作者、哈希或引用
          </p>
        </div>
      );
    }
    return (
      <div className="flex flex-col items-center justify-center flex-1 h-full bg-vsc-editor text-vsc-fg-dim text-[13px] gap-1">
        <p className="m-0 text-vsc-fg">这个仓库还没有任何提交</p>
        <p className="m-0 text-[12px] text-vsc-fg-dim">做一次提交后，这里会显示提交记录</p>
      </div>
    );
  }

  return (
    <div
      aria-label="提交历史列表"
      className="flex-1 overflow-auto min-h-0 bg-vsc-editor relative select-none"
      ref={scrollRef}
      onScroll={onScroll}
    >
      <div className="relative" style={{ height: commits.length * ROW_HEIGHT }}>
        <div
          className="absolute left-0 right-0 top-0"
          style={{ transform: `translateY(${start * ROW_HEIGHT}px)` }}
        >
          {visible.map((c) => {
            const isSelected = selectedOid === c.oid;
            return (
              <div
                key={c.oid}
                className={`mx-1.5 flex items-center rounded-lg px-3 cursor-pointer transition-colors ${
                  isSelected
                    ? "bg-vsc-selection text-vsc-fg-bright"
                    : "hover:bg-vsc-hover text-vsc-fg"
                }`}
                style={{ height: ROW_HEIGHT }}
                onClick={() => onSelect(c.oid)}
                onDoubleClick={() => onDoubleClick?.(c.oid)}
              >
                <div className="flex items-center gap-2 flex-1 min-w-0">
                  {c.parents.length > 1 && (
                    <span className="inline-flex shrink-0 text-vsc-fg-dim" title="合并提交" aria-label="合并提交">
                      <GitMerge size={13} />
                    </span>
                  )}
                  {c.refs.length > 0 && (
                    <span className="inline-flex items-center gap-1 shrink-0">
                      {c.refs.map((r, ri) => (
                        <span
                          key={`${r.kind}-${r.name}-${ri}`}
                          className={`px-1.5 py-0.5 text-[10.5px] leading-none rounded-full font-medium ${refBadgeClass(r.kind)}`}
                          title={
                            r.kind === "local_branch"
                              ? "本地分支"
                              : r.kind === "remote_branch"
                                ? "远程分支"
                                : r.kind === "tag"
                                  ? "标签"
                                  : "HEAD"
                          }
                        >
                          {isSearchMode
                            ? renderMatchHighlight(r.name, normalizedSearch, isSelected)
                            : r.name}
                        </span>
                      ))}
                    </span>
                  )}
                  <span
                    className={`text-[12.5px] truncate flex-1 ${
                      isSelected ? "text-vsc-fg-bright font-medium" : "text-vsc-fg"
                    }`}
                    title={c.summary}
                  >
                    {c.summary
                      ? isSearchMode
                        ? renderMatchHighlight(c.summary, normalizedSearch, isSelected)
                        : c.summary
                      : "(无提交信息)"}
                  </span>
                  <span className="inline-flex items-center gap-3 text-[11.5px] shrink-0 ml-2">
                    <span className={isSelected ? "text-vsc-fg-bright/85" : "text-vsc-fg-muted"}>
                      {isSearchMode
                        ? renderMatchHighlight(c.author_name, normalizedSearch, isSelected)
                        : c.author_name}
                    </span>
                    <span className={`w-[72px] text-right ${isSelected ? "text-vsc-fg-bright/75" : "text-vsc-fg-dim"}`}>
                      {formatTime(c.timestamp)}
                    </span>
                    <span className={`font-mono w-[58px] text-right ${isSelected ? "text-vsc-fg-bright/70" : "text-vsc-fg-dim"}`}>
                      {isSearchMode
                        ? renderMatchHighlight(c.short_oid, normalizedSearch, isSelected)
                        : c.short_oid}
                    </span>
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {loading && commits.length > 0 && (
        <div className="sticky bottom-2 mx-auto w-fit px-3 py-1 rounded-full bg-vsc-elevated text-[11px] text-vsc-fg shadow-lg">
          加载中…
        </div>
      )}
    </div>
  );
});
