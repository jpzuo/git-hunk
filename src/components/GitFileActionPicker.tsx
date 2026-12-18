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
    <div className={embedded ? "contents" : "fixed inset-0 z-50 flex items-start justify-center pt-[48px] bg-black/50"} onMouseDown={embedded ? undefined : onClose}>
      <form role={embedded ? "group" : "dialog"} aria-modal={embedded ? undefined : true} aria-label={`选择文件并${names[action]}`}
        className={(embedded ? "flex min-h-0 w-full flex-1 flex-col overflow-hidden" : "w-[620px] max-w-[92vw] rounded-md border") + " border-[#454545] bg-[#252526] text-[12px] text-[#cccccc] shadow-xl"}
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
        <div className="p-3 border-b border-[#3c3c3c]">选择文件并{names[action]}</div>
        <div className="p-2">
          <input autoFocus aria-label="筛选变更文件" placeholder="按文件路径筛选…" value={query}
            className="w-full rounded-sm border border-[#454545] bg-[#313131] px-2 py-1.5 outline-none focus:border-[#0078d4]"
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} />
          <label className="flex items-center gap-2 py-2">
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
          {visible.map(file => <label key={file.path} className="flex items-center gap-2 py-1.5">
            <input type="checkbox" disabled={busy} checked={selected.has(file.path)} onChange={() => toggle(file.path)} />
            <span className="min-w-0 flex-1 break-all">{file.path}</span>
            <span className="shrink-0 text-[#9d9d9d]">{areas[file.area]}</span>
          </label>)}
          {!visible.length && <p className="text-[#9d9d9d]">没有匹配的文件</p>}
        </div>
        {error && <div role="alert" className="px-3 py-2 text-[#f48771] whitespace-pre-wrap">{error}</div>}
        <div className="flex items-center justify-end gap-2 p-3 border-t border-[#3c3c3c]">
          <span className="mr-auto">已选择 {chosen.length} 个文件</span>
          <button type="button" className="px-3 py-1 bg-[#313131] rounded-sm" onClick={onClose}>{embedded ? "返回" : "取消"}</button>
          <button type="submit" disabled={busy || !chosen.length}
            className="px-3 py-1 bg-[#0078d4] text-white rounded-sm disabled:opacity-40">
            {busy ? "正在执行…" : `${names[action]}所选文件`}
          </button>
        </div>
      </form>
    </div>
  );
}
