/** 分支管理与按操作意图打开的分步选择器。 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { GitBranch, GitMerge, Cloud, Plus, Pencil, Trash2, RefreshCw, X } from "lucide-react";
import type { BranchActionMode, BranchInfo } from "../types";
import { IconButton } from "./IconButton";

interface Props {
  open: boolean;
  mode?: BranchActionMode;
  /** 内嵌在命令面板等容器里：不再自带遮罩，Esc 交回容器处理。 */
  embedded?: boolean;
  branches: BranchInfo[];
  currentBranch: string | null;
  loading?: boolean;
  onClose: () => void;
  onRefresh?: () => Promise<void>;
  onCheckout: (name: string) => Promise<void>;
  onCreateBranch?: (name: string, checkoutImmediately: boolean) => Promise<void>;
  onCreateAndCheckout: (name: string) => Promise<void>;
  onRenameBranch?: (oldName: string, newName: string) => Promise<void>;
  onDeleteBranch?: (name: string, force: boolean, deleteRemote?: boolean) => Promise<void>;
  onMergeBranch?: (sourceRef: string) => void;
  mergeDisabledReason?: string;
  /** 内嵌时由容器展示结果；提供后成功不再直接关闭。 */
  onDone?: (message: string) => void;
}

type ScopeTab = "all" | "local" | "remote";
const titles: Record<BranchActionMode, string> = {
  manage: "分支管理", checkout: "切换分支", create: "创建分支", rename: "重命名分支", delete: "删除分支",
};
const inputClass = "w-full bg-vsc-input text-vsc-fg border border-vsc-fg-bright/10 focus:border-vsc-accent outline-none rounded-lg px-2.5 py-1.5 text-[12.5px]";
const buttonBase = "px-3 py-1 text-[12px] rounded-lg cursor-pointer disabled:opacity-45 disabled:cursor-default";
const buttonClass = `${buttonBase} text-vsc-fg hover:bg-vsc-fg-bright/10`;
const primaryClass = `${buttonBase} bg-vsc-accent text-vsc-fg-on-accent hover:bg-vsc-accent-hover font-medium`;

