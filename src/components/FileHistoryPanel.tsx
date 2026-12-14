import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, GitCommitHorizontal, LoaderCircle, RefreshCw } from "lucide-react";
import { createApi } from "../api";
import type { FileHistoryEntry } from "../historyTypes";

function date(timestamp: number) {
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(timestamp * 1000));
}

export function FileHistoryPanel({ workspace, path, onBack, onSelect, onCompare }: {
  workspace: string; path: string; onBack: () => void; onSelect: (oid: string, path: string) => void; onCompare: (older: FileHistoryEntry, newer: FileHistoryEntry) => void;
}) {
  const api = useMemo(() => createApi(workspace), [workspace]);
  const [entries, setEntries] = useState<FileHistoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<FileHistoryEntry[]>([]);
  const sequence = useRef(0);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const load = useCallback(async (reset: boolean) => {
    const request = ++sequence.current;
    const skip = reset ? 0 : entriesRef.current.length;
    setLoading(true); setError(null);
    try {
      const page = await api.fileHistory(path, skip, 50);
      if (!api.isCurrent() || request !== sequence.current) return;
      setEntries(previous => reset ? page.entries : [...previous, ...page.entries]);
      setHasMore(page.has_more);
    } catch (cause) {
      if (!api.isCurrent() || request !== sequence.current) return;
      setError(String(cause));
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, [api, path]);
  useEffect(() => { setEntries([]); void load(true); return () => { sequence.current++; }; }, [load]);

  return <div className="flex min-h-0 flex-1 flex-col bg-[#181818]">
    <div className="flex h-[35px] shrink-0 items-center gap-2 border-b border-[#2b2b2b] px-2.5">
      <button type="button" aria-label="返回左侧面板" title="返回左侧面板" onClick={onBack} className="rounded p-1 text-[#9d9d9d] hover:bg-[#2a2d2e] hover:text-white"><ArrowLeft size={14}/></button>
      <span className="min-w-0 flex-1 truncate text-[11px] font-semibold uppercase tracking-wider text-[#cccccc]" title={path}>文件历史 · {path}</span>
      <button type="button" disabled={selected.length !== 2} onClick={() => { const indexes = selected.map(item => entries.findIndex(entry => entry.commit.oid === item.commit.oid)); const olderIndex = Math.max(...indexes), newerIndex = Math.min(...indexes); const older = entries[olderIndex], newer = entries[newerIndex]; if (older && newer) onCompare(older, newer); }} className="rounded px-1.5 py-1 text-[10px] text-[#4daafc] hover:bg-[#2a2d2e] disabled:cursor-default disabled:text-[#626262]">比较 {selected.length}/2</button>
      <button type="button" aria-label="刷新文件历史" title="刷新文件历史" onClick={() => void load(true)} className="rounded p-1 text-[#9d9d9d] hover:bg-[#2a2d2e] hover:text-white"><RefreshCw size={13}/></button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto py-1" aria-label="文件修改历史">
      {entries.map((entry) => { const {commit, path: versionPath} = entry; const checked = selected.some(item => item.commit.oid === commit.oid); return <div key={commit.oid} className="group flex items-start border-l-2 border-transparent hover:border-[#0078d4] hover:bg-[#2a2d2e]">
        <label className="flex h-8 shrink-0 cursor-pointer items-center pl-2" title="选择此版本用于比较"><input type="checkbox" checked={checked} onChange={event => setSelected(current => event.target.checked ? current.length < 2 ? [...current, entry] : [current[1], entry] : current.filter(item => item.commit.oid !== commit.oid))}/></label>
        <button type="button" onClick={() => onSelect(commit.oid, versionPath)} className="flex min-w-0 flex-1 flex-col gap-1 px-2 py-2 text-left" title={commit.summary + "\n" + commit.oid}>
          <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-[#cccccc]"><GitCommitHorizontal size={13} className="shrink-0 text-[#9d9d9d]"/><span className="truncate">{commit.summary || "(无提交信息)"}</span></span>
          <span className="flex min-w-0 items-center justify-between gap-2 pl-[19px] text-[10.5px] text-[#858585]"><span className="truncate">{commit.author_name} · {date(commit.timestamp)}</span><code className="shrink-0">{commit.short_oid}</code></span>
        </button>
      </div>;})}
      {loading && <div role="status" className="flex items-center justify-center gap-2 p-4 text-[11px] text-[#858585]"><LoaderCircle size={13} className="animate-spin"/>正在读取文件历史…</div>}
      {error && <div className="p-3 text-[11px] text-[#f48771]">读取失败：{error}<button type="button" onClick={() => void load(entries.length === 0)} className="ml-2 text-[#4daafc]">重试</button></div>}
      {!loading && !error && entries.length === 0 && <div className="p-4 text-center text-[11px] text-[#858585]">没有找到该文件的提交历史</div>}
      {hasMore && <button type="button" disabled={loading} onClick={() => void load(false)} className="w-full p-2 text-[11px] text-[#4daafc] hover:bg-[#2a2d2e]">加载更多</button>}
    </div>
  </div>;
}
