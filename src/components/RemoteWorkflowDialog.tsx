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
  /** 嵌入命令面板作为参数层：不渲染遮罩、不抢占为独立弹窗。 */
  embedded?: boolean;
}
const field = "w-full bg-vsc-input border border-vsc-fg-bright/10 focus:border-vsc-accent outline-none rounded-lg px-2.5 py-1.5";
const button = "px-3 py-1.5 rounded-lg text-vsc-fg hover:bg-vsc-fg-bright/10 disabled:opacity-40 disabled:cursor-default cursor-pointer";
const primary = "px-3 py-1.5 rounded-lg font-medium cursor-pointer bg-vsc-accent text-vsc-fg-on-accent hover:bg-vsc-accent-hover disabled:opacity-40 disabled:cursor-default";
const strategies = { merge: "普通合并", rebase: "Rebase", ff_only: "仅快进" };
const relations = { up_to_date: "远端历史已包含在本地", fast_forward: "可快进", diverged: "双方历史已分叉", unrelated: "无共同历史，首版不支持" };
const pullOutcomes = { up_to_date: "已是最新，无需整合", fast_forwarded: "Pull 已快进", merged: "Pull 合并成功", rebased: "Rebase 成功", conflicted: "整合暂停，需解决冲突", needs_commit: "待完成合并提交", rebase_paused: "Rebase 暂停", failed: "远端已获取，整合未完成" };
const pushOutcomes = { pushed: "远端推送已成功", rejected: "推送被拒绝", unknown: "远端结果未知，请核对目标状态", unchanged: "远端仍为推送前版本", changed: "远端已变为其他版本，请重新确认" };
const success = (result: MergeResult) => ["up_to_date", "fast_forwarded", "merged", "rebased"].includes(result.outcome) && !result.error;