export function BranchQuickPick({
  open, mode = "manage", embedded = false, branches, currentBranch, loading = false,
  onClose, onRefresh, onCheckout, onCreateBranch, onCreateAndCheckout, onRenameBranch, onDeleteBranch,
  onMergeBranch, mergeDisabledReason, onDone,
}: Props) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<ScopeTab>("all");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [checkoutImmediately, setCheckoutImmediately] = useState(true);
  const [renamingBranch, setRenamingBranch] = useState<BranchInfo | null>(null);
  const [renameInput, setRenameInput] = useState("");
  const [deletingBranch, setDeletingBranch] = useState<BranchInfo | null>(null);
  const [forceDelete, setForceDelete] = useState(false);
  const [deleteRemote, setDeleteRemote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const formOpen = creating || !!renamingBranch || !!deletingBranch;
  const blocked = busy || loading;
  const isCurrent = (branch: BranchInfo) => branch.is_head || branch.name === currentBranch;

  useEffect(() => {
    setBusy(false);
    setQuery("");
    setScope("all");
    setSelectedIndex(0);
    setCreating(mode === "create");
    setNewName("");
    setCheckoutImmediately(true);
    setRenamingBranch(null);
    setDeletingBranch(null);
    setForceDelete(false);
    setDeleteRemote(false);
    setError(null);
  }, [open, mode]);

  useEffect(() => {
    if (!open) return;
    if (creating || renamingBranch) nameRef.current?.focus();
    else if (deletingBranch) confirmRef.current?.focus();
    else inputRef.current?.focus();
  }, [open, creating, renamingBranch, deletingBranch]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return branches.filter(branch => {
      if ((mode === "rename" || mode === "delete") && branch.is_remote) return false;
      if (mode === "delete" && (branch.is_head || branch.name === currentBranch)) return false;
      if ((scope === "local" && branch.is_remote) || (scope === "remote" && !branch.is_remote)) return false;
      return !q || branch.name.toLowerCase().includes(q) || branch.target_summary.toLowerCase().includes(q);
    });
  }, [branches, query, scope, mode, currentBranch]);
  const activeIndex = Math.min(selectedIndex, Math.max(filtered.length - 1, 0));
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, query]);

  const targetRemoteForDelete = useMemo(() => {
    if (!deletingBranch) return null;
    const upstream = deletingBranch.upstream;
    if (upstream && branches.some(branch => branch.is_remote && branch.name === upstream)) return upstream;
    const candidate = `origin/${deletingBranch.name}`;
    return branches.some(branch => branch.is_remote && branch.name === candidate) ? candidate : null;
  }, [deletingBranch, branches]);

  const execute = async (action: () => Promise<void>, after: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      after();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const beginRename = (branch: BranchInfo) => {
    if (blocked) return;
    setRenamingBranch(branch);
    setRenameInput(branch.name);
    setError(null);
  };
  const beginDelete = (branch: BranchInfo) => {
    if (blocked || isCurrent(branch)) return;
    setDeletingBranch(branch);
    setForceDelete(false);
    setDeleteRemote(false);
    setError(null);
  };
  const done = (message: string) => { if (onDone) onDone(message); else onClose(); };
  const selectBranch = (branch: BranchInfo) => {
    if (blocked) return;
    if (mode === "rename") beginRename(branch);
    else if (mode === "delete") beginDelete(branch);
    else void execute(() => onCheckout(branch.name), () => done(`已切换到分支 ${branch.name}`));
  };
  const back = () => {
    if (busy) return;
    if (creating && mode === "create") { onClose(); return; }
    setCreating(false);
    setRenamingBranch(null);
    setDeletingBranch(null);
    setError(null);
  };
  const nameIncomplete = creating ? !newName.trim()
    : renamingBranch ? !renameInput.trim() || renameInput.trim() === renamingBranch.name : false;
  const finishEdit = (message: string) => {
    if (onDone) { onDone(message); return; }
    if (mode !== "manage") onClose();
    else {
      setCreating(false);
      setNewName("");
      setRenamingBranch(null);
      setDeletingBranch(null);
    }
  };
  const submit = () => {
    if (blocked) return;
    if (nameIncomplete) return;
    if (creating) {
      const name = newName.trim();
      void execute(
        () => onCreateBranch ? onCreateBranch(name, checkoutImmediately) : onCreateAndCheckout(name),
        () => finishEdit(checkoutImmediately ? `已创建并切换到分支 ${name}` : `已创建分支 ${name}`),
      );
    } else if (renamingBranch && onRenameBranch) {
      const next = renameInput.trim();
      void execute(() => onRenameBranch(renamingBranch.name, next), () => finishEdit(`分支已重命名为 ${next}`));
    } else if (deletingBranch && onDeleteBranch) {
      void execute(() => onDeleteBranch(deletingBranch.name, forceDelete, deleteRemote && !!targetRemoteForDelete), () => finishEdit(`已删除分支 ${deletingBranch.name}`));
    }
  };

  if (!open) return null;

  return (
    <div className={embedded ? "contents" : "fixed inset-0 z-50 flex items-start justify-center pt-[48px] bg-vsc-backdrop"}
      onMouseDown={() => { if (!busy && !embedded) onClose(); }}>
      <div role={embedded ? "group" : "dialog"} aria-modal={embedded ? undefined : true} aria-label={titles[mode]} aria-busy={busy}
        className={embedded
          ? "flex min-h-0 w-full flex-1 flex-col overflow-hidden text-vsc-fg"
          : "w-[620px] max-w-[92vw] bg-vsc-elevated border border-vsc-fg-bright/10 rounded-2xl shadow-vsc-dialog overflow-hidden flex flex-col text-vsc-fg"}
        onMouseDown={e => e.stopPropagation()}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) {
            if (e.key === "Enter") e.preventDefault();
            e.stopPropagation();
            return;
          }
          if (e.key === "Escape") {
            // 内嵌在面板里时：子表单 Esc 回分支列表；列表层 Esc 交回宿主返回搜索。
            if (embedded && !formOpen) return;
            e.preventDefault(); e.stopPropagation();
            if (!busy) { if (formOpen) back(); else onClose(); }
          }
        }}>
        <div className="flex items-center justify-between px-4 pt-3.5 pb-1.5 text-[13px]">
          <span className="flex items-center gap-2"><GitBranch size={14} />{titles[mode]}</span>
          <div className="flex gap-1">
            {!formOpen && onRefresh && <IconButton tooltip="刷新分支列表" disabled={blocked}
              icon={<RefreshCw size={12.5} className={loading ? "animate-spin" : ""} />}
              onClick={() => void execute(onRefresh, () => {})} />}
            <IconButton tooltip="关闭 (Esc)" disabled={busy} icon={<X size={13} />} onClick={onClose} />
          </div>
        </div>
        {error && <div role="alert" className="px-4 py-2 text-[12px] text-vsc-danger-fg whitespace-pre-wrap">{error}</div>}
        {formOpen ? (
          <form className="px-4 pb-4 pt-2 flex flex-col gap-3 text-[12px]" onSubmit={e => { e.preventDefault(); submit(); }}>
            {creating ? <>
              <label className="flex flex-col gap-2">新分支名称
                <input ref={nameRef} className={inputClass} value={newName} placeholder="例如 feature/login"
                  disabled={busy} onChange={e => { setNewName(e.target.value); setError(null); }} />
              </label>
              <p className="m-0 text-vsc-fg-muted">基于当前 {currentBranch ? `分支 ${currentBranch}` : "HEAD"} 创建</p>
              {onCreateBranch && <label className="flex items-center gap-2">
                <input type="checkbox" checked={checkoutImmediately} disabled={busy}
                  onChange={e => setCheckoutImmediately(e.target.checked)} />创建后切换到新分支
              </label>}
            </> : renamingBranch ? <>
              <p className="m-0">重命名本地分支 <strong>{renamingBranch.name}</strong></p>
              <label className="flex flex-col gap-2">新的分支名称
                <input ref={nameRef} className={inputClass} value={renameInput} disabled={busy}
                  placeholder="输入新的分支名称" onChange={e => { setRenameInput(e.target.value); setError(null); }} />
              </label>
            </> : deletingBranch && <>
              <p className="m-0">确定要删除本地分支 <strong>{deletingBranch.name}</strong> 吗？</p>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={forceDelete} disabled={busy} onChange={e => setForceDelete(e.target.checked)} />
                强制删除（允许删除尚未合并的分支）
              </label>
              <label className={`flex items-center gap-2 ${!targetRemoteForDelete ? "opacity-45" : ""}`}>
                <input type="checkbox" disabled={busy || !targetRemoteForDelete} checked={deleteRemote && !!targetRemoteForDelete}
                  onChange={e => setDeleteRemote(e.target.checked)} />
                {targetRemoteForDelete ? `同时删除远程分支 (${targetRemoteForDelete})` : "同时删除远程分支（未检测到对应远端分支）"}
              </label>
            </>}
            <div className="flex justify-end gap-2">
              <button type="button" className={buttonClass} disabled={busy} onClick={back}>
                {creating && mode === "create" ? "取消" : "返回分支列表"}
              </button>
              <button ref={confirmRef} type="submit" disabled={blocked || nameIncomplete}
                className={deletingBranch ? `${buttonBase} bg-vsc-git-deleted text-vsc-fg-on-danger` : primaryClass}>
                {busy ? "正在执行…" : creating ? (checkoutImmediately ? "创建并切换" : "创建分支")
                  : renamingBranch ? "确认重命名" : "确认删除"}
              </button>
            </div>
          </form>
        ) : <>
          <div className="px-3 pb-2 pt-1">
            <input ref={inputRef} className={inputClass} role="combobox" aria-label="搜索分支"
              aria-expanded="true" aria-controls={listId}
              aria-activedescendant={filtered.length ? `${listId}-${activeIndex}` : undefined}
              placeholder={mode === "rename" ? "搜索要重命名的本地分支…" : mode === "delete" ? "搜索要删除的本地分支…" : "搜索已有分支名或提交摘要…"}
              value={query} onChange={e => { setQuery(e.target.value); setSelectedIndex(0); setError(null); }}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const step = e.key === "ArrowDown" ? 1 : -1;
                  setSelectedIndex(filtered.length ? (activeIndex + step + filtered.length) % filtered.length : 0);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (filtered[activeIndex]) selectBranch(filtered[activeIndex]);
                }
              }} />
          </div>
          <div className="flex items-center justify-between px-4 py-1.5 text-[11px] text-vsc-fg-muted">
            {mode === "rename" || mode === "delete" ? <span>{mode === "rename" ? "选择要重命名的本地分支" : "选择要删除的本地分支（不含当前分支）"}</span>
              : <div className="flex gap-1">{(["all", "local", "remote"] as const).map(tab => (
                <button key={tab} type="button" className={`${buttonBase} ${scope === tab ? "bg-vsc-selection text-vsc-fg-bright" : "text-vsc-fg-muted hover:bg-vsc-hover hover:text-vsc-fg"}`}
                  onClick={() => { setScope(tab); setSelectedIndex(0); }}>
                  {{ all: "全部", local: "本地", remote: "远程" }[tab]}
                </button>
              ))}</div>}
            <span>↑↓ 选择 · Enter {mode === "rename" || mode === "delete" ? "下一步" : "切换"}</span>
          </div>
          <div id={listId} role="listbox" aria-label="分支列表" ref={listRef} className={embedded ? "min-h-0 flex-1 overflow-y-auto py-1" : "max-h-[400px] overflow-y-auto py-1"}>
            {filtered.map((branch, index) => (
              <div key={`${branch.is_remote}:${branch.name}`} id={`${listId}-${index}`} role="option"
                aria-selected={index === activeIndex} aria-disabled={blocked} data-index={index}
                className={`group flex items-center gap-2 mx-1.5 rounded-lg px-2.5 py-1.5 text-[12px] cursor-pointer ${index === activeIndex ? "bg-vsc-selection text-vsc-fg-bright" : "hover:bg-vsc-hover"}`}
                onClick={() => selectBranch(branch)}>
                {branch.is_remote ? <Cloud size={13} /> : <GitBranch size={13} />}
                <span className="font-medium truncate">{branch.name}</span>
                {isCurrent(branch) && <span className="rounded-full bg-vsc-fg-bright/10 px-1.5 text-[10px] text-vsc-fg">当前</span>}
                {branch.ahead > 0 && <span className="text-vsc-git-added">↑{branch.ahead}</span>}
                {branch.behind > 0 && <span className="text-vsc-git-modified">↓{branch.behind}</span>}
                <span className="ml-auto text-[11px] text-vsc-fg-dim truncate max-w-[180px]">{branch.target_summary}</span>
                {mode === "manage" && !isCurrent(branch) && onMergeBranch && <span onClick={e => e.stopPropagation()}>
                  <IconButton size="xs" tooltip={mergeDisabledReason ?? `将 ${branch.name} 合并到当前分支`} disabled={blocked || !!mergeDisabledReason}
                    icon={<GitMerge size={12} />} onClick={() => onMergeBranch(`${branch.is_remote ? "refs/remotes/" : "refs/heads/"}${branch.name}`)} />
                </span>}
                {mode === "manage" && !branch.is_remote && <span className="inline-flex opacity-0 group-hover:opacity-100 focus-within:opacity-100" onClick={e => e.stopPropagation()}>
                  {onRenameBranch && <IconButton size="xs" tooltip={`重命名分支 ${branch.name}`} disabled={blocked}
                    icon={<Pencil size={11} />} onClick={() => beginRename(branch)} />}
                  {!isCurrent(branch) && onDeleteBranch && <IconButton size="xs" variant="danger" tooltip={`删除分支 ${branch.name}`} disabled={blocked}
                    icon={<Trash2 size={11} />} onClick={() => beginDelete(branch)} />}
                </span>}
              </div>
            ))}
            {!filtered.length && <div role="status" className="py-8 text-center text-vsc-fg-dim text-[12px]">
              {loading ? "正在读取分支…" : mode === "delete" ? "没有匹配的可删除本地分支" : "未找到匹配的分支"}
            </div>}
          </div>
          {mode === "manage" && <button type="button" className={`${buttonClass} flex items-center gap-2 m-2`} disabled={blocked}
            onClick={() => { setNewName(query.trim()); setCreating(true); setError(null); }}>
            <Plus size={12} />创建新分支…
          </button>}
        </>}
      </div>
    </div>
  );
}
