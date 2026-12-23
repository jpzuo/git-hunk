import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RepositoryApi } from "../api";
import type { BranchInfo, MergePlan, MergeResult } from "../types";
import { isGitOperationRunning, subscribeGitOperations } from "../utils/gitOperationState";
import { recordGitOutput } from "../utils/gitOutput";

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
const field = "w-full bg-vsc-input border border-vsc-fg-bright/10 focus:border-vsc-accent outline-none rounded-lg px-2.5 py-1.5";
const button = "px-3 py-1.5 rounded-lg text-vsc-fg hover:bg-vsc-fg-bright/10 disabled:opacity-40 disabled:cursor-default cursor-pointer";
const name = (reference: string) => reference.replace(/^refs\/(heads|remotes)\//, "");
const reference = (branch: BranchInfo) => `refs/${branch.is_remote ? "remotes" : "heads"}/${branch.name}`;
const outcomes = { up_to_date: "无需合并", fast_forwarded: "已快进", merged: "合并成功", conflicted: "合并暂停，需解决冲突", needs_commit: "待完成合并提交", failed: "合并失败", rebased: "变基成功", rebase_paused: "变基暂停" };

export function MergeBranchDialog(props: Props) {
  const { workspace, targetBranch, client, activeWorkspace, onClose, onUpdated } = props;
  const [branches, setBranches] = useState<BranchInfo[] | null>(null);
  const [source, setSource] = useState(props.sourceRef ?? "");
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const [plan, setPlan] = useState<MergePlan | null>(null);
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
    (dialog.current?.querySelector<HTMLElement>("input") ?? dialog.current?.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
  }, [plan, result, branches]);

  const run = async (action: () => Promise<void>) => {
    if (flight.current || isGitOperationRunning(workspace)) return;
    flight.current = true; setBusy(true); setError(null);
    try { await action(); }
    catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      setError(text);
      recordGitOutput({ workspace, label: "合并分支", stdout: "", stderr: text, ok: false });
    }
    finally { flight.current = false; setBusy(false); }
  };
  const merge = (sourceRef: string) => run(async () => {
    if (!atSource()) { onClose(); return; }
    setSource(sourceRef);
    const next = await client.prepareMerge(sourceRef, "normal");
    if (next.target_ref !== `refs/heads/${targetBranch}`) throw new Error("当前分支已变化，请关闭后重新选择合并目标");
    if (next.relation === "unrelated") throw new Error("两个分支没有共同历史，无法合并");
    setPlan(next);
    setDispatched(true);
    try {
      const outcome = await client.mergeBranch(next, "");
      recordGitOutput({ workspace, label: "合并分支", stdout: outcome.stdout, stderr: outcome.error ?? "", ok: ["merged", "fast_forwarded", "up_to_date"].includes(outcome.outcome) });
      setResult(outcome);
      if (outcome.outcome === "conflicted" && atSource()) { props.onResolve(); onClose(); }
    } finally {
      // A failed command can still leave an in-progress merge or changed HEAD.
      onUpdated();
    }
  });
  const blocked = busy || operationRunning;
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!props.sourceRef || autoStarted.current || operationRunning) return;
    autoStarted.current = true;
    void merge(props.sourceRef);
  }, [props.sourceRef, operationRunning]);
  const candidates = branches?.filter(branch => !branch.is_head && (branch.is_remote || branch.name !== targetBranch) && branch.name.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const activeIndex = Math.min(selectedIndex, Math.max(0, candidates.length - 1));
  useEffect(() => { list.current?.querySelector(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" }); }, [activeIndex, query]);
  const close = () => { if (!flight.current) onClose(); };

  return <div className="fixed inset-0 z-50 flex items-start justify-center pt-[48px] bg-vsc-backdrop" onMouseDown={close}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-label="合并分支到当前分支" aria-busy={busy}
      className="w-[620px] max-w-[92vw] max-h-[85vh] overflow-auto bg-vsc-elevated text-vsc-fg border border-vsc-fg-bright/10 rounded-2xl shadow-vsc-dialog text-[12.5px]"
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
      <div className="flex justify-between items-center gap-3 px-5 pt-4 pb-1">
        <strong>合并分支到当前分支</strong><button type="button" className={button} onClick={close} disabled={busy}>关闭</button>
      </div>
      <div className="px-5 pt-2 break-all">选择来源分支，直接合并到 <strong>{targetBranch}</strong><div className="text-vsc-fg-muted mt-1">{workspace}</div></div>
      {error && <div role="alert" className="px-5 pt-3 text-vsc-danger-fg whitespace-pre-wrap">{error}</div>}
      {result ? <div className="p-5 flex flex-col gap-3">
        <strong role="status">{outcomes[result.outcome]}</strong>
        <div>{name(plan!.source_ref)} → {name(plan!.target_ref)}</div>
        <div>结果提交：{result.after_oid.slice(0, 8)}{result.conflict_count > 0 && ` · ${result.conflict_count} 个冲突文件`}</div>
        {result.error && <div role="alert" className="text-vsc-danger-fg whitespace-pre-wrap">{result.error}</div>}
        {result.stdout && <details><summary>Git 输出</summary><pre className="whitespace-pre-wrap break-all">{result.stdout}</pre></details>}
        <div className="flex justify-end gap-2">
          {!atSource() ? <button className={button} disabled={busy} onClick={() => void run(async () => { await props.onOpenOrigin(); onClose(); })}>打开原工作区</button>
            : result.outcome === "conflicted" ? <button className={button} onClick={() => { props.onResolve(); onClose(); }}>解决冲突</button>
            : result.outcome === "needs_commit" ? <button className={button} onClick={() => { props.onShowChanges(); onClose(); }}>查看继续 / 中止操作</button> : null}
          {result.outcome === "failed" && atSource() && <button className={button} onClick={() => { setResult(null); setPlan(null); setDispatched(false); }}>重新选择分支</button>}
          <button className={button} onClick={close} disabled={busy}>完成</button>
        </div>
      </div> : <div className="px-5 pb-5 pt-2 flex flex-col gap-2">
        <input aria-label="搜索来源分支" placeholder="搜索来源分支…" disabled={busy} className={field} value={query} onChange={e => { setQuery(e.target.value); setSelectedIndex(0); }} onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setSelectedIndex((activeIndex + (e.key === "ArrowDown" ? 1 : -1) + candidates.length) % Math.max(1, candidates.length)); }
          if (e.key === "Enter" && candidates[activeIndex] && !blocked) { e.preventDefault(); void merge(reference(candidates[activeIndex])); }
        }} />
        <div ref={list} role="listbox" aria-label="来源分支" className="max-h-[320px] overflow-y-auto">
          {!branches && !error && <div role="status" className="p-3 text-vsc-fg-muted">正在读取分支…</div>}
          {branches && !candidates.length && <div className="p-3 text-vsc-fg-muted">没有匹配的来源分支</div>}
          {candidates.map((branch, index) => <button key={reference(branch)} type="button" role="option" data-index={index} aria-selected={index === activeIndex} disabled={blocked}
            title={`将 ${branch.name} 合并到 ${targetBranch}`}
            className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left disabled:opacity-40 ${index === activeIndex ? "bg-vsc-selection text-vsc-fg-bright" : "hover:bg-vsc-hover"}`}
            onMouseEnter={() => setSelectedIndex(index)} onClick={() => void merge(reference(branch))}>
            <span className="min-w-0 flex-1 truncate">{branch.name}</span><span className="text-[11px] text-vsc-fg-muted">{branch.is_remote ? "远程" : "本地"}</span><span className="text-[11px]">合并 → {targetBranch}</span>
          </button>)}
        </div>
        {operationRunning && !dispatched && <div role="status">同一仓库有 Git 任务正在执行，请等待完成。</div>}
        {busy && <div role="status">正在将 {name(source)} 合并到 {targetBranch}…</div>}
        <div className="flex justify-end gap-2">
          {busy && dispatched && client.isCurrent() && <button type="button" className={button} onClick={() => void client.cancelOperation().catch(error => setError(String(error)))}>取消运行</button>}
        </div>
      </div>}
    </div>
  </div>;
}
