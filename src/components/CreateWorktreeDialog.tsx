import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { RepositoryApi } from "../api";
import type { WorktreeInput, WorktreeOptions, WorktreePlan, WorktreeResult } from "../types";
import { isGitOperationRunning, subscribeGitOperations } from "../utils/gitOperationState";

interface Props {
  workspace: string;
  client: RepositoryApi;
  activeWorkspace: string | null;
  onClose: () => void;
  onCreated: (result: WorktreeResult) => void;
  onOpen: (path: string) => Promise<void>;
}

const field = "w-full bg-vsc-input border border-vsc-fg-bright/10 focus:border-vsc-accent outline-none rounded-lg px-2.5 py-1.5";
const button = "px-3 py-1.5 rounded-lg text-vsc-fg hover:bg-vsc-fg-bright/10 disabled:opacity-40 disabled:cursor-default cursor-pointer";
const primary = "px-3 py-1.5 rounded-lg font-medium cursor-pointer bg-vsc-accent text-vsc-fg-on-accent hover:bg-vsc-accent-hover disabled:opacity-40 disabled:cursor-default";
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function suggestedPath(mainPath: string, branch: string) {
  const main = mainPath.replace(/\\/g, "/").replace(/\/$/, "");
  const slash = main.lastIndexOf("/");
  const directory = branch.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/[. ]+$/, "") || "worktree";
  return `${main.slice(0, slash + 1)}${main.slice(slash + 1)}-${directory}`;
}

