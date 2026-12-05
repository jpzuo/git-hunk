import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RepositoryApi } from "../api";
import type { BranchInfo, MergeMode, MergePlan, MergeResult } from "../types";
import { isGitOperationRunning, subscribeGitOperations } from "../utils/gitOperationState";

interface Props {
  workspace: string;
  targetBranch: string;
  sourceRef?: string;
  client: RepositoryApi;
  activeWorkspace: string | null;
  onClose: () => void;
  onUpdated: () => void;
  onResolve: () => void;
  onShowChanges: () => void;
  onOpenOrigin: () => Promise<void>;
}
const field = "w-full bg-[#313131] border border-[#454545] focus:border-[#0078d4] outline-none rounded px-2 py-1.5";
const button = "px-3 py-1.5 rounded border border-[#454545] disabled:opacity-40 disabled:cursor-default cursor-pointer";
const name = (reference: string) => reference.replace(/^refs\/(heads|remotes)\//, "");
const reference = (branch: BranchInfo) => `refs/${branch.is_remote ? "remotes" : "heads"}/${branch.name}`;
const relations = { up_to_date: "已包含，无需合并", fast_forward: "可快进", diverged: "已分叉，将生成合并提交", unrelated: "无共同历史，首版不支持" };
const outcomes = { up_to_date: "无需合并", fast_forwarded: "已快进", merged: "合并成功", conflicted: "合并暂停，需解决冲突", needs_commit: "待完成合并提交", failed: "合并失败", rebased: "变基成功", rebase_paused: "变基暂停" };

export function MergeBranchDialog(props: Props) {
  const { workspace, targetBranch, client, activeWorkspace, onClose, onUpdated } = props;
  const [branches, setBranches] = useState<BranchInfo[] | null>(null);
  const [source, setSource] = useState(props.sourceRef ?? "");
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<MergeMode>("normal");
  const [plan, setPlan] = useState<MergePlan | null>(null);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<MergeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dispatched, setDispatched] = useState(false);
  const flight = useRef(false);
  const atSource = useRef(client.captureNavigation()).current;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const dialog = useRef<HTMLDivElement>(null);
  const operationRunning = useSyncExternalStore(subscribeGitOperations, () => isGitOperationRunning(workspace));

  useEffect(() => {
    let active = true;
    const previous = document.activeElement as HTMLElement | null;
    client.branches().then(value => { if (active) setBranches(value); })
      .catch(error => { if (active) setError(String(error)); });
    return () => { active = false; if (previous?.isConnected) previous.focus(); };
  }, [client]);
  useEffect(() => {
    if (!dispatched && !atSource()) closeRef.current();
  }, [activeWorkspace, atSource, dispatched]);
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("input, textarea, button:not(:disabled)")?.focus();
  }, [plan, result, branches]);

  const run = async (action: () => Promise<void>) => {
    if (flight.current) return;
    flight.current = true; setBusy(true); setError(null);
    try { await action(); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { flight.current = false; setBusy(false); }
  };
  const preview = () => run(async () => {
    if (!atSource()) { onClose(); return; }
    const next = await client.prepareMerge(source, mode);
    if (next.target_ref !== `refs/heads/${targetBranch}`) throw new Error("当前分支已变化，请关闭后重新选择合并目标");
    setPlan(next);
    if (!message) setMessage(`Merge branch '${name(next.source_ref)}' into '${name(next.target_ref)}'`);
  });
  const merge = () => run(async () => {
    if (!atSource()) { onClose(); return; }
    setDispatched(true);
    try {
      const next = await client.mergeBranch(plan!, message);
      setResult(next);
    } finally {
      // A failed command can still leave an in-progress merge or changed HEAD.
      onUpdated();
    }
  });
  const needsCommit = plan && plan.relation !== "up_to_date" && mode !== "ff_only"
    && (mode === "no_ff" || plan.relation === "diverged");
  const blocked = busy || operationRunning;
  const unmergeable = plan && (plan.relation === "up_to_date" || plan.relation === "unrelated"
    || (mode === "ff_only" && plan.relation === "diverged"));
  const selectedOid = branches?.find(branch => branch.is_head)?.target_oid;
  const candidates = branches?.filter(branch => branch.name.toLowerCase().includes(query.toLowerCase())) ?? [];
  const close = () => { if (!busy) onClose(); };

  return <div className="fixed inset-0 z-50 flex items-start justify-center pt-[48px] bg-black/50" onMouseDown={close}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-label="合并分支到当前分支" aria-busy={busy}
      className="w-[620px] max-w-[92vw] max-h-[85vh] overflow-auto bg-[#252526] text-[#cccccc] border border-[#454545] rounded-md shadow-2xl text-[12.5px]"
      onMouseDown={e => e.stopPropagation()} onKeyDown={e => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing || e.keyCode === 229) { if (e.key === "Enter") e.preventDefault(); return; }
        if (e.key === "Escape") { e.preventDefault(); close(); }
        if (e.key === "Tab") {
          const controls = [...e.currentTarget.querySelectorAll<HTMLElement>("input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled)")];
          const first = controls[0], last = controls[controls.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
        }
      }}>
      <div className="flex justify-between items-center px-4 py-2 border-b border-[#454545]">
        <strong>合并分支到当前分支</strong><button type="button" className={button} onClick={close} disabled={busy}>关闭</button>
      </div>
      <div className="px-4 pt-3 break-all">合入当前分支：<strong>{targetBranch}</strong><div className="text-[#9d9d9d] mt-1">{workspace}</div></div>
      {error && <div role="alert" className="px-4 pt-3 text-[#f48771] whitespace-pre-wrap">{error}</div>}
      {result ? <div className="p-4 flex flex-col gap-3">
        <strong role="status">{outcomes[result.outcome]}</strong>
        <div>{name(plan!.source_ref)} → {name(plan!.target_ref)}</div>
        <div>结果提交：{result.after_oid.slice(0, 8)}{result.conflict_count > 0 && ` · ${result.conflict_count} 个冲突文件`}</div>
        {result.error && <div role="alert" className="text-[#f48771] whitespace-pre-wrap">{result.error}</div>}
        {result.stdout && <details><summary>Git 输出</summary><pre className="whitespace-pre-wrap break-all">{result.stdout}</pre></details>}
        <div className="flex justify-end gap-2">
          {!atSource() ? <button className={button} disabled={busy} onClick={() => void run(async () => { await props.onOpenOrigin(); onClose(); })}>打开原工作区</button>
            : result.outcome === "conflicted" ? <button className={button} onClick={() => { props.onResolve(); onClose(); }}>解决冲突</button>
            : result.outcome === "needs_commit" ? <button className={button} onClick={() => { props.onShowChanges(); onClose(); }}>查看继续 / 中止操作</button> : null}
          {result.outcome === "failed" && atSource() && <button className={button} onClick={() => { setResult(null); setPlan(null); setDispatched(false); }}>修改参数</button>}
          <button className={button} onClick={close} disabled={busy}>完成</button>
        </div>
      </div> : <form className="p-4 flex flex-col gap-3" onSubmit={e => {
        e.preventDefault();
        if (!blocked && source && !unmergeable && (!needsCommit || message.trim())) void (plan ? merge() : preview());
      }}>
        {!plan ? <fieldset disabled={busy} className="flex flex-col gap-3 border-0 p-0 m-0 min-w-0">
          <label className="flex flex-col gap-1">搜索来源分支<input className={field} value={query} onChange={e => { setQuery(e.target.value); setSource(""); setMessage(""); }} /></label>
          <label className="flex flex-col gap-1">来源分支<select aria-label="来源分支" className={field} value={source} onChange={e => { setSource(e.target.value); setMessage(""); }}>
            <option value="">{branches ? "请选择来源分支" : "正在读取分支…"}</option>
            {candidates.map(branch => <option key={reference(branch)} value={reference(branch)} disabled={branch.is_head || (!branch.is_remote && branch.name === targetBranch) || branch.target_oid === selectedOid}>
              {branch.is_remote ? "远程" : "本地"} · {branch.name} · {branch.target_oid.slice(0, 8)}{branch.is_head ? " · 当前分支" : branch.target_oid === selectedOid ? " · 已包含，无需合并" : ""}
            </option>)}
          </select></label>
          <div className="text-[#9d9d9d]">远程分支使用已抓取的本地引用，需要更新时请先 Fetch。</div>
          <label className="flex flex-col gap-1">合并方式<select className={field} value={mode} onChange={e => setMode(e.target.value as MergeMode)}>
            <option value="normal">普通合并（能快进则快进）</option><option value="no_ff">生成合并提交</option><option value="ff_only">仅快进</option>
          </select></label>
        </fieldset> : <>
          <strong>将 {name(plan.source_ref)} 合入 {name(plan.target_ref)}</strong>
          <div>来源：{plan.source_ref} · {plan.source_oid.slice(0, 8)}</div>
          <div>目标：{plan.target_ref} · {plan.target_oid.slice(0, 8)}</div>
          <div>{mode === "no_ff" && plan.relation === "fast_forward" ? "可快进，本次将生成合并提交" : relations[plan.relation]} · 来源独有 {plan.incoming_count} 个提交</div>
          {mode === "ff_only" && plan.relation === "diverged" && <div role="alert">当前分支已分叉，请返回选择普通合并或生成合并提交。</div>}
          {needsCommit && <label className="flex flex-col gap-1">合并提交信息<textarea className={field} value={message} disabled={busy} rows={3} onChange={e => setMessage(e.target.value)} /></label>}
        </>}
        {operationRunning && !dispatched && <div role="status">同一仓库有 Git 任务正在执行，请等待完成。</div>}
        {busy && dispatched && <div role="status">正在合并，请稍候…</div>}
        <div className="flex justify-end gap-2">
          {busy && dispatched && client.isCurrent() && <button type="button" className={button} onClick={() => void client.cancelOperation().catch(error => setError(String(error)))}>取消运行</button>}
          {plan && <button type="button" className={button} disabled={busy} onClick={() => { setPlan(null); setDispatched(false); setError(null); }}>上一步</button>}
          <button type="submit" className={`${button} bg-[#0078d4] text-white`} disabled={blocked || !source || !!unmergeable || (!!needsCommit && !message.trim())}>
            {busy ? "正在执行…" : plan ? `合并到 ${name(plan.target_ref)}` : "下一步"}
          </button>
        </div>
      </form>}
    </div>
  </div>;
}
