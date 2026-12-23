import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Copy, X } from "lucide-react";
import type { RepositoryApi } from "../api";
import type { ContentSearchFile, LineContentMatch } from "../types";
import { FileTypeIcon } from "./FileIcon";

const ROW_HEIGHT = 24;
const PAGE_SIZE = 128;
const MAX_CACHED_PAGES = 24;
type Span = { file: ContentSearchFile; start: number; end: number };
type Props = {
  api: RepositoryApi; searchId: string; files: ContentSearchFile[];
  collapsed: (path: string) => boolean; dismissed: Set<string>;
  onCollapse: (path: string) => void; onDismiss: (path: string) => void;
  activePath: string | null; activeLine?: number;
  onSelect: (file: ContentSearchFile, match: LineContentMatch) => void;
  onCopyPath?: (path: string) => void;
  renderSnippet: (match: LineContentMatch, active: boolean) => React.ReactNode;
};

/** Virtual rows use file-level spans, never an array of every match. */
export const ContentSearchResults = memo(function ContentSearchResults(props: Props) {
  const { api, searchId, files, collapsed, dismissed } = props;
  const viewport = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const [selected, setSelected] = useState<{ fileId: number; offset: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cacheVersion, repaint] = useState(0);
  const selectionSequence = useRef(0);
  const cache = useRef(new Map<string, LineContentMatch[]>());
  const pending = useRef(new Map<string, Promise<LineContentMatch[]>>());
  const visiblePages = useRef(new Set<string>());
  const pruneCache = useCallback(() => {
    const capacity = Math.max(MAX_CACHED_PAGES, visiblePages.current.size);
    for (const key of cache.current.keys()) {
      if (cache.current.size <= capacity) break;
      if (!visiblePages.current.has(key)) cache.current.delete(key);
    }
  }, []);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const element = viewport.current!;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    setHeight(element.clientHeight);
    return () => observer.disconnect();
  }, []);

  const layout = useMemo(() => {
    const spans: Span[] = [];
    let count = 0;
    for (const file of files) {
      if (dismissed.has(file.path)) continue;
      const length = 1 + (collapsed(file.path) ? 0 : file.record_count);
      spans.push({ file, start: count, end: count + length });
      count += length;
    }
    return { spans, count };
  }, [files, dismissed, collapsed]);
  const spanAt = useCallback((row: number) => {
    let lo = 0, hi = layout.spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (layout.spans[mid].end <= row) lo = mid + 1; else hi = mid;
    }
    return layout.spans[lo];
  }, [layout]);

  const loadPage = useCallback((file: ContentSearchFile, page: number) => {
    const key = `${file.id}:${page}`;
    const available = Math.min(PAGE_SIZE, file.record_count - page * PAGE_SIZE);
    const loaded = cache.current.get(key);
    if (loaded && loaded.length >= available) {
      cache.current.delete(key); cache.current.set(key, loaded);
      return Promise.resolve(loaded);
    }
    const running = pending.current.get(key);
    if (running) return running;
    const request = api.contentSearchMatches(searchId, file.id, page * PAGE_SIZE, PAGE_SIZE).then(records => {
      if (alive.current) {
        cache.current.delete(key); cache.current.set(key, records);
        pruneCache();
        repaint(value => value + 1);
      }
      return records;
    }).finally(() => pending.current.delete(key));
    pending.current.set(key, request);
    return request;
  }, [api, searchId, pruneCache]);

  // Browsers cap element heights. Scale the scroll track for huge result sets,
  // while keeping rendered rows at their normal height and every row addressable.
  const logicalHeight = layout.count * ROW_HEIGHT;
  const canvasHeight = Math.min(logicalHeight, 8_000_000);
  const scrollScale = Math.max(1, (logicalHeight - height) / Math.max(1, canvasHeight - height));
  const logicalTop = scrollTop * scrollScale;
  const first = Math.max(0, Math.floor(logicalTop / ROW_HEIGHT) - 8);
  const last = Math.min(layout.count, Math.ceil((logicalTop + height) / ROW_HEIGHT) + 8);
  const rows = useMemo(() => {
    const rows: { row: number; span: Span; offset: number }[] = [];
    for (let row = first; row < last; row++) {
      const span = spanAt(row);
      if (span) rows.push({ row, span, offset: row - span.start - 1 });
    }
    return rows;
  }, [first, last, spanAt]);
  useEffect(() => {
    const pages = new Map<string, { file: ContentSearchFile; page: number }>();
    for (const { span, offset } of rows) {
      if (offset >= 0) { const page = Math.floor(offset / PAGE_SIZE); pages.set(`${span.file.id}:${page}`, { file: span.file, page }); }
    }
    visiblePages.current = new Set(pages.keys());
    pruneCache();
    for (const { file, page } of pages.values()) void loadPage(file, page).catch(error => { if (alive.current) setError(String(error)); });
  }, [rows, loadPage, cacheVersion, pruneCache]);
  useEffect(() => {
    const element = viewport.current!;
    const maximum = Math.max(0, canvasHeight - height);
    if (element.scrollTop > maximum) { element.scrollTop = maximum; setScrollTop(maximum); }
  }, [canvasHeight, height]);

  const select = async (span: Span, offset: number) => {
    const sequence = ++selectionSequence.current;
    setSelected({ fileId: span.file.id, offset });
    try {
      const records = await loadPage(span.file, Math.floor(offset / PAGE_SIZE));
      if (!alive.current || sequence !== selectionSequence.current) return;
      const match = records[offset % PAGE_SIZE];
      if (match) props.onSelect(span.file, match);
    } catch (error) { if (alive.current) setError(String(error)); }
  };
  const navigate = (event: React.KeyboardEvent) => {
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
    const current = selected && layout.spans.find(span => span.file.id === selected.fileId && selected.offset < span.end - span.start - 1);
    let row = current && selected ? current.start + 1 + selected.offset : -1;
    const direction = event.key === "ArrowUp" ? -1 : 1;
    if (event.key !== "Enter") row += direction;
    if (row < 0) row = 0;
    while (row >= 0 && row < layout.count) {
      const span = spanAt(row);
      if (!span) return;
      const offset = row - span.start - 1;
      if (offset >= 0) {
        event.preventDefault();
        const element = viewport.current!;
        if (row * ROW_HEIGHT < logicalTop || (row + 1) * ROW_HEIGHT > logicalTop + height) element.scrollTop = Math.max(0, row * ROW_HEIGHT - height / 2) / scrollScale;
        void select(span, offset);
        return;
      }
      row += direction;
    }
  };
  return <div ref={viewport} data-testid="content-search-results" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden outline-none" tabIndex={0} onScroll={event => setScrollTop(event.currentTarget.scrollTop)} onKeyDown={navigate}>
    {error && <div className="px-3 text-xs text-vsc-danger-fg">结果读取失败：{error}</div>}
    <div style={{ height: canvasHeight, position: "relative" }}>
      {rows.map(({ row, span, offset }) => {
        const file = span.file;
        const style = { position: "absolute" as const, top: row * ROW_HEIGHT - logicalTop + scrollTop, height: ROW_HEIGHT, left: 0, right: 0 };
        if (offset < 0) return <div key={`${file.id}:header`} data-search-row="file" style={style} className="group flex cursor-pointer items-center gap-1 px-2 text-xs text-vsc-fg hover:bg-vsc-hover" title={file.path} onClick={() => props.onCollapse(file.path)}>
          {collapsed(file.path) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          <FileTypeIcon name={file.name} isMarkdown={file.is_markdown} isImage={file.is_image} />
          <span className="shrink-0 font-medium">{file.name}</span><span className="min-w-0 flex-1 truncate text-[11px] text-vsc-fg-dim">{file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : ""}</span>
          {props.onCopyPath && <button title="复制相对路径" className="hidden group-hover:block text-vsc-fg-muted hover:text-vsc-fg-bright" onClick={event => { event.stopPropagation(); props.onCopyPath?.(file.path); }}><Copy size={11} /></button>}
          <button title="从结果中移除" className="hidden group-hover:block text-vsc-fg-muted hover:text-vsc-fg-bright" onClick={event => { event.stopPropagation(); props.onDismiss(file.path); }}><X size={11} /></button><span className="rounded-full bg-vsc-elevated px-1.5 text-[10px] text-vsc-fg-muted">{file.match_count}</span>
        </div>;
        const match = cache.current.get(`${file.id}:${Math.floor(offset / PAGE_SIZE)}`)?.[offset % PAGE_SIZE];
        const active = (selected?.fileId === file.id && selected.offset === offset) || (props.activePath === file.path && props.activeLine === match?.line_number);
        return <div key={`${file.id}:${offset}`} data-search-row="match" style={style} className={`flex cursor-pointer items-center gap-1.5 pl-5 pr-2 font-mono text-[11.5px] ${active ? "bg-vsc-selection text-vsc-fg-bright" : "text-vsc-fg hover:bg-vsc-hover"}`} title={match ? `${file.path}:${match.line_number}:${match.column}` : "加载结果…"} onClick={() => { viewport.current?.focus(); void select(span, offset); }}>
          <span className="w-8 shrink-0 text-right text-[10.5px] text-vsc-fg-dim">{match?.line_number}</span><span className="min-w-0 flex-1 truncate whitespace-pre">{match ? props.renderSnippet(match, active) : "加载结果…"}</span>
        </div>;
      })}
    </div>
  </div>;
});
