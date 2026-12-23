import { useState } from "react";
import type { FileAction, GitFileTarget } from "../types";
import { isCancelledAction } from "../utils/actionErrors";

interface Props {
  action: FileAction;
  files: GitFileTarget[];
  onApply: (files: GitFileTarget[]) => Promise<void>;
  onClose: () => void;
  /** 嵌入命令面板：去掉遮罩，由容器负责逐层返回。 */
  embedded?: boolean;
  onDone?: (count: number) => void;
}
const names = { stage: "暂存", unstage: "取消暂存", discard: "丢弃" };
const areas = { staged: "已暂存", unstaged: "未暂存", untracked: "未跟踪" };

export function GitFileActionPicker({ action, files, onApply, onClose, embedded = false, onDone }: Props) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const visible = files.filter(file => file.path.toLowerCase().includes(query.toLowerCase()));
  const chosen = files.filter(file => selected.has(file.path));
  const toggle = (path: string) => setSelected(current => {
    const next = new Set(current);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  });

  return (
    <div className={embedded ? "contents" : "fixed inset-0 z-50 flex items-start justify-center pt-[48px] bg-vsc-backdrop"} onMouseDown={embedded ? undefined : onClose}>
      <form role={embedded ? "group" : "dialog"} aria-modal={embedded ? undefined : true} aria-label={`选择文件并${names[action]}`}
        className={(embedded ? "flex min-h-0 w-full flex-1 flex-col overflow-hidden" : "w-[620px] max-w-[92vw] rounded-2xl border border-vsc-fg-bright/10") + " bg-vsc-elevated text-[12px] text-vsc-fg shadow-xl"}
        onMouseDown={e => e.stopPropagation()}
        onKeyDown={e => { if (e.key === "Escape" && !embedded) { e.stopPropagation(); onClose(); } }}
        onSubmit={async e => {
          e.preventDefault();
          setBusy(true); setError("");
          try {
            await onApply(chosen);
            if (onDone) onDone(chosen.length); else onClose();
          }
          catch (error) { if (!isCancelledAction(error)) setError(error instanceof Error ? error.message : String(error)); }
          finally { setBusy(false); }
        }}>
        <div className="px-4 pb-1.5 pt-3.5 text-[13px] font-medium text-vsc-fg-bright">选择文件并{names[action]}</div>
        <div className="px-3 pb-1 pt-2">
          <input autoFocus aria-label="筛选变更文件" placeholder="按文件路径筛选…" value={query}
            className="w-full rounded-lg border border-transparent bg-vsc-input px-2.5 py-1.5 text-vsc-fg-bright outline-none transition-colors placeholder:text-vsc-fg-dim focus:border-vsc-accent/70"
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} />
          <label className="mx-1.5 flex items-center gap-2 rounded-lg px-1.5 py-2 transition-colors hover:bg-vsc-fg-bright/[0.04]">
            <input type="checkbox" disabled={busy || !visible.length}
              checked={!!visible.length && visible.every(file => selected.has(file.path))}
              onChange={e => {
                const checked = e.target.checked;
                setSelected(current => {
                  const next = new Set(current);
                  visible.forEach(file => { if (checked) next.add(file.path); else next.delete(file.path); });
                  return next;
                });
              }} />选择筛选结果（{visible.length}）
          </label>
        </div>
        <div className={embedded ? "min-h-0 flex-1 overflow-auto px-3" : "max-h-[340px] overflow-auto px-3"}>
          {visible.map(file => <label key={file.path} className="mx-1.5 flex items-center gap-2 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-vsc-fg-bright/[0.04]">
            <input type="checkbox" disabled={busy} checked={selected.has(file.path)} onChange={() => toggle(file.path)} />
            <span className="min-w-0 flex-1 break-all">{file.path}</span>
            <span className="shrink-0 text-vsc-fg-muted">{areas[file.area]}</span>
          </label>)}
          {!visible.length && <p className="px-2 py-1 text-vsc-fg-muted">没有匹配的文件</p>}
        </div>
        {error && <div role="alert" className="px-3 py-2 text-vsc-danger-fg whitespace-pre-wrap">{error}</div>}
        <div className="flex items-center justify-end gap-2 px-4 pb-3.5 pt-2">
          <span className="mr-auto">已选择 {chosen.length} 个文件</span>
          <button type="button" className="cursor-pointer rounded-lg bg-vsc-input px-3 py-1.5 transition-colors hover:bg-vsc-active-inactive hover:text-vsc-fg-bright" onClick={onClose}>{embedded ? "返回" : "取消"}</button>
          <button type="submit" disabled={busy || !chosen.length}
            className="cursor-pointer rounded-lg bg-vsc-accent px-3 py-1.5 text-vsc-fg-on-accent transition-colors hover:bg-vsc-accent-hover disabled:cursor-default disabled:opacity-40">
            {busy ? "正在执行…" : `${names[action]}所选文件`}
          </button>
        </div>
      </form>
    </div>
  );
}
