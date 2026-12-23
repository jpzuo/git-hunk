import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Folder, FolderOpen, GitBranch } from "lucide-react";
import { createApi } from "../api";
import type { CommitTreeEntry } from "../historyTypes";
import { FileTypeIcon } from "./FileIcon";

export interface SnapshotTreeState {
  directories: Map<string, CommitTreeEntry[]>;
  expanded: Set<string>;
}

interface Props {
  workdir: string;
  oid: string;
  state: SnapshotTreeState;
  selectedPath: string | null;
  onSelectFile: (path: string) => void;
}

// The parent keys this component by workspace and full commit OID. Only successful
// directory reads are cached, so errors remain retryable when the view reopens.
export function CommitSnapshotTree({ workdir, oid, state, selectedPath, onSelectFile }: Props) {
  const api = useMemo(() => createApi(workdir), [workdir]);
  const [directories, setDirectories] = useState(() => new Map(state.directories));
  const [expanded, setExpanded] = useState(() => new Set(state.expanded));
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const pending = useRef(new Set<string>());
  const mounted = useRef(false);

  async function load(path: string) {
    if (state.directories.has(path) || pending.current.has(path)) return;
    pending.current.add(path);
    setLoading(previous => new Set(previous).add(path));
    setErrors(previous => { const next = { ...previous }; delete next[path]; return next; });
    try {
      const entries = await api.commitTree(oid, path);
      if (!mounted.current || !api.isCurrent()) return;
      state.directories.set(path, entries);
      setDirectories(new Map(state.directories));
    } catch (error) {
      if (mounted.current && api.isCurrent()) setErrors(previous => ({ ...previous, [path]: String(error) }));
    } finally {
      pending.current.delete(path);
      if (mounted.current) setLoading(previous => { const next = new Set(previous); next.delete(path); return next; });
    }
  }

  useEffect(() => {
    mounted.current = true;
    void load("");
    for (const path of state.expanded) void load(path);
    return () => { mounted.current = false; };
    // Identity is fixed by the parent's workspace/OID key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggle(path: string) {
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else { next.add(path); void load(path); }
    state.expanded = next;
    setExpanded(next);
  }

  function renderDirectory(path: string, depth: number): React.ReactNode {
    const entries = directories.get(path);
    if (errors[path]) return <div role="alert" className="py-2 pr-3 text-[12px] text-vsc-git-modified" style={{ paddingLeft: 12 + depth * 14 }}>
      <div className="break-words">读取目录失败：{errors[path]}</div>
      <button type="button" className="mt-1 cursor-pointer text-vsc-accent-fg" onClick={() => void load(path)}>重试</button>
    </div>;
    if (!entries || loading.has(path)) return <div role="status" className="py-2 text-[12px] text-vsc-fg-dim" style={{ paddingLeft: 12 + depth * 14 }}>正在读取目录…</div>;
    if (!entries.length) return <div className="py-2 text-[12px] text-vsc-fg-dim" style={{ paddingLeft: 12 + depth * 14 }}>{path ? "空目录" : "该提交的项目快照为空"}</div>;
    return entries.map(entry => {
      const isDirectory = entry.kind === "tree";
      const open = expanded.has(entry.path);
      const submodule = entry.kind === "gitlink";
      return <div key={entry.path}>
        <button type="button"
          aria-expanded={isDirectory ? open : undefined}
          disabled={submodule}
          title={submodule ? `${entry.path} · 子模块 ${entry.oid}` : entry.path}
          className={`mx-1.5 flex min-h-[26px] items-center gap-1.5 rounded-lg pr-3 text-left text-[12px] transition-colors ${submodule ? "text-vsc-fg-dim" : selectedPath === entry.path ? "cursor-pointer bg-vsc-selection text-vsc-fg-bright" : "cursor-pointer text-vsc-fg hover:bg-vsc-hover"}`}
          style={{ paddingLeft: 10 + depth * 14 }}
          onClick={() => isDirectory ? toggle(entry.path) : onSelectFile(entry.path)}>
          {isDirectory ? open ? <ChevronDown size={12} className="shrink-0" /> : <ChevronRight size={12} className="shrink-0" /> : <span className="w-3 shrink-0" />}
          {isDirectory ? open ? <FolderOpen size={14} className="shrink-0 text-vsc-git-modified" /> : <Folder size={14} className="shrink-0 text-vsc-git-modified" /> : submodule ? <GitBranch size={14} className="shrink-0" /> : <FileTypeIcon name={entry.name} isMarkdown={/[.](md|markdown|mdown)$/i.test(entry.name)} isImage={/[.](png|jpe?g|gif|svg|webp|ico|bmp|avif)$/i.test(entry.name)} />}
          <span className="min-w-0 truncate">{entry.name}</span>
          {submodule && <span className="ml-auto shrink-0 font-mono text-[10px]">子模块 {entry.oid.slice(0, 7)}</span>}
          {entry.file_mode === 0o120000 && <span className="ml-auto shrink-0 text-[10px] text-vsc-fg-dim">符号链接</span>}
        </button>
        {isDirectory && open && renderDirectory(entry.path, depth + 1)}
      </div>;
    });
  }

  return <div aria-label="项目快照目录" className="min-h-0 flex-1 overflow-auto py-1">{renderDirectory("", 0)}</div>;
}