export function RemoteWorkflowDialog(props: RemoteWorkflowProps) {
  const { action, workspace, targetBranch, client, activeWorkspace, onClose, onUpdated, embedded = false } = props;
  const [direction, setDirection] = useState<"pull" | "push">(action.startsWith("pull") || action === "sync" ? "pull" : "push");
  const [options, setOptions] = useState<RemoteOptions | null>(null);
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [remote, setRemote] = useState("");
  const [branch, setBranch] = useState("");
  const [strategy, setStrategy] = useState<PullStrategy>(action === "pullRebase" ? "rebase" : action === "pullFastForward" ? "ff_only" : "merge");
  const [setUpstream, setSetUpstream] = useState(false);
  const [createOnly, setCreateOnly] = useState(false);
  const [force, setForce] = useState(action === "pushForce");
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
  const forcePush = direction === "push" && force;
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
      if (kind === "push" && action === "push" && data.has_upstream && !data.push_branch) {
        setNotice("当前分支的上游指向其他名称的分支；请选择目标分支，必要时勾选「推送成功后设置上游」。");
      }
      setBranches(list);
      if (action === "pushForce") {
        // 强推入口直接读取远端版本并停在确认页，不再要求先点一次“查询并预览”。
        const proposed = data.push_remote;
        const selectedRemote = data.remotes.some(item => item.name === proposed)
          ? proposed!
          : data.remotes.length === 1 ? data.remotes[0].name : "";
        const selectedBranch = data.push_branch ?? "";
        if (selectedRemote && selectedBranch) {
          setBusy(true);
          client.preparePush(selectedRemote, selectedBranch, "force", !data.has_upstream).then(plan => {
            if (!active) return;
            if (plan.local.reference !== `refs/heads/${targetBranch}`) throw new Error("当前分支已变化，请关闭后重新打开");
            setPushPlan(plan);
          }).catch(error => { if (active) setError(error instanceof Error ? error.message : String(error)); })
            .finally(() => { if (active) setBusy(false); });
        } else {
          setNotice("请选择远端和目标分支后再确认强推。");
        }
      }
    }).catch(error => { if (active) setError(String(error)); });
    return () => { active = false; if (previous?.isConnected) previous.focus(); };
    // The dialog owns one source session and one initial intent.
  }, [client]);
  useEffect(() => { if (!sent && !atSource()) closeRef.current(); }, [activeWorkspace, atSource, sent]);
  useEffect(() => {
    const root = dialog.current;
    if (!root) return;
    if (embedded) {
      // 内嵌时默认把焦点放到主操作按钮：Enter 即可执行，输入文字与调整选项仍可 Tab / 点击。
      const target = root.querySelector<HTMLElement>('button[type="submit"]')
        ?? root.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)');
      target?.focus();
      return;
    }
    root.querySelector<HTMLElement>("input, select, button:not(:disabled)")?.focus();
  }, [options, pullPlan, pushPlan, pullResult, pushResult, embedded]);
  const run = async (task: () => Promise<void>, network = false) => {
    if (flight.current) return;
    flight.current = true; setBusy(true); setError(null);
    if (network) setSent(true);
    try { await task(); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { flight.current = false; setBusy(false); }
  };
  const unsafePull = (plan: PullPlan, value: PullStrategy) =>
    plan.merge.relation === "unrelated"
    || (plan.merge.relation === "diverged" && (value === "ff_only" || (value === "rebase" && plan.rebase_has_merges)));
  const preparePullPlan = async () => {
    const plan = await client.preparePull(remote, branch, strategy);
    if (plan.merge.target_ref !== `refs/heads/${targetBranch}`) throw new Error("Fetch 已完成，但当前分支已变化，请关闭并重新选择");
    setPullPlan(plan);
    onUpdated();
    return plan;
  };
  const preparePushPlan = async () => {
    const plan = await client.preparePush(remote, branch, forcePush ? "force" : "normal", setUpstream);
    if (plan.local.reference !== `refs/heads/${targetBranch}`) throw new Error("当前分支已变化，请关闭后重新选择");
    if (createOnly && plan.remote_oid) throw new Error("目标分支已存在，请改名或取消「新建远端分支」");
    setPushPlan(plan);
    return plan;
  };
  const applyPushPlan = async (plan: PushPlan) => {
    try { setPushResult(await client.applyPush(plan)); }
    catch (error) { setPushResult({ outcome: "unknown", stdout: "", error: String(error), local_error: null }); }
  };
  /** 可选预览：想先核对来源/目标版本的人仍然可以只看计划不执行。 */
  const preview = () => run(async () => {
    if (!atSource()) { onClose(); return; }
    if (direction === "pull") {
      await preparePullPlan();
      setNotice("远端已获取，当前分支尚未整合。取消表单会保留已取得的远端信息。");
    } else {
      await preparePushPlan();
    }
  }, true);
  /** 同步的 Push 阶段沿用同一目标解析，目标未变就接着推，不再多一次确认。 */
  const pushAfterSync = async () => {
    const data = await client.remoteOptions();
    const pushRemote = data.push_remote ?? (data.remotes.length === 1 ? data.remotes[0].name : "");
    const pushBranch = data.push_branch ?? targetBranch;
    if (!pushRemote || !pushBranch) {
      setNotice("Fetch 和整合已完成，但无法确定推送目标，请在下面选择后再推送。");
      return;
    }
    seed(data, "push"); setDirection("push");
    setPullPlan(null); setPullResult(null); setPushPlan(null); setNotice("");
    const plan = await client.preparePush(
      pushRemote,
      pushBranch,
      "normal",
      !data.has_upstream || !data.push_branch,
    );
    if (plan.local.reference !== `refs/heads/${targetBranch}`) throw new Error("当前分支已变化，请关闭后重新选择");
    setPushPlan(plan);
    try { await applyPushPlan(plan); }
    finally { onUpdated(); }
  };
  /**
   * 默认一次完成：目标已在本表单选定，安全就直接执行，不再追加一次「确认」。
   * 强推必须先展示远端 OID，仍停在计划页；无法安全整合时停下让用户改策略。
   */
  const execute = () => run(async () => {
    if (!atSource()) { onClose(); return; }
    if (direction === "pull") {
      const plan = await preparePullPlan();
      if (unsafePull(plan, strategy)) {
        setNotice("远端已获取，但当前策略无法安全整合，请选择策略后再确认。");
        return;
      }
      const result = await client.applyPull({ ...plan, strategy });
      setPullResult(result);
      onUpdated();
      if (action === "sync" && success(result)) await pushAfterSync();
    } else {
      const plan = await preparePushPlan();
      if (forcePush) { setNotice("请核对远端当前版本后再确认强推。"); return; }
      try { await applyPushPlan(plan); }
      finally { onUpdated(); }
    }
  }, true);
  const apply = () => run(async () => {
    if (!atSource()) { onClose(); return; }
    try {
      if (direction === "pull") setPullResult(await client.applyPull({ ...pullPlan!, strategy }));
      else await applyPushPlan(pushPlan!);
    } finally { onUpdated(); }
  }, true);
  const continueSync = () => run(async () => {
    if (!atSource()) { onClose(); return; }
    await pushAfterSync();
  }, true);
  const back = () => { setPullPlan(null); setPushPlan(null); setPullResult(null); setPushResult(null); setError(null); };
  const selected = options?.remotes.find(item => item.name === remote);
  const multiplePush = direction === "push" && selected && selected.push_urls.length !== 1;
  const previewed = !!(pullPlan || pushPlan);
  const blockedPull = !!pullPlan && unsafePull(pullPlan, strategy);
  const blocked = busy || operationRunning || !atSource();
  const title = direction === "pull" ? action === "sync" ? "同步：Pull 后接着推送" : "Pull 拉取" : forcePush ? "Push 强推（版本检查）" : action === "publish" ? "发布分支" : "Push 推送";
  const submitLabel = busy ? "正在执行…"
    : previewed ? direction === "pull" ? "确认整合" : forcePush ? "确认版本检查强推" : "确认推送"
    : forcePush ? "查询并预览"
    : direction === "pull" ? "拉取" : action === "publish" ? "发布分支" : "推送";
  const close = () => { if (!busy) onClose(); };
  const candidates = branches.filter(item => item.is_remote && item.name.startsWith(`${remote}/`)).map(item => item.name.slice(remote.length + 1));

  return <div className={embedded ? "contents" : "fixed inset-0 z-50 flex items-start justify-center pt-[48px] bg-vsc-backdrop"} onMouseDown={embedded ? undefined : close}>
    <div ref={dialog} role={embedded ? "group" : "dialog"} aria-modal={embedded ? undefined : true} aria-label={title} aria-busy={busy}
      className={embedded
        ? "flex min-h-0 w-full flex-1 flex-col overflow-y-auto rounded-xl border border-vsc-fg-bright/10 bg-vsc-elevated text-vsc-fg text-[12.5px]"
        : "w-[660px] max-w-[94vw] max-h-[85vh] overflow-auto bg-vsc-elevated text-vsc-fg border border-vsc-fg-bright/10 rounded-2xl shadow-vsc-dialog text-[12.5px]"}
      onMouseDown={e => e.stopPropagation()} onKeyDown={e => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing || e.keyCode === 229) { if (e.key === "Enter") e.preventDefault(); return; }
        if (e.key === "Escape") {
          e.preventDefault();
          if (busy) return;
          // 内嵌时 Esc 先回上一级表单（保留输入），再回搜索列表。
          if (embedded && previewed && !pullResult && !pushResult) { back(); return; }
          close();
          return;
        }
        if (e.key === "Tab") {
          const controls = [...e.currentTarget.querySelectorAll<HTMLElement>("input:not(:disabled), select:not(:disabled), button:not(:disabled)")];
          const first = controls[0], last = controls[controls.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
        }
      }}>
      <div className="flex justify-between items-center gap-3 px-5 pt-4 pb-1"><strong>{title}</strong><button className={button} type="button" disabled={busy} onClick={close}>{embedded ? "返回" : "关闭"}</button></div>
      <div className="px-5 pt-2 break-all">当前本地分支：<strong>{targetBranch}</strong><div className="text-vsc-fg-muted">{workspace}</div></div>
      {notice && <div role="status" className="px-5 pt-3 text-vsc-git-modified">{notice}</div>}
      {error && <div role="alert" className="px-5 pt-3 text-vsc-danger-fg whitespace-pre-wrap">{error}</div>}
      {!atSource() && <div className="px-5 pt-3">结果属于原工作区。<button className={button} disabled={busy} onClick={() => void run(async () => { await props.onOpenOrigin(); onClose(); })}>打开原工作区</button></div>}
      {!options ? <div className="p-5">{error ? "无法加载远端选项" : "正在读取远端选项…"}</div>
        : pullResult ? <div className="p-5 flex flex-col gap-3">
          <strong>{pullOutcomes[pullResult.outcome]}</strong>
          <div>{pullPlan!.remote}/{pullPlan!.branch} → {targetBranch} · {pullResult.after_oid.slice(0, 8)}</div>
          {pullResult.error && <div role="alert" className="text-vsc-danger-fg whitespace-pre-wrap">{pullResult.error}</div>}
          {pullResult.stdout && <details><summary>Git 输出</summary><pre className="whitespace-pre-wrap">{pullResult.stdout}</pre></details>}
          <div className="flex justify-end gap-2">
            {atSource() && pullResult.outcome === "conflicted" && <button className={button} onClick={() => { props.onResolve(); onClose(); }}>解决冲突</button>}
            {atSource() && ["needs_commit", "rebase_paused"].includes(pullResult.outcome) && <button className={button} onClick={() => { props.onShowChanges(); onClose(); }}>查看继续 / 中止操作</button>}
            {atSource() && pullResult.outcome === "failed" && <button className={button} onClick={() => { setPullResult(null); setError(null); }}>修改策略</button>}
            {action === "sync" && success(pullResult) && <button className={primary} disabled={blocked} onClick={() => void continueSync()}>继续推送</button>}
            <button className={button} onClick={close}>完成</button>
          </div>
        </div> : pushResult ? <div className="p-5 flex flex-col gap-3">
          <strong>{pushOutcomes[pushResult.outcome]}</strong>
          <div>{targetBranch} → {pushPlan!.remote}/{pushPlan!.branch}</div>
          {pushResult.error && <div role="alert" className="text-vsc-danger-fg whitespace-pre-wrap">{pushResult.error}</div>}
          {pushResult.local_error && <div role="alert" className="text-vsc-danger-fg">远端已更新，本地配置/跟踪信息更新失败：{pushResult.local_error}</div>}
          {pushResult.stdout && <details open={pushResult.outcome !== "pushed"}><summary>Git 输出</summary><pre className="whitespace-pre-wrap break-all">{pushResult.stdout}</pre></details>}
          <div className="flex justify-end flex-wrap gap-2">
            {atSource() && (pushResult.outcome === "unknown" || !!pushResult.local_error) && <button className={button} disabled={blocked} onClick={() => void run(async () => {
              setPushResult(await client.checkPush(pushPlan!, !!pushResult.local_error || pushPlan!.set_upstream)); onUpdated();
            }, true)}>{pushResult.local_error ? "核对并修复本地配置" : "核对远端状态"}</button>}
            {atSource() && pushResult.outcome !== "pushed" && pushResult.outcome !== "unknown" && <>
              {(pushResult.outcome === "rejected" || pushResult.outcome === "changed") && <button className={button} disabled={blocked} onClick={() => {
                back();
                void ((forcePush || pushResult.outcome === "changed") ? preview() : execute());
              }}>{forcePush || pushResult.outcome === "changed" ? "重新读取目标" : "重试推送"}</button>}
              <button className={button} disabled={busy} onClick={back}>修改参数</button>
              <button className={button} disabled={busy} onClick={() => {
                setDirection("pull"); back(); seed(options, "pull"); setNotice("请选择 Pull 来源与策略，完成后再决定是否推送。");
              }}>进入 Pull</button>
            </>}
            <button className={button} disabled={busy} onClick={close}>完成</button>
          </div>
        </div> : <form className="px-5 pb-5 pt-2 flex flex-col gap-3" onSubmit={e => {
          e.preventDefault();
          if (!blocked && remote && branch && !multiplePush && !blockedPull) void (previewed ? apply() : forcePush ? preview() : execute());
        }}>
          {!previewed ? <fieldset className="flex flex-col gap-3 border-0 p-0 m-0 min-w-0" disabled={busy}>
            <label>远端<select aria-label="远端" className={field} value={remote} onChange={e => {
              setRemote(e.target.value); setBranch(direction === "pull" && e.target.value === options.pull_remote ? options.pull_branch ?? targetBranch : targetBranch); setError(null);
            }}><option value="">{options.remotes.length ? "请选择远端" : "尚未配置远端"}</option>{options.remotes.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</select></label>
            {selected && <div className="break-all text-vsc-fg-muted">{direction === "pull" ? `获取地址：${selected.fetch_url}` : `推送地址：${selected.push_urls.join("、")}`}</div>}
            {multiplePush && <div role="alert">首版不支持该远端的多个 push URL，请选择单目标远端。</div>}
            <label>{direction === "pull" ? "来源分支" : "目标分支"}<input aria-label={direction === "pull" ? "来源分支" : "目标分支"} className={field} list="remote-branch-candidates" value={branch} onChange={e => setBranch(e.target.value)} placeholder="选择已有分支或输入分支名称" /></label>
            <datalist id="remote-branch-candidates">{candidates.map(item => <option key={item} value={item} />)}</datalist>
            {direction === "push" && <>
              <label className="flex gap-2"><input type="checkbox" checked={createOnly} onChange={e => setCreateOnly(e.target.checked)} />新建远端分支（要求目标尚不存在）</label>
              <label className="flex gap-2"><input type="checkbox" checked={setUpstream} onChange={e => setSetUpstream(e.target.checked)} />推送成功后设置上游</label>
              <div className="text-vsc-fg-muted">只推送已提交内容，未提交改动保留在本地。</div>
              <details className="rounded-xl border border-vsc-fg-bright/10 bg-vsc-editor px-3 py-2">
                <summary className="cursor-pointer select-none text-[11.5px] text-vsc-fg-muted">更多选项</summary>
                <label className="mt-2 flex items-start gap-2">
                  <input type="checkbox" aria-label="强制推送（force-with-lease）" checked={force} disabled={busy} onChange={e => { setForce(e.target.checked); setError(null); }} />
                  <span>强制推送（force-with-lease）<span className="block text-[11px] text-vsc-fg-muted">下一页显示远端当前 OID 供核对；仅当远端仍是该版本时覆盖，不自动刷新 lease 重试。</span></span>
                </label>
              </details>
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
            {forcePush && <div role="alert" className="text-vsc-git-modified">将以本地历史更新该目标分支；仅当远端仍为以上确认版本时执行。</div>}
          </>}
          {direction === "pull" && <label>整合策略<select aria-label="整合策略" className={field} disabled={busy} value={strategy} onChange={e => setStrategy(e.target.value as PullStrategy)}>
            {Object.entries(strategies).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>}
          {blockedPull && <div role="alert">{pullPlan?.merge.relation === "unrelated" ? "无共同历史，无法整合" : strategy === "rebase" ? "待重放历史包含合并提交，请选择普通合并" : "分支已分叉，请选择普通合并或 Rebase"}</div>}
          {busy && <div role="status">{previewed ? "正在执行…" : forcePush ? "正在查询推送目标版本…" : direction === "pull" ? "正在获取所选远端分支并整合…" : "正在查询目标并推送…"}</div>}
          <div className="flex justify-end gap-2">
            {busy && client.isCurrent() && <button type="button" className={button} onClick={() => void client.cancelOperation().catch(error => setError(String(error)))}>取消运行</button>}
            {previewed && <button type="button" className={button} disabled={busy} onClick={back}>上一步</button>}
            {!previewed && !forcePush && <button type="button" className={button} disabled={blocked || !remote || !branch || !!multiplePush} onClick={() => void preview()}>先预览</button>}
            <button type="submit" className={primary} disabled={blocked || !remote || !branch || !!multiplePush || blockedPull}>
              {submitLabel}
            </button>
          </div>
        </form>}
    </div>
  </div>;
}
