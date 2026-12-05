import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RepositoryApi } from "../api";
import type { BranchInfo, MergeResult, PullPlan, PullStrategy, PushPlan, PushResult, RemoteAction, RemoteOptions } from "../types";
import { isGitOperationRunning, subscribeGitOperations } from "../utils/gitOperationState";

export interface RemoteWorkflowProps {
  action: RemoteAction;
  workspace: string;
  targetBranch: string;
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
const strategies = { merge: "普通合并", rebase: "Rebase", ff_only: "仅快进" };
const relations = { up_to_date: "远端历史已包含在本地", fast_forward: "可快进", diverged: "双方历史已分叉", unrelated: "无共同历史，首版不支持" };
const pullOutcomes = { up_to_date: "已是最新，无需整合", fast_forwarded: "Pull 已快进", merged: "Pull 合并成功", rebased: "Rebase 成功", conflicted: "整合暂停，需解决冲突", needs_commit: "待完成合并提交", rebase_paused: "Rebase 暂停", failed: "远端已获取，整合未完成" };
const pushOutcomes = { pushed: "远端推送已成功", rejected: "推送被拒绝", unknown: "远端结果未知，请核对目标状态", unchanged: "远端仍为推送前版本", changed: "远端已变为其他版本，请重新确认" };
const success = (result: MergeResult) => ["up_to_date", "fast_forwarded", "merged", "rebased"].includes(result.outcome) && !result.error;

export function RemoteWorkflowDialog(props: RemoteWorkflowProps) {
  const { action, workspace, targetBranch, client, activeWorkspace, onClose, onUpdated } = props;
  const [direction, setDirection] = useState<"pull" | "push">(action.startsWith("pull") || action === "sync" ? "pull" : "push");
  const [options, setOptions] = useState<RemoteOptions | null>(null);
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [remote, setRemote] = useState("");
  const [branch, setBranch] = useState("");
  const [strategy, setStrategy] = useState<PullStrategy>(action === "pullRebase" ? "rebase" : action === "pullFastForward" ? "ff_only" : "merge");
  const [setUpstream, setSetUpstream] = useState(false);
  const [createOnly, setCreateOnly] = useState(false);
  const [pullPlan, setPullPlan] = useState<PullPlan | null>(null);
  const [pushPlan, setPushPlan] = useState<PushPlan | null>(null);
  const [pullResult, setPullResult] = useState<MergeResult | null>(null);
  const [pushResult, setPushResult] = useState<PushResult | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const flight = useRef(false);
  const atSource = useRef(client.captureNavigation()).current;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const dialog = useRef<HTMLDivElement>(null);
  const operationRunning = useSyncExternalStore(subscribeGitOperations, () => isGitOperationRunning(workspace));
  const force = action === "pushForce";
  const seed = (data: RemoteOptions, kind: "pull" | "push", publish = false) => {
    const proposed = kind === "pull" ? data.pull_remote : data.push_remote;
    const selected = data.remotes.some(item => item.name === proposed) ? proposed! : data.remotes.length === 1 ? data.remotes[0].name : "";
    setRemote(selected);
    setBranch(publish ? targetBranch : kind === "pull" ? data.pull_branch ?? targetBranch : data.push_branch ?? "");
    setSetUpstream(publish || !data.has_upstream);
    setOptions(data);
  };
  useEffect(() => {
    let active = true;
    const previous = document.activeElement as HTMLElement | null;
    Promise.all([client.remoteOptions(), client.branches()]).then(([data, list]) => {
      if (!active) return;
      if (data.local.reference !== `refs/heads/${targetBranch}`) throw new Error("当前分支已变化，请关闭后重新打开");
      const publishOnly = action === "sync" && !data.has_upstream;
      const kind = publishOnly ? "push" : direction;
      if (publishOnly) { setDirection("push"); setNotice("当前没有上游，本次仅发布分支，不执行 Pull + Push 同步。"); }
      seed(data, kind, action === "publish" || publishOnly);
      setBranches(list);
    }).catch(error => { if (active) setError(String(error)); });
    return () => { active = false; if (previous?.isConnected) previous.focus(); };
    // The dialog owns one source session and one initial intent.
  }, [client]);
  useEffect(() => { if (!sent && !atSource()) closeRef.current(); }, [activeWorkspace, atSource, sent]);
  useEffect(() => { dialog.current?.querySelector<HTMLElement>("input, select, button:not(:disabled)")?.focus(); }, [options, pullPlan, pushPlan, pullResult, pushResult]);
  const run = async (task: () => Promise<void>, network = false) => {
    if (flight.current) return;
    flight.current = true; setBusy(true); setError(null);
    if (network) setSent(true);
    try { await task(); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { flight.current = false; setBusy(false); }
  };
  const preview = () => run(async () => {
    if (!atSource()) { onClose(); return; }
    if (direction === "pull") {
      const plan = await client.preparePull(remote, branch, strategy);
      if (plan.merge.target_ref !== `refs/heads/${targetBranch}`) throw new Error("Fetch 已完成，但当前分支已变化，请关闭并重新选择");
      setPullPlan(plan); setNotice("远端已获取，当前分支尚未整合。取消表单会保留已取得的远端信息。");
      onUpdated();
    } else {
      const plan = await client.preparePush(remote, branch, force ? "force" : "normal", setUpstream);
      if (plan.local.reference !== `refs/heads/${targetBranch}`) throw new Error("当前分支已变化，请关闭并重新选择");
      if (createOnly && plan.remote_oid) throw new Error("目标分支已存在，请改名或取消「新建远端分支」");
      setPushPlan(plan);
    }
  }, true);
  const apply = () => run(async () => {
    if (!atSource()) { onClose(); return; }
    try {
      if (direction === "pull") setPullResult(await client.applyPull({ ...pullPlan!, strategy }));
      else {
        try { setPushResult(await client.applyPush(pushPlan!)); }
        catch (error) { setPushResult({ outcome: "unknown", stdout: "", error: String(error), local_error: null }); }
      }
    } finally { onUpdated(); }
  }, true);
  const continueSync = () => run(async () => {
    const data = await client.remoteOptions();
    seed(data, "push"); setDirection("push");
    setPullPlan(null); setPullResult(null); setPushPlan(null);
    setNotice("Fetch 和整合已完成。请核对下面的 Push 目标，再确认推送。");
  });
  const back = () => { setPullPlan(null); setPushPlan(null); setPullResult(null); setPushResult(null); setError(null); };
  const selected = options?.remotes.find(item => item.name === remote);
  const multiplePush = direction === "push" && selected && selected.push_urls.length !== 1;
  const previewed = !!(pullPlan || pushPlan);
  const blockedPull = !!pullPlan && (pullPlan.merge.relation === "unrelated"
    || (pullPlan.merge.relation === "diverged" && (strategy === "ff_only" || (strategy === "rebase" && pullPlan.rebase_has_merges))));
  const blocked = busy || operationRunning || !atSource();
  const title = direction === "pull" ? action === "sync" ? "同步：先 Pull，再确认 Push" : "Pull 拉取" : force ? "Push 强推（版本检查）" : action === "publish" ? "发布分支" : "Push 推送";
  const close = () => { if (!busy) onClose(); };
  const candidates = branches.filter(item => item.is_remote && item.name.startsWith(`${remote}/`)).map(item => item.name.slice(remote.length + 1));

  return <div className="fixed inset-0 z-50 flex items-start justify-center pt-[48px] bg-black/50" onMouseDown={close}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-label={title} aria-busy={busy}
      className="w-[660px] max-w-[94vw] max-h-[85vh] overflow-auto bg-[#252526] text-[#cccccc] border border-[#454545] rounded-md shadow-2xl text-[12.5px]"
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
      <div className="flex justify-between items-center px-4 py-2 border-b border-[#454545]"><strong>{title}</strong><button className={button} type="button" disabled={busy} onClick={close}>关闭</button></div>
      <div className="px-4 pt-3 break-all">当前本地分支：<strong>{targetBranch}</strong><div className="text-[#9d9d9d]">{workspace}</div></div>
      {notice && <div role="status" className="px-4 pt-3 text-[#e2c08d]">{notice}</div>}
      {error && <div role="alert" className="px-4 pt-3 text-[#f48771] whitespace-pre-wrap">{error}</div>}
      {!atSource() && <div className="p-4">结果属于原工作区。<button className={button} disabled={busy} onClick={() => void run(async () => { await props.onOpenOrigin(); onClose(); })}>打开原工作区</button></div>}
      {!options ? <div className="p-4">{error ? "无法加载远端选项" : "正在读取远端选项…"}</div>
        : pullResult ? <div className="p-4 flex flex-col gap-3">
          <strong>{pullOutcomes[pullResult.outcome]}</strong>
          <div>{pullPlan!.remote}/{pullPlan!.branch} → {targetBranch} · {pullResult.after_oid.slice(0, 8)}</div>
          {pullResult.error && <div role="alert" className="text-[#f48771] whitespace-pre-wrap">{pullResult.error}</div>}
          {pullResult.stdout && <details><summary>Git 输出</summary><pre className="whitespace-pre-wrap">{pullResult.stdout}</pre></details>}
          <div className="flex justify-end gap-2">
            {atSource() && pullResult.outcome === "conflicted" && <button className={button} onClick={() => { props.onResolve(); onClose(); }}>解决冲突</button>}
            {atSource() && ["needs_commit", "rebase_paused"].includes(pullResult.outcome) && <button className={button} onClick={() => { props.onShowChanges(); onClose(); }}>查看继续 / 中止操作</button>}
            {atSource() && pullResult.outcome === "failed" && <button className={button} onClick={() => { setPullResult(null); setError(null); }}>修改策略</button>}
            {action === "sync" && success(pullResult) && <button className={`${button} bg-[#0078d4]`} disabled={blocked} onClick={() => void continueSync()}>继续确认 Push</button>}
            <button className={button} onClick={close}>完成</button>
          </div>
        </div> : pushResult ? <div className="p-4 flex flex-col gap-3">
          <strong>{pushOutcomes[pushResult.outcome]}</strong>
          <div>{targetBranch} → {pushPlan!.remote}/{pushPlan!.branch}</div>
          {pushResult.error && <div role="alert" className="text-[#f48771] whitespace-pre-wrap">{pushResult.error}</div>}
          {pushResult.local_error && <div role="alert" className="text-[#f48771]">远端已更新，本地配置/跟踪信息更新失败：{pushResult.local_error}</div>}
          {pushResult.stdout && <details open={pushResult.outcome !== "pushed"}><summary>Git 输出</summary><pre className="whitespace-pre-wrap break-all">{pushResult.stdout}</pre></details>}
          <div className="flex justify-end flex-wrap gap-2">
            {atSource() && (pushResult.outcome === "unknown" || !!pushResult.local_error) && <button className={button} disabled={blocked} onClick={() => void run(async () => {
              setPushResult(await client.checkPush(pushPlan!, !!pushResult.local_error || pushPlan!.set_upstream)); onUpdated();
            }, true)}>{pushResult.local_error ? "核对并修复本地配置" : "核对远端状态"}</button>}
            {atSource() && pushResult.outcome !== "pushed" && pushResult.outcome !== "unknown" && <>
              <button className={button} disabled={busy} onClick={back}>修改参数并重新预览</button>
              <button className={button} disabled={busy} onClick={() => {
                setDirection("pull"); back(); seed(options, "pull"); setNotice("请确认 Pull 来源与策略，完成后再决定是否推送。");
              }}>进入 Pull</button>
            </>}
            <button className={button} disabled={busy} onClick={close}>完成</button>
          </div>
        </div> : <form className="p-4 flex flex-col gap-3" onSubmit={e => {
          e.preventDefault();
          if (!blocked && remote && branch && !multiplePush && !blockedPull) void (previewed ? apply() : preview());
        }}>
          {!previewed ? <fieldset className="flex flex-col gap-3 border-0 p-0 m-0 min-w-0" disabled={busy}>
            <label>远端<select aria-label="远端" className={field} value={remote} onChange={e => {
              setRemote(e.target.value); setBranch(direction === "pull" && e.target.value === options.pull_remote ? options.pull_branch ?? targetBranch : targetBranch); setError(null);
            }}><option value="">{options.remotes.length ? "请选择远端" : "尚未配置远端"}</option>{options.remotes.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</select></label>
            {selected && <div className="break-all text-[#9d9d9d]">{direction === "pull" ? `获取地址：${selected.fetch_url}` : `推送地址：${selected.push_urls.join("、")}`}</div>}
            {multiplePush && <div role="alert">首版不支持该远端的多个 push URL，请选择单目标远端。</div>}
            <label>{direction === "pull" ? "来源分支" : "目标分支"}<input aria-label={direction === "pull" ? "来源分支" : "目标分支"} className={field} list="remote-branch-candidates" value={branch} onChange={e => setBranch(e.target.value)} placeholder="选择已有分支或输入分支名称" /></label>
            <datalist id="remote-branch-candidates">{candidates.map(item => <option key={item} value={item} />)}</datalist>
            {direction === "push" && <>
              <label className="flex gap-2"><input type="checkbox" checked={createOnly} onChange={e => setCreateOnly(e.target.checked)} />新建远端分支（要求目标尚不存在）</label>
              <label className="flex gap-2"><input type="checkbox" checked={setUpstream} onChange={e => setSetUpstream(e.target.checked)} />推送成功后设置上游</label>
              <div className="text-[#9d9d9d]">只推送已提交内容，未提交改动保留在本地。</div>
            </>}
          </fieldset> : pullPlan ? <>
            <strong>将 {pullPlan.remote}/{pullPlan.branch} 拉入 {targetBranch}</strong>
            <div className="break-all">来源 {pullPlan.merge.source_oid.slice(0, 8)} → 本地 {pullPlan.merge.target_oid.slice(0, 8)}</div>
            <div>{relations[pullPlan.merge.relation]} · 远端独有 {pullPlan.merge.incoming_count} / 本地独有 {pullPlan.outgoing_count}</div>
          </> : pushPlan && <>
            <strong>{targetBranch} → {pushPlan.remote}/{pushPlan.branch}</strong>
            <div className="break-all">推送地址：{pushPlan.endpoint}</div>
            <div>本地版本：{pushPlan.local.oid.slice(0, 8)} · 远端版本：{pushPlan.remote_oid?.slice(0, 8) ?? "不存在，将新建"}</div>
            <div>待推提交：{pushPlan.ahead ?? "尚未计算"} · 远端独有：{pushPlan.behind ?? "尚未计算"}</div>
            <div>{pushPlan.set_upstream ? "成功后设置上游" : "保留现有上游配置"}</div>
            {force && <div role="alert" className="text-[#e2c08d]">将以本地历史更新该目标分支；仅当远端仍为以上确认版本时执行。</div>}
          </>}
          {direction === "pull" && <label>整合策略<select aria-label="整合策略" className={field} disabled={busy} value={strategy} onChange={e => setStrategy(e.target.value as PullStrategy)}>
            {Object.entries(strategies).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>}
          {blockedPull && <div role="alert">{pullPlan?.merge.relation === "unrelated" ? "无共同历史，无法整合" : strategy === "rebase" ? "待重放历史包含合并提交，请选择普通合并" : "分支已分叉，请选择普通合并或 Rebase"}</div>}
          {busy && <div role="status">{previewed ? "正在执行…" : direction === "pull" ? "正在获取所选远端分支并生成预览…" : "正在查询推送目标版本…"}</div>}
          <div className="flex justify-end gap-2">
            {busy && client.isCurrent() && <button type="button" className={button} onClick={() => void client.cancelOperation().catch(error => setError(String(error)))}>取消运行</button>}
            {previewed && <button type="button" className={button} disabled={busy} onClick={back}>上一步</button>}
            <button type="submit" className={`${button} bg-[#0078d4] text-white`} disabled={blocked || !remote || !branch || !!multiplePush || blockedPull}>
              {busy ? "正在执行…" : previewed ? direction === "pull" ? "确认整合" : force ? "确认版本检查强推" : "确认推送" : direction === "pull" ? "获取并预览" : "查询并预览"}
            </button>
          </div>
        </form>}
    </div>
  </div>;
}
