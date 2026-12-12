import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ChevronRight, Folder } from "lucide-react";
import { createApi } from "../api";
import type { FileEntry } from "../types";
import { FileTypeIcon } from "./FileIcon";

const parentPath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

interface Props {
  workdir: string;
  selectedPath: string;
  anchor: HTMLButtonElement;
  breadcrumbContainer: HTMLDivElement | null;
  onOpenFile: (path: string) => void;
  onClose: () => void;
}

export function BreadcrumbPicker({ workdir, selectedPath, anchor, breadcrumbContainer, onOpenFile, onClose }: Props) {
  const api = useMemo(() => createApi(workdir), [workdir]);
  const dialog = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [directory, setDirectory] = useState(() => parentPath(selectedPath));
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const rect = anchor.getBoundingClientRect();
  const width = Math.min(340, Math.max(0, window.innerWidth - 16));
  const below = window.innerHeight - rect.bottom >= 180;
  const availableHeight = Math.max(100, Math.min(380, below ? window.innerHeight - rect.bottom - 12 : rect.top - 12));
  const filtered = useMemo(() => entries.filter(entry => entry.name.toLowerCase().includes(query.trim().toLowerCase())), [entries, query]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError(null); setEntries([]);
    void api.readDir(directory).then(result => {
      if (cancelled || !api.isCurrent()) return;
      const sorted = [...result].sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name));
      setEntries(sorted);
      setActive(Math.max(0, sorted.findIndex(entry => entry.path === selectedPath)));
    }).catch(reason => {
      if (!cancelled && api.isCurrent()) setError(String(reason));
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [api, directory, selectedPath, retry]);

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, filtered]);
  useEffect(() => {
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!dialog.current?.contains(target) && !breadcrumbContainer?.contains(target)) onClose();
    };
    const scroll = (event: Event) => { if (event.target instanceof Node && !dialog.current?.contains(event.target)) onClose(); };
    document.addEventListener("mousedown", outside);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("mousedown", outside);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [breadcrumbContainer, onClose]);

  function navigate(path: string) {
    setDirectory(path); setQuery(""); setActive(0); input.current?.focus();
  }
  function choose(entry: FileEntry) {
    if (entry.is_dir) navigate(entry.path);
    else onOpenFile(entry.path);
  }

  return createPortal(<div ref={dialog} role="dialog" aria-label="路径导航"
    className="fixed z-[80] flex flex-col overflow-hidden rounded-[4px] border border-[#454545] bg-[#252526] text-[12px] text-[#cccccc] shadow-[0_8px_24px_rgba(0,0,0,0.6)]"
    style={{ width, maxHeight: availableHeight, left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), ...(below ? { top: rect.bottom + 4 } : { bottom: window.innerHeight - rect.top + 4 }) }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" || event.key === "Tab") { if (event.key === "Escape") event.preventDefault(); event.stopPropagation(); onClose(); }
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault(); event.stopPropagation();
        setActive(previous => filtered.length ? (previous + (event.key === "ArrowDown" ? 1 : -1) + filtered.length) % filtered.length : 0);
      } else if (event.key === "Enter" && event.target === input.current) {
        event.preventDefault(); event.stopPropagation(); if (!loading && filtered[active]) choose(filtered[active]);
      } else if (event.key === "ArrowRight" && filtered[active]?.is_dir) {
        event.preventDefault(); navigate(filtered[active].path);
      } else if (event.key === "ArrowLeft" && !query && directory) {
        event.preventDefault(); navigate(parentPath(directory));
      }
    }}>
    <div className="flex shrink-0 items-center gap-1 border-b border-[#3c3c3c] px-2 py-1.5">
      {directory && <button type="button" aria-label="返回上级目录" className="cursor-pointer rounded p-0.5 hover:bg-[#37373d]" onClick={() => navigate(parentPath(directory))}><ArrowLeft size={13} /></button>}
      <span className="truncate text-[#9d9d9d]" title={directory || workdir}>{directory || "项目根目录"}</span>
    </div>
    <div className="shrink-0 p-1.5"><input ref={input} aria-label="搜索同级文件或目录" placeholder="搜索同级文件或目录…"
      className="w-full rounded-[2px] border border-[#3c3c3c] bg-[#313131] px-2 py-1 outline-none focus:border-[#0078d4]"
      value={query} onChange={event => { setQuery(event.target.value); setActive(0); }} /></div>
    {loading ? <div role="status" className="px-3 py-2 text-[#9d9d9d]">正在读取目录…</div> : error ? <div role="alert" className="px-3 py-2">
      <p className="m-0 break-words">读取目录失败：{error}</p><button type="button" className="mt-1 cursor-pointer text-[#75beff]" onClick={() => setRetry(previous => previous + 1)}>重试</button>
    </div> : <div role="listbox" aria-label="同级目录和文件" className="min-h-0 overflow-auto pb-1">
      {!filtered.length && <div className="px-3 py-2 text-[#9d9d9d]">{query ? "没有匹配的文件或目录" : "空目录"}</div>}
      {filtered.map((entry, index) => <button key={entry.path} type="button" role="option" aria-selected={index === active} title={entry.path}
        className={`flex w-full cursor-pointer items-center gap-2 px-3 py-1 text-left ${index === active ? "bg-[#04395e] text-white" : "hover:bg-[#2a2d2e]"}`}
        onMouseEnter={() => setActive(index)} onClick={() => choose(entry)}>
        {entry.is_dir ? <Folder size={14} className="shrink-0 text-[#dcb67a]" /> : <FileTypeIcon name={entry.name} isMarkdown={entry.is_markdown} isImage={entry.is_image} />}
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>{entry.is_dir && <ChevronRight size={12} className="shrink-0" />}
      </button>)}
    </div>}
  </div>, document.body);
}