export function CreateWorktreeDialog({ workspace, client, activeWorkspace, onClose, onCreated, onOpen }: Props) {
  const [options, setOptions] = useState<WorktreeOptions | null>(null);
  const [input, setInput] = useState<WorktreeInput>({ mode: "new_branch", branch: "", start_ref: "HEAD", path: "" });
  const [group, setGroup] = useState("");
  const [openAfter, setOpenAfter] = useState(true);
  const [pathEdited, setPathEdited] = useState(false);
  const [query, setQuery] = useState("");
  const [plan, setPlan] = useState<WorktreePlan | null>(null);
  const [result, setResult] = useState<WorktreeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dispatched, setDispatched] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const inFlight = useRef(false);
  const atSource = useRef(client.captureNavigation()).current;
  const dialog = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const operationRunning = useSyncExternalStore(subscribeGitOperations, () => isGitOperationRunning(workspace));

  useEffect(() => {
    let active = true;
    const previous = document.activeElement as HTMLElement | null;
    client.worktreeOptions().then(value => {
      if (active) { setOptions(value); setGroup(value.default_group); }
    }).catch(error => { if (active && client.isCurrent()) setError(message(error)); });
    return () => { active = false; if (previous?.isConnected) previous.focus(); };
  }, [client]);

  useEffect(() => {
    if (!dispatched && !atSource()) onCloseRef.current();
  }, [activeWorkspace, atSource, dispatched]);

  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("input, select, button")?.focus();
  }, [options, minimized, result]);

  const change = (next: Partial<WorktreeInput>) => {
    setInput(current => {
      const updated = { ...current, ...next };
      if (!pathEdited && options) updated.path = suggestedPath(options.main_path, updated.branch);
      return updated;
    });
    setError(null);
  };
  const run = async (action: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(null);
    try { await action(); }
    catch (error) { setError(message(error)); }
    finally { inFlight.current = false; setBusy(false); }
  };
  const openCreated = async (path: string) => {
    try { await onOpen(path); onClose(); }
    catch (error) { setError(`工作树已创建，打开失败：${message(error)}`); }
  };
  const createFromPlan = async (prepared: WorktreePlan) => {
    if (!atSource()) { onClose(); return; }
    setDispatched(true);
    let outcome: WorktreeResult;
    try { outcome = await client.createWorktree(prepared, group); }
    catch (error) {
      setResult({ state: "uncertain", path: prepared.input.path, branch: prepared.input.branch, error: message(error), catalog_error: null });
      setMinimized(false);
      return;
    }
    setMinimized(false);
    if (outcome.state === "failed") {
      setDispatched(false);
      setError(outcome.error ?? "创建失败，请检查目标目录和分支");
      return;
    }
    setResult(outcome);
    if (outcome.state === "created") {
      onCreated(outcome);
      if (!outcome.catalog_error && !outcome.error && openAfter && atSource()) await openCreated(outcome.path);
    }
  };
  const submit = () => {
    if (busy || operationRunning || !branchReady || !input.path) return;
    void run(async () => {
      if (!atSource()) { onClose(); return; }
      // 一次提交完成「校验 → 创建」，不再让用户逐步“下一步”确认只读计划。
      const prepared = await client.prepareWorktree(input);
      setPlan(prepared);
      await createFromPlan(prepared);
    });
  };
  const close = () => { if (busy && dispatched) setMinimized(true); else if (!busy) onClose(); };

  if (minimized) return <button className="fixed bottom-10 right-4 z-50 bg-vsc-elevated text-vsc-fg border border-vsc-fg-bright/10 p-3 rounded-xl text-xs shadow-vsc-menu"
    onClick={() => setMinimized(false)}>正在创建工作树：{input.branch} · 查看进度</button>;

  const candidates = options?.branches.filter(branch => branch.name.toLowerCase().includes(query.toLowerCase())) ?? [];
  const selected = options?.branches.find(branch => branch.name === input.branch);
  const branchReady = !!input.branch.trim() && (input.mode === "new_branch" || (!!selected && !selected.occupied_path));

  return <div className="fixed inset-0 z-50 flex items-start justify-center pt-[48px] bg-vsc-backdrop" onMouseDown={close}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-label="创建工作树" aria-busy={busy}
      className="w-[620px] max-w-[92vw] max-h-[85vh] overflow-auto bg-vsc-elevated text-vsc-fg border border-vsc-fg-bright/10 rounded-2xl shadow-vsc-dialog text-[12.5px]"
      onMouseDown={e => e.stopPropagation()} onKeyDown={e => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing || e.keyCode === 229) { if (e.key === "Enter") e.preventDefault(); return; }
        if (e.key === "Escape") { e.preventDefault(); close(); }
        if (e.key === "Tab") {
          const controls = [...e.currentTarget.querySelectorAll<HTMLElement>("input:not(:disabled), select:not(:disabled), button:not(:disabled)")];
          const first = controls[0], last = controls[controls.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
        }
      }}>
      <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-1">
        <strong>创建工作树</strong>
        <button type="button" className={button} disabled={busy && !dispatched} onClick={close}>{busy ? "后台运行" : "关闭"}</button>
      </div>
      <div className="px-5 pt-2 text-vsc-fg-muted break-all">来源仓库：{workspace}</div>
      {error && <div role="alert" className="px-5 pt-3 text-vsc-danger-fg whitespace-pre-wrap">{error}</div>}
      {result ? <div className="p-5 flex flex-col gap-3">
        <strong>{result.state === "created" ? "工作树已创建" : "创建结果需要核查"}</strong>
        <div className="break-all">{result.branch} · {result.path}</div>
        {result.error && <div className="whitespace-pre-wrap text-vsc-git-modified">{result.error}</div>}
        {result.state === "uncertain" && <p className="m-0">请检查该目录、分支和 Git 工作树登记信息；已完成的部分会保留。</p>}
        {result.catalog_error && <div role="alert" className="text-vsc-danger-fg">加入仓库管理失败：{result.catalog_error}</div>}
        <div className="flex justify-end gap-2">
          {result.state === "created" && result.catalog_error && <button className={button} disabled={busy} onClick={() => void run(async () => {
            await client.registerWorktree(plan!, group);
            const updated = { ...result, catalog_error: null };
            setResult(updated); onCreated(updated);
          })}>重新加入仓库管理</button>}
          {result.state === "created" && !result.catalog_error && <button className={primary} disabled={busy}
            onClick={() => void run(() => openCreated(result.path))}>打开工作区</button>}
          <button className={button} onClick={close} disabled={busy}>完成</button>
        </div>
      </div> : !options ? <div role="status" className="p-5">{error ? "无法加载创建选项" : "正在读取分支和工作树…"}</div> : <form className="px-5 pb-5 pt-2 flex flex-col gap-3" onSubmit={e => {
        e.preventDefault();
        submit();
      }}>
        <fieldset className="flex flex-col gap-3 border-0 p-0 m-0 min-w-0" disabled={busy}>
          <label className="flex flex-col gap-1">创建方式
            <select className={field} value={input.mode} onChange={e => change({ mode: e.target.value as WorktreeInput["mode"], branch: "" })}>
              <option value="new_branch">新建分支</option><option value="existing_branch">已有本地分支</option>
            </select>
          </label>
          {input.mode === "new_branch" ? <>
            <label className="flex flex-col gap-1">新分支名称<input autoFocus className={field} value={input.branch} placeholder="例如 feature/login" onChange={e => change({ branch: e.target.value })} /></label>
            <label className="flex flex-col gap-1">起点分支
              <select className={field} value={input.start_ref} onChange={e => change({ start_ref: e.target.value })}>
                <option value="HEAD">当前 HEAD · {options.head_oid.slice(0, 8)}</option>
                {options.branches.map(branch => <option key={branch.reference} value={branch.reference}>{branch.name} · {branch.oid.slice(0, 8)}</option>)}
              </select>
            </label>
          </> : <>
            <label className="flex flex-col gap-1">搜索分支<input className={field} value={query} onChange={e => setQuery(e.target.value)} /></label>
            <label className="flex flex-col gap-1">已有分支
              <select className={field} value={input.branch} onChange={e => change({ branch: e.target.value })}>
                <option value="">请选择分支</option>
                {candidates.map(branch => <option key={branch.reference} value={branch.name} disabled={!!branch.occupied_path}>
                  {branch.name} · {branch.oid.slice(0, 8)}{branch.occupied_path ? ` · 已占用：${branch.occupied_path}` : ""}
                </option>)}
              </select>
            </label>
          </>}
          <label className="flex flex-col gap-1">目标目录（尚不存在的绝对路径）
            <input className={field} value={input.path} onChange={e => { setPathEdited(true); change({ path: e.target.value }); }} />
          </label>
          <button type="button" className={`${button} self-start`} onClick={() => void run(async () => {
            const parent = await openDialog({ directory: true, multiple: false, title: "选择工作树的父目录" });
            if (typeof parent === "string") {
              setPathEdited(true);
              const name = suggestedPath(options.main_path, input.branch).split("/").pop();
              change({ path: `${parent.replace(/[/\\]$/, "")}/${name}` });
            }
          })}>选择父目录…</button>
          <label className="flex flex-col gap-1">项目分组<select className={field} value={group} onChange={e => setGroup(e.target.value)}>
            {options.groups.map(name => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={openAfter} onChange={e => setOpenAfter(e.target.checked)} />创建后打开</label>
          <p className="m-0 text-vsc-fg-muted">未提交更改保留在原工作区，新工作树从所选提交检出。</p>
          {branchReady && input.path && <div className="rounded-xl bg-vsc-editor px-3 py-2 text-[11.5px] text-vsc-fg-muted break-all">
            {input.mode === "new_branch" ? "新建分支" : "已有分支"} <strong className="text-vsc-fg">{input.branch}</strong> → {input.path} · 分组 {group} · {openAfter ? "创建后打开" : "保留当前工作区"}
          </div>}
        </fieldset>
        {operationRunning && !dispatched && <div role="status">同一仓库的 Git 任务正在执行，请等待完成。</div>}
        {busy && dispatched && <div role="status">正在创建 {input.branch}，请稍候…</div>}
        <div className="flex justify-end gap-2 pt-2">
          {busy && dispatched && client.isCurrent() && <button type="button" className={button}
            onClick={() => void client.cancelOperation().catch(error => setError(message(error)))}>取消创建</button>}
          <button type="submit" className={primary}
            disabled={busy || operationRunning || !branchReady || !input.path}>
            {busy ? "正在执行…" : "创建工作树"}
          </button>
        </div>
      </form>}
    </div>
  </div>;
}
