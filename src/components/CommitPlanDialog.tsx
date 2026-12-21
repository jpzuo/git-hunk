import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, ChevronDown, ChevronUp, Loader2, RefreshCw, X } from "lucide-react";
import { aiApi, errorMessage } from "../ai/api";
import { buildDraftMessage, isRollbackFailure, isStalePlanError } from "../ai/message";
import type { AiChangeScope, AiCommitDraft, AiPlanResult, CommitPlanProgress } from "../ai/types";

interface Props {
  plan: AiPlanResult;
  workspace: string;
  scope: AiChangeScope;
  amend: boolean;
  noVerify: boolean;
  allowedTypes: string[];
  onClose: () => void;
  onCommitted: () => void | Promise<void>;
  onRegenerate: () => void;
}

type Mode = "idle" | "verifying" | "executing" | "succeeded";

const inputCls =
  "w-full rounded-lg border border-[#39414b] bg-[#24292f] px-2.5 py-1.5 text-[12px] text-[#e3e8ee] placeholder-[#6f7a86] outline-none transition-colors focus:border-[#5ba47d] disabled:cursor-default disabled:opacity-65";
const ghostBtn = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-[12px] text-[#d4d9df] transition-colors hover:bg-white/10 disabled:cursor-default disabled:opacity-40";
const primaryBtn = "inline-flex items-center justify-center gap-1.5 rounded-lg border-0 bg-[#3f8f68] px-3.5 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#357a59] disabled:cursor-default disabled:opacity-45";

function phaseLabel(progress: CommitPlanProgress | null): string {
  if (!progress) return "正在准备提交计划…";
  if (progress.name === "commit_started") return `正在提交第 ${progress.index + 1}/${progress.total} 个…`;
  if (progress.name === "commit_done") return `已完成第 ${progress.index + 1}/${progress.total} 个提交`;
  if (progress.phase === "preparing") return progress.message || "正在准备提交计划…";
  if (progress.phase === "committing") {
    if (progress.total) return `正在提交第 ${Math.min((progress.completed ?? 0) + 1, progress.total)}/${progress.total} 个…`;
    return progress.message || "正在提交…";
  }
  if (progress.phase === "rolling_back") return progress.message || "提交失败，正在回滚已创建的提交…";
  return progress.message || (progress.completed !== undefined && progress.total !== undefined ? `已提交 ${progress.completed}/${progress.total} 个提交` : "提交完成");
}

export function CommitPlanDialog({
  plan,
  workspace,
  scope,
  amend,
  noVerify,
  allowedTypes,
  onClose,
  onCommitted,
  onRegenerate,
}: Props) {
  const [commits, setCommits] = useState<AiCommitDraft[]>(() => plan.commits.map((commit) => ({ ...commit, unitIds: [...commit.unitIds] })));
  const [mode, setMode] = useState<Mode>("idle");
  const [progress, setProgress] = useState<CommitPlanProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [rollbackFailure, setRollbackFailure] = useState(false);
  const [refreshWarning, setRefreshWarning] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const mounted = useRef(true);
  const rollingBack = useRef(false);
  const locked = mode === "verifying" || mode === "executing";

  useEffect(() => () => { mounted.current = false; }, []);
  useEffect(() => {
    rollingBack.current = false;
    setProgress(null);
  }, [plan.fingerprint]);

  const pathById = useMemo(() => new Map(plan.units.map((unit) => [unit.id, unit.path])), [plan.units]);
  const typeOptions = useMemo(() => {
    const values = new Set(allowedTypes);
    for (const commit of commits) if (commit.type) values.add(commit.type);
    return [...values];
  }, [allowedTypes, commits]);

  const updateField = (index: number, field: "type" | "scope" | "subject" | "body" | "breaking", value: string) => {
    if (locked || mode === "succeeded") return;
    setCommits((list) => list.map((commit, i) => (i === index ? { ...commit, [field]: value } : commit)));
    setError(null);
    setStale(false);
  };

  const onProgress = (event: CommitPlanProgress) => {
    if (!mounted.current) return;
    if (event.name === "phase" && event.phase === "rolling_back") rollingBack.current = true;
    setProgress(event);
  };

  const execute = async () => {
    if (locked || mode === "succeeded") return;
    const firstInvalid = commits.findIndex((commit) => !commit.subject.trim());
    if (commits.length === 0 || firstInvalid >= 0) {
      setError(commits.length === 0 ? "提交计划为空，无法执行。" : `第 ${firstInvalid + 1} 条提交缺少消息，请先填写。`);
      return;
    }
    setError(null);
    setStale(false);
    setRollbackFailure(false);
    setRefreshWarning(null);
    setMode("verifying");
    setProgress({ name: "phase", phase: "preparing", message: "正在核对改动是否仍然有效…" });
    try {
      const fresh = await aiApi().verifyAiContext({ workspace, scope, amend, fingerprint: plan.fingerprint });
      if (!mounted.current) return;
      if (!fresh) {
        setStale(true);
        setMode("idle");
        setError("改动已变化，提交计划已过期，未执行任何提交。请重新生成计划。");
        return;
      }
      rollingBack.current = false;
      setMode("executing");
      setProgress({ name: "phase", phase: "committing", message: "正在准备提交…", completed: 0, total: commits.length });
      await aiApi().commitPlan(
        {
          workspace,
          request: {
            fingerprint: plan.fingerprint,
            scope,
            commits,
            noVerify,
          },
        },
        onProgress,
      );
      if (!mounted.current) return;
      setMode("succeeded");
      setProgress({ name: "phase", phase: "done", message: "提交计划已执行完成", completed: commits.length, total: commits.length });
      try {
        await onCommitted();
      } catch (refreshError) {
        if (mounted.current) setRefreshWarning(`提交已完成，但刷新仓库状态失败：${errorMessage(refreshError)}。请手动刷新仓库。`);
      }
    } catch (err) {
      if (!mounted.current) return;
      const message = errorMessage(err);
      const expired = isStalePlanError(message);
      const failedRollback = isRollbackFailure(message) || (rollingBack.current && !/已回滚|回滚成功|rolled back/i.test(message));
      setMode("idle");
      setStale(expired);
      setRollbackFailure(failedRollback);
      setError(message || "提交计划执行失败。");
    }
  };

  const close = () => {
    if (!locked) onClose();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || locked) return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [locked, onClose]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 p-3"
      onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="commit-plan-title"
        className="flex max-h-[min(92vh,860px)] w-[min(760px,calc(100vw-20px))] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#1b1f24] text-[#d4d9df] shadow-[0_26px_80px_rgba(0,0,0,0.7)]"
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-white/[0.07] px-5 py-3.5">
          <div>
            <h2 id="commit-plan-title" className="m-0 text-[15px] font-semibold text-white">审阅提交计划</h2>
            <p className="mt-1 text-[11.5px] leading-relaxed text-[#929da9]">
              共 {commits.length} 个提交，覆盖 {plan.units.length} 个变更单元。拆组由 AI 决定；这里只能编辑消息，不能调整数量、顺序或文件分组。所有提交均成功前不会报告成功，失败时由后端回滚并保留原计划。
            </p>
          </div>
          <button type="button" aria-label="关闭提交计划" className="rounded-lg p-1.5 text-[#9ba4af] transition-colors hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-35" onClick={close} disabled={locked}>
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <div className="flex flex-col gap-3">
            {commits.map((commit, index) => {
              const open = expanded.has(index);
              const message = buildDraftMessage(commit);
              return (
                <section key={index} className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3">
                  <div className="mb-2.5 flex items-center gap-2">
                    <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-[#3f8f68]/20 px-1.5 text-[10.5px] font-semibold text-[#8fd0ab]">#{index + 1}</span>
                    <span className="text-[11.5px] font-medium text-[#e5eaf0]">负责文件（{commit.unitIds.length}）</span>
                    <div className="ml-auto flex items-center gap-2">
                      <span className="text-[10.5px] text-[#7f8995]">{commit.type}{commit.scope ? `(${commit.scope})` : ""}</span>
                    </div>
                  </div>
                  <div className="mb-3 max-h-[72px] overflow-y-auto rounded-lg bg-black/20 px-2.5 py-1.5 font-mono text-[10.5px] leading-[1.65] text-[#9fb0c2]">
                    {commit.unitIds.map((id) => (
                      <div key={id} className="break-all">{pathById.get(id) ?? `（未知变更单元 #${id}）`}</div>
                    ))}
                  </div>
                  <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-2.5">
                    <label>
                      <span className="mb-1 block text-[10.5px] text-[#8e99a5]">类型</span>
                      <select className={inputCls + " cursor-pointer"} value={commit.type} disabled={locked || mode === "succeeded"} onChange={(e) => updateField(index, "type", e.target.value)}>
                        {typeOptions.map((value) => <option key={value} value={value} className="bg-[#24292f]">{value}</option>)}
                      </select>
                    </label>
                    <label>
                      <span className="mb-1 block text-[10.5px] text-[#8e99a5]">模块（可选）</span>
                      <input className={inputCls} value={commit.scope} disabled={locked || mode === "succeeded"} onChange={(e) => updateField(index, "scope", e.target.value)} placeholder="scope" />
                    </label>
                  </div>
                  <label className="mt-2.5 block">
                    <span className="mb-1 block text-[10.5px] text-[#8e99a5]">消息（必填）</span>
                    <input className={inputCls} value={commit.subject} disabled={locked || mode === "succeeded"} onChange={(e) => updateField(index, "subject", e.target.value)} placeholder="简短描述这次改动" />
                  </label>
                  <label className="mt-2.5 block">
                    <span className="mb-1 block text-[10.5px] text-[#8e99a5]">详细说明</span>
                    <textarea className={inputCls + " min-h-[58px] resize-y leading-relaxed"} value={commit.body} disabled={locked || mode === "succeeded"} onChange={(e) => updateField(index, "body", e.target.value)} rows={3} placeholder="选填" />
                  </label>
                  <label className="mt-2.5 block">
                    <span className="mb-1 block text-[10.5px] text-[#8e99a5]">破坏性更新</span>
                    <textarea className={inputCls + " min-h-[42px] resize-y leading-relaxed"} value={commit.breaking} disabled={locked || mode === "succeeded"} onChange={(e) => updateField(index, "breaking", e.target.value)} rows={2} placeholder="没有不兼容变更时留空" />
                  </label>
                  <div className="mt-2.5">
                    <button type="button" className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-[#8e99a5] hover:bg-white/5 hover:text-[#d4d9df]" onClick={() => setExpanded((current) => { const next = new Set(current); if (next.has(index)) next.delete(index); else next.add(index); return next; })}>
                      {open ? <ChevronUp size={12} /> : <ChevronDown size={12} />} 最终提交消息预览
                    </button>
                    {open && <pre className="m-0 mt-1.5 max-h-[160px] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/25 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[#b8d6c4]">{message || "（请先填写消息）"}</pre>}
                  </div>
                </section>
              );
            })}
          </div>
          <p className="mb-0 mt-3 text-[10.5px] leading-relaxed text-[#7f8995]">
            执行时会按此顺序创建 {commits.length} 个提交{noVerify ? "，并跳过本次校验" : ""}。开始执行后不能取消，也不会提供关闭或继续编辑；请确认无误后再执行。
          </p>
        </div>

        <div className="shrink-0 border-t border-white/[0.07] bg-[#181c20] px-5 py-3">
          {locked && (
            <div role="status" className="mb-2.5 flex items-center gap-2 rounded-lg border border-[#5b7e96]/25 bg-[#4c738b]/10 px-2.5 py-2 text-[11.5px] text-[#b7d0e1]">
              <Loader2 size={13} className="shrink-0 animate-spin" />
              <span>{phaseLabel(progress)}</span>
              {progress?.name === "commit_done" && <span className="truncate font-mono text-[10.5px] text-[#8e99a5]">{progress.oid.slice(0, 10)}</span>}
            </div>
          )}
          {!locked && rollbackFailure && (
            <div role="alert" className="mb-2.5 flex items-start gap-2 rounded-lg border border-[#c74e39]/35 bg-[#c74e39]/10 px-2.5 py-2 text-[11.5px] leading-relaxed text-[#f4aa9d]">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>提交失败后自动回滚也失败了，仓库可能已处于部分提交状态。为避免重复提交，已禁用重试；请先在提交历史或终端核对并处理，再重新生成计划。</span>
            </div>
          )}
          {!locked && stale && (
            <div role="alert" className="mb-2.5 flex items-start gap-2 rounded-lg border border-[#d7ba7d]/30 bg-[#d7ba7d]/10 px-2.5 py-2 text-[11.5px] leading-relaxed text-[#eccf9f]">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>当前仓库改动与生成计划时不一致，计划已过期，未执行任何提交。请重新生成。</span>
            </div>
          )}
          {!locked && error && !stale && (
            <div role="alert" className="mb-2.5 whitespace-pre-wrap break-words rounded-lg border border-[#c74e39]/30 bg-[#c74e39]/10 px-2.5 py-2 text-[11.5px] leading-relaxed text-[#f4aa9d]">
              {error}
            </div>
          )}
          {mode === "succeeded" && (
            <div role="status" className="mb-2.5 flex items-start gap-2 rounded-lg border border-[#3f8f68]/35 bg-[#3f8f68]/12 px-2.5 py-2 text-[11.5px] text-[#a9d8bd]">
              <Check size={14} className="mt-0.5 shrink-0" />
              <span>已成功创建 {commits.length} 个提交。{refreshWarning || "正在刷新仓库状态…"}</span>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!locked && mode !== "succeeded" && !rollbackFailure && (
              <button type="button" className={ghostBtn} onClick={onRegenerate} title="丢弃当前计划并重新请求生成">
                <RefreshCw size={13} /> 重新生成
              </button>
            )}
            {!locked && mode !== "succeeded" && error && !stale && !rollbackFailure && (
              <button type="button" className={ghostBtn} onClick={() => void execute()}>重试执行</button>
            )}
            {stale && !locked && (
              <button type="button" className={primaryBtn} onClick={onRegenerate}><RefreshCw size={13} /> 重新生成计划</button>
            )}
            {mode === "succeeded" ? (
              <button type="button" className={primaryBtn} onClick={close}>完成</button>
            ) : (
              <button type="button" className={primaryBtn} disabled={locked || stale || rollbackFailure || commits.length === 0} onClick={() => void execute()}>
                {mode === "executing" ? <Loader2 size={13} className="animate-spin" /> : mode === "verifying" ? <Loader2 size={13} className="animate-spin" /> : null}
                {mode === "verifying" ? "正在核对改动…" : mode === "executing" ? "正在提交…" : `确认并提交 ${commits.length} 个提交`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
