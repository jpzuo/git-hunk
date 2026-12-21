import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ArrowRight, Check, ChevronDown, Loader2, RefreshCw, Settings, Sparkles, Square, X } from "lucide-react";
import { aiApi, errorMessage } from "../ai/api";
import { buildDraftMessage, draftNeedsConfirmation, validatePlanResult, type DraftEditableField, type DraftFieldValues } from "../ai/message";
import type { AiChangeScope, AiCommitDraft, AiPlanEvent, AiPlanPhase, AiPlanResult, AiProfileView, AiSettingsView, AiUnitView } from "../ai/types";
import { CommitPlanDialog } from "./CommitPlanDialog";
import { AiSettingsDialog } from "./AiSettingsDialog";

export interface CommitAiContext {
  workspace: string;
  scope: AiChangeScope;
  amend: boolean;
  operationInProgress?: boolean;
  onPlanCommitted?: () => void | Promise<void>;
}

interface Props {
  context: CommitAiContext;
  stagedCount: number;
  hasConflicts: boolean;
  allowedTypes: string[];
  disabled?: boolean;
  noVerify?: boolean;
  currentFields: DraftFieldValues;
  touched: ReadonlySet<DraftEditableField>;
  onApplyDraft: (draft: AiCommitDraft) => void;
}

type AssistantPhase = "idle" | "starting" | "generating" | "ready" | "error" | "stale" | "blocked" | "needsConfig";

interface Pos { left: number; top: number; width: number }

function newRequestId(): string {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* fallback below */ }
  return `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function phaseText(phase: AiPlanPhase, message?: string): string {
  if (message) return message;
  switch (phase) {
    case "collecting": return "正在收集本次提交的改动…";
    case "thinking": return "正在理解改动并规划提交…";
    case "generating": return "正在生成提交信息…";
    case "validating": return "正在检查提交计划…";
    case "done": return "提交信息已生成";
  }
}

function progressText(progress: { phase?: AiPlanPhase; message?: string; index?: number; total?: number } | null): string {
  if (!progress) return "正在连接 AI 服务…";
  if (progress.message) return progress.message;
  if (progress.total && progress.index !== undefined) return `${phaseText(progress.phase ?? "generating")}（${progress.index + 1}/${progress.total}）`;
  return phaseText(progress.phase ?? "generating");
}

function StreamingPreview({ blocks, activeIndex, total }: { blocks: Record<number, string>; activeIndex?: number; total?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const content = Object.keys(blocks).map(Number).sort((a, b) => a - b).map((index) => ({ index, text: blocks[index] ?? "" }));
  if (activeIndex !== undefined && !content.some((item) => item.index === activeIndex)) content.push({ index: activeIndex, text: "" });
  const contentKey = content.map((item) => item.text).join("\u0000");
  useEffect(() => {
    const el = ref.current;
    if (el && followRef.current) el.scrollTop = el.scrollHeight;
  }, [contentKey]);
  return (
    <div
      ref={ref}
      data-ai-stream-preview
      className="max-h-[220px] overflow-y-auto rounded-xl border border-white/[0.07] bg-[#14171b] px-3 py-2.5"
      onScroll={(event) => {
        const el = event.currentTarget;
        followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
      }}
    >
      {content.length === 0 && <div className="py-2 text-[11.5px] text-[#7f8995]">等待模型返回第一段内容…</div>}
      {content.map((item) => (
        <div key={item.index} className={item.index > 0 ? "mt-3 border-t border-white/[0.06] pt-2.5" : undefined}>
          {(total ?? 1) > 1 && <div className="mb-1 text-[10.5px] font-medium text-[#8fb8a0]">提交 {item.index + 1}{total ? ` / ${total}` : ""}</div>}
          <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[11.5px] leading-[1.7] text-[#d9e0e7]">{item.text || "…"}</pre>
        </div>
      ))}
    </div>
  );
}

function FilesForCommit({ commit, pathById }: { commit: AiCommitDraft; pathById: Map<number, string> }) {
  return (
    <div className="mt-1.5 max-h-[70px] overflow-y-auto rounded-lg bg-black/20 px-2 py-1 font-mono text-[10.5px] leading-[1.65] text-[#93a2b2]">
      {commit.unitIds.map((id) => <div key={id} className="break-all">{pathById.get(id) ?? `（未知变更单元 #${id}）`}</div>)}
    </div>
  );
}

export function AiCommitAssistant({ context, stagedCount, hasConflicts, allowedTypes, disabled = false, noVerify = false, currentFields, touched, onApplyDraft }: Props) {
  const [open, setOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [settings, setSettings] = useState<AiSettingsView | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [phase, setPhase] = useState<AssistantPhase>("idle");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [result, setResult] = useState<AiPlanResult | null>(null);
  const [streams, setStreams] = useState<Record<number, string>>({});
  const [progress, setProgress] = useState<{ phase: AiPlanPhase; message?: string; index?: number; total?: number } | null>(null);
  const [commitCount, setCommitCount] = useState(1);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [applying, setApplying] = useState(false);
  const [selectingProfile, setSelectingProfile] = useState(false);
  const [pos, setPos] = useState<Pos>({ left: 8, top: 8, width: 380 });

  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const generationSeq = useRef(0);
  const activeRequestId = useRef<string | null>(null);
  const applyToken = useRef(0);
  const openSeq = useRef(0);
  const mounted = useRef(true);
  const contextKey = `${context.workspace}\u0000${context.scope}\u0000${context.amend}`;
  const contextKeyRef = useRef(contextKey);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const planOpenRef = useRef(planOpen);
  planOpenRef.current = planOpen;

  const activeProfile: AiProfileView | null = settings?.profiles.find((p) => p.id === settings.activeProfileId) ?? null;
  const generating = phase === "starting" || phase === "generating";
  const busy = generating || applying || selectingProfile;

  const blockerReason = useCallback((): string | null => {
    if (!context.workspace) return "当前没有可用的仓库路径，无法读取提交改动。";
    if (hasConflicts) return "存在未解决的冲突文件，请先解决并暂存后再使用 AI 生成。";
    if (stagedCount <= 0) return "没有可提交的更改。请先暂存更改，或在命令面板中选择「全部更改」后生成。";
    return null;
  }, [context.workspace, hasConflicts, stagedCount]);

  const invalidateGeneration = useCallback(() => {
    generationSeq.current += 1;
    applyToken.current += 1;
    const id = activeRequestId.current;
    activeRequestId.current = null;
    if (id) void aiApi().cancelAiPlan(id).catch(() => { /* 请求可能已经结束 */ });
  }, []);

  const clearDraft = useCallback(() => {
    setResult(null);
    setStreams({});
    setProgress(null);
    setCommitCount(1);
    setConfirmOverwrite(false);
    setApplying(false);
    setError(null);
    setActionError(null);
    setNotice(null);
  }, []);

  const resetEverything = useCallback(() => {
    invalidateGeneration();
    clearDraft();
    setPlanOpen(false);
    setPhase("idle");
  }, [clearDraft, invalidateGeneration]);

  const startGeneration = useCallback(async (view: AiSettingsView, profile: AiProfileView | null) => {
    invalidateGeneration();
    clearDraft();
    setSettings(view);
    const profileNow = profile ?? view.profiles.find((p) => p.id === view.activeProfileId) ?? null;
    if (!profileNow) {
      setPhase("needsConfig");
      return;
    }
    const blocked = blockerReason();
    if (blocked) {
      setError(blocked);
      setPhase("blocked");
      return;
    }
    const seq = ++generationSeq.current;
    const requestId = newRequestId();
    activeRequestId.current = requestId;
    setPhase("starting");
    setProgress({ phase: "collecting" });
    setStreams({});
    setCommitCount(1);
    let sawCommit = false;
    const isCurrent = () => seq === generationSeq.current && mounted.current;
    const onEvent = (event: AiPlanEvent) => {
      if (!isCurrent()) return;
      if (event.name === "progress") {
        setProgress({ phase: event.phase, message: event.message, index: event.index, total: event.total });
        if (event.total) setCommitCount(event.total);
        if (phaseRef.current === "starting") setPhase("generating");
        return;
      }
      if (event.name === "commit_started") {
        if (!isCurrent()) return;
        sawCommit = true;
        setCommitCount(event.total);
        setPhase("generating");
        setProgress({ phase: "generating", index: event.index, total: event.total, message: `正在生成第 ${event.index + 1}/${event.total} 个提交…` });
        setStreams((current) => ({ ...current, [event.index]: current[event.index] ?? "" }));
        return;
      }
      if (event.name === "delta") {
        if (!isCurrent()) return;
        sawCommit = true;
        setPhase("generating");
        setStreams((current) => ({ ...current, [event.index]: (current[event.index] ?? "") + event.text }));
        return;
      }
      if (event.name === "commit_ready") {
        if (!isCurrent()) return;
        setCommitCount(event.total);
        setProgress({ phase: "generating", index: event.index, total: event.total, message: `第 ${event.index + 1}/${event.total} 个提交已生成，继续处理下一项…` });
      }
    };
    try {
      const next = await aiApi().generateAiPlan({
        requestId,
        workspace: context.workspace,
        scope: context.scope,
        amend: context.amend,
        singleOnly: context.amend || context.operationInProgress === true,
        allowedTypes,
        profileId: profileNow.id,
      }, onEvent);
      if (!isCurrent()) return;
      if (!sawCommit) setCommitCount(next?.commits?.length ?? 1);
      const invalid = validatePlanResult(next);
      if (invalid) {
        setPhase("error");
        setError(invalid);
        return;
      }
      setResult(next);
      setCommitCount(next.commits.length);
      setProgress({ phase: "done", message: "提交计划已生成" });
      setPhase("ready");
    } catch (err) {
      if (!isCurrent()) return;
      setPhase("error");
      setError(errorMessage(err) || "生成失败，请稍后重试。");
    } finally {
      if (activeRequestId.current === requestId) activeRequestId.current = null;
    }
  }, [allowedTypes, blockerReason, clearDraft, context.amend, context.operationInProgress, context.scope, context.workspace, invalidateGeneration]);

  const loadSettingsForOpen = useCallback(async (seq: number) => {
    setSettingsError(null);
    setSettingsLoading(true);
    setPhase("idle");
    try {
      const view = await aiApi().getAiSettings();
      if (seq !== openSeq.current || !mounted.current) return;
      setSettings(view);
      setSettingsLoading(false);
      const profile = view.profiles.find((p) => p.id === view.activeProfileId) ?? null;
      if (!profile) {
        setPhase("needsConfig");
        return;
      }
      const blocked = blockerReason();
      if (blocked) {
        setError(blocked);
        setPhase("blocked");
        return;
      }
      await startGeneration(view, profile);
    } catch (err) {
      if (seq !== openSeq.current || !mounted.current) return;
      setSettingsLoading(false);
      const message = errorMessage(err) || "无法读取 AI 设置。";
      setSettingsError(message);
      setError(message);
      setPhase("error");
    }
  }, [blockerReason, clearDraft, invalidateGeneration, open, startGeneration]);

  const openAssistant = useCallback(async () => {
    if (open) {
      openSeq.current += 1;
      invalidateGeneration();
      setOpen(false);
      setPlanOpen(false);
      clearDraft();
      setPhase("idle");
      return;
    }
    const seq = ++openSeq.current;
    invalidateGeneration();
    clearDraft();
    setPlanOpen(false);
    setOpen(true);
    await loadSettingsForOpen(seq);
  }, [clearDraft, invalidateGeneration, loadSettingsForOpen, open]);

  const stopGeneration = () => {
    invalidateGeneration();
    clearDraft();
    setPhase("idle");
    setNotice("已停止生成，草稿已丢弃，表单内容没有变化。");
  };

  const retry = () => {
    if (!settings) return;
    void startGeneration(settings, activeProfile);
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      openSeq.current += 1;
      invalidateGeneration();
    };
  }, [invalidateGeneration]);

  useEffect(() => {
    if (contextKeyRef.current === contextKey) return;
    contextKeyRef.current = contextKey;
    openSeq.current += 1;
    resetEverything();
    setOpen(false);
    setSettingsOpen(false);
    setSettingsError(null);
    setSettingsLoading(false);
  }, [contextKey, resetEverything]);

  useEffect(() => {
    if (!disabled) return;
    openSeq.current += 1;
    invalidateGeneration();
    if (planOpenRef.current) return;
    setOpen(false);
    setSettingsOpen(false);
    clearDraft();
    setPhase("idle");
  }, [clearDraft, disabled, invalidateGeneration]);

  const place = useCallback(() => {
    const button = buttonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const width = Math.max(280, Math.min(380, viewportW - 16));
    let left = Math.min(Math.max(8, rect.right - width), Math.max(8, viewportW - width - 8));
    const measured = popoverRef.current?.offsetHeight ?? 350;
    const height = Math.min(measured || 350, viewportH - 16);
    let top = rect.bottom + 6;
    if (top + height > viewportH - 8) top = Math.max(8, rect.top - 6 - height);
    setPos((old) => (old.left === left && old.top === top && old.width === width ? old : { left, top, width }));
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    place();
    const onResize = () => place();
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && popoverRef.current) {
      observer = new ResizeObserver(onResize);
      observer.observe(popoverRef.current);
    }
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
      observer?.disconnect();
    };
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (settingsOpen || planOpen) return;
      const target = event.target as Node | null;
      if (!target) return;
      if (buttonRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      openSeq.current += 1;
      invalidateGeneration();
      setOpen(false);
      setPlanOpen(false);
      clearDraft();
      setPhase("idle");
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || settingsOpen || planOpen) return;
      // 浮层通过 portal 挂在 body 下，但 React 事件仍会沿组件树冒泡到命令面板。
      // 在捕获阶段消费 Escape，避免只关闭 AI 浮层时把整个命令面板也关掉。
      event.preventDefault();
      event.stopPropagation();
      openSeq.current += 1;
      invalidateGeneration();
      setOpen(false);
      setPlanOpen(false);
      clearDraft();
      setPhase("idle");
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [clearDraft, invalidateGeneration, open, planOpen, settingsOpen]);

  const openSettings = () => {
    if (settingsLoading) return;
    applyToken.current += 1;
    if (generating) {
      invalidateGeneration();
      clearDraft();
      setPhase("idle");
      setNotice("生成已停止，草稿已丢弃。可先调整设置再重新生成。");
    }
    setActionError(null);
    setSettingsOpen(true);
  };

  const handleProfileSelect = async (id: string) => {
    if (busy) return;
    setSelectingProfile(true);
    setActionError(null);
    try {
      const view = await aiApi().selectAiProfile(id);
      if (!mounted.current) return;
      setSettings(view);
      const profile = view.profiles.find((p) => p.id === view.activeProfileId) ?? null;
      const blocked = blockerReason();
      if (!profile) {
        clearDraft();
        setPhase("needsConfig");
      } else if (blocked) {
        clearDraft();
        setError(blocked);
        setPhase("blocked");
      } else {
        await startGeneration(view, profile);
      }
    } catch (err) {
      if (mounted.current) setActionError(errorMessage(err));
    } finally {
      if (mounted.current) setSelectingProfile(false);
    }
  };

  const handleSettingsChange = (view: AiSettingsView) => {
    setSettings(view);
    invalidateGeneration();
    clearDraft();
    const profile = view.profiles.find((p) => p.id === view.activeProfileId) ?? null;
    const blocked = blockerReason();
    if (!profile) setPhase("needsConfig");
    else if (blocked) { setError(blocked); setPhase("blocked"); }
    else { setPhase("idle"); setNotice("AI 设置已更新，点击「生成提交计划」使用新设置。"); }
  };

  const handleProfileSaved = async (view: AiSettingsView, isNew: boolean) => {
    setSettingsOpen(false);
    let next = view;
    if (isNew) {
      const known = new Set((settings?.profiles ?? []).map((profile) => profile.id));
      const created = view.profiles.find((profile) => !known.has(profile.id));
      if (created && view.activeProfileId !== created.id) {
        try {
          next = await aiApi().selectAiProfile(created.id);
        } catch (err) {
          if (!mounted.current) return;
          setSettings(view);
          setPhase("error");
          setError(`服务已保存，但无法切换为当前服务：${errorMessage(err)}`);
          return;
        }
      }
    }
    if (!mounted.current) return;
    setSettings(next);
    invalidateGeneration();
    clearDraft();
    await startGeneration(next, next.profiles.find((p) => p.id === next.activeProfileId) ?? null);
  };

  const applySingle = async (draft: AiCommitDraft) => {
    if (!result || applying || busy) return;
    setActionError(null);
    setApplying(true);
    const token = ++applyToken.current;
    const openAtClick = openSeq.current;
    try {
      const fresh = await aiApi().verifyAiContext({ workspace: context.workspace, scope: context.scope, amend: context.amend, fingerprint: result.fingerprint });
      if (!mounted.current || token !== applyToken.current || openAtClick !== openSeq.current) return;
      if (!fresh) {
        setPhase("stale");
        setError("改动已变化，生成结果已过期，未填入表单。请重新生成。");
        setConfirmOverwrite(false);
        return;
      }
      const needsConfirm = draftNeedsConfirmation(draft, currentFields, touched);
      if (needsConfirm && !confirmOverwrite) {
        setConfirmOverwrite(true);
        return;
      }
      onApplyDraft(draft);
      openSeq.current += 1;
      invalidateGeneration();
      setOpen(false);
      setPlanOpen(false);
      clearDraft();
      setPhase("idle");
    } catch (err) {
      if (mounted.current) setActionError(errorMessage(err) || "无法填入表单，请稍后重试。");
    } finally {
      if (mounted.current) setApplying(false);
    }
  };

  const closePopover = () => {
    openSeq.current += 1;
    invalidateGeneration();
    setOpen(false);
    setPlanOpen(false);
    clearDraft();
    setPhase("idle");
  };

  const regenerate = () => {
    if (!settings) return;
    setPlanOpen(false);
    void startGeneration(settings, activeProfile);
  };

  const plan = result && result.commits.length > 1 ? result : null;
  const pathById = new Map<number, string>((result?.units ?? []).map((u: AiUnitView) => [u.id, u.path]));

  const button = (
    <button
      ref={buttonRef}
      type="button"
      className="inline-flex h-[28px] shrink-0 items-center gap-1 rounded-lg border border-[#4a7f64]/45 bg-[#233a2f] px-2 text-[11px] font-medium text-[#b5dfc5] transition-colors hover:border-[#5d9e7b]/60 hover:bg-[#2a4939] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#7db696] disabled:cursor-default disabled:opacity-45"
      aria-label="AI 提交助手"
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={disabled}
      title={disabled ? "提交进行中，暂不能使用 AI 提交助手" : "AI 生成提交信息"}
      onClick={() => void openAssistant()}
    >
      {generating ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} strokeWidth={2} />}
      <span>AI</span>
    </button>
  );

  const modalSettings = settingsOpen && settings ? (
    <AiSettingsDialog
      settings={settings}
      onClose={() => setSettingsOpen(false)}
      onSettingsChange={handleSettingsChange}
      onProfileSaved={handleProfileSaved}
    />
  ) : null;

  const dialog = planOpen && plan && settings ? (
    <CommitPlanDialog
      plan={plan}
      workspace={context.workspace}
      scope={context.scope}
      amend={context.amend}
      noVerify={noVerify}
      allowedTypes={allowedTypes}
      onClose={() => setPlanOpen(false)}
      onRegenerate={regenerate}
      onCommitted={async () => {
        try {
          await context.onPlanCommitted?.();
        } finally {
          if (mounted.current) {
            openSeq.current += 1;
            setPlanOpen(false);
            setOpen(false);
            clearDraft();
            setPhase("idle");
          }
        }
      }}
    />
  ) : null;

  return (
    <>
      {button}
      {open && !disabled && createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="AI 提交助手"
          className="fixed z-[80] flex max-h-[min(70vh,540px)] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#1d2227] text-[#d4d9df] shadow-[0_18px_52px_rgba(0,0,0,0.62)]"
          style={{ left: pos.left, top: pos.top, width: pos.width }}
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.07] px-3 py-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#3f8f68]/18 text-[#9bd3b4]"><Sparkles size={13} /></span>
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold text-[#f0f4f7]">AI 提交助手</div>
              <div className="text-[10px] text-[#85919d]">按改动内聚性生成 · 仅填入或审阅后才会提交</div>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
              <button type="button" aria-label="AI 设置" title="AI 设置与生成规则" disabled={settingsLoading} className="rounded-lg p-1.5 text-[#9ba4af] transition-colors hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40" onClick={openSettings}>
                <Settings size={13.5} />
              </button>
              <button type="button" aria-label="关闭 AI 提交助手" title="关闭并取消生成" className="rounded-lg p-1.5 text-[#9ba4af] transition-colors hover:bg-white/10 hover:text-white" onClick={() => { if (generating) stopGeneration(); closePopover(); }}>
                <X size={14} />
              </button>
            </div>
          </div>

          {settings && settings.profiles.length > 0 && (
            <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.06] px-3 py-2">
              <span className="shrink-0 text-[10.5px] text-[#8e99a5]">AI 服务</span>
              <div className="relative min-w-0 flex-1">
                <select
                  aria-label="选择 AI 服务"
                  className="w-full cursor-pointer appearance-none truncate rounded-lg border border-white/10 bg-[#283038] px-2 py-1 pr-6 text-[11px] text-[#d9e0e7] outline-none focus:border-[#5ba47d] disabled:cursor-default disabled:opacity-55"
                  value={settings.activeProfileId ?? ""}
                  disabled={generating || applying || selectingProfile}
                  title={generating ? "生成中不能切换服务" : "切换 AI 服务；已生成的草稿会被清除"}
                  onChange={(event) => { if (event.target.value) void handleProfileSelect(event.target.value); }}
                >
                  {settings.profiles.map((profile) => <option key={profile.id} value={profile.id} className="bg-[#24292f]">{profile.name} · {profile.model}</option>)}
                </select>
                <ChevronDown size={12} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[#8e99a5]" />
              </div>
              {selectingProfile && <Loader2 size={12} className="shrink-0 animate-spin text-[#8e99a5]" />}
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
            {settingsLoading ? (
              <div role="status" className="flex items-center gap-2 py-6 text-[11.5px] text-[#aeb9c5]"><Loader2 size={14} className="animate-spin" /> 正在读取 AI 设置…</div>
            ) : settingsError ? (
              <div role="alert" className="rounded-xl border border-[#c74e39]/30 bg-[#c74e39]/10 p-3 text-[11.5px] leading-relaxed text-[#f4aa9d]">
                <div>无法读取 AI 设置：{settingsError}</div>
                <div className="mt-2 flex gap-2">
                  <button type="button" className="rounded-lg bg-white/10 px-2 py-1 text-[#e2e8ee] hover:bg-white/15" onClick={() => { void loadSettingsForOpen(++openSeq.current); }}>重试</button>
                </div>
              </div>
            ) : phase === "needsConfig" ? (
              <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3">
                <div className="text-[12px] font-medium text-[#e7edf2]">尚未配置 AI 服务</div>
                <p className="mb-0 mt-1.5 text-[11.5px] leading-relaxed text-[#9ba7b3]">添加一个 OpenAI 兼容的 Chat Completions 服务后，即可根据本次提交的改动生成一条或多条提交信息。没有改动时也可以先完成配置。</p>
                <button type="button" className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#3f8f68] px-3 py-1.5 text-[11.5px] font-medium text-white transition-colors hover:bg-[#357a59]" onClick={openSettings}>
                  <Settings size={12.5} /> 配置 AI 服务
                </button>
              </div>
            ) : phase === "blocked" ? (
              <div className="rounded-xl border border-[#d7ba7d]/20 bg-[#d7ba7d]/[0.07] p-3">
                <div role="status" className="flex items-start gap-2 text-[11.5px] leading-relaxed text-[#e7cfa7]"><AlertTriangle size={14} className="mt-0.5 shrink-0" /> <span>{error || blockerReason()}</span></div>
                <button type="button" className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-white/5 px-2.5 py-1.5 text-[11px] text-[#d4d9df] transition-colors hover:bg-white/10" onClick={openSettings}>AI 设置与生成规则</button>
              </div>
            ) : (phase === "starting" || phase === "generating") ? (
              <>
                <div role="status" className="mb-2.5 flex items-center gap-2 text-[11.5px] text-[#b9c6d3]">
                  <Loader2 size={13} className="shrink-0 animate-spin text-[#8fc9aa]" />
                  <span className="min-w-0 flex-1">{progressText(progress)}{(progress?.total ?? commitCount) > 1 ? " · 逐条生成，全部完成前不会填入或提交" : ""}</span>
                  <button type="button" onClick={stopGeneration} className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-[#d7dee5] transition-colors hover:bg-white/10">
                    <Square size={10} fill="currentColor" /> 停止
                  </button>
                </div>
                <StreamingPreview blocks={streams} activeIndex={progress?.index} total={progress?.total ?? commitCount} />
                <p className="mb-0 mt-2 text-[10.5px] leading-relaxed text-[#7f8995]">生成中只显示草稿，不会改动下方表单。停止、关闭或切换范围会取消请求并丢弃草稿。</p>
              </>
            ) : phase === "error" ? (
              <>
                <div role="alert" className="rounded-xl border border-[#c74e39]/30 bg-[#c74e39]/10 p-3 text-[11.5px] leading-relaxed text-[#f4aa9d]">
                  <div className="mb-1 flex items-center gap-1.5 font-medium text-[#f7c2b8]"><AlertTriangle size={13} /> 生成失败，表单没有变化</div>
                  <div className="whitespace-pre-wrap break-words">{error || "AI 服务没有返回可用结果，请重试。"}</div>
                </div>
                {Object.keys(streams).length > 0 && (
                  <div className="mt-2.5">
                    <div className="mb-1 text-[10.5px] text-[#8e99a5]">未完成内容（仅供参考，不能填入）</div>
                    <StreamingPreview blocks={streams} activeIndex={progress?.index} total={progress?.total ?? commitCount} />
                  </div>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button type="button" onClick={retry} className="inline-flex items-center gap-1.5 rounded-lg bg-[#3f8f68] px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#357a59]"><RefreshCw size={12.5} /> 重试</button>
                  <button type="button" onClick={openSettings} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11.5px] text-[#d4d9df] hover:bg-white/10"><Settings size={12.5} /> 检查 AI 设置</button>
                </div>
              </>
            ) : phase === "stale" ? (
              <>
                <div role="alert" className="rounded-xl border border-[#d7ba7d]/30 bg-[#d7ba7d]/10 p-3 text-[11.5px] leading-relaxed text-[#eccf9f]">
                  <div className="flex items-start gap-1.5"><AlertTriangle size={14} className="mt-0.5 shrink-0" /><span>{error || "改动已变化，生成结果已过期。"} 未改动任何表单字段，只能重新生成。</span></div>
                </div>
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={retry} className="inline-flex items-center gap-1.5 rounded-lg bg-[#3f8f68] px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#357a59]"><RefreshCw size={12.5} /> 重新生成</button>
                </div>
              </>
            ) : phase === "ready" && result ? (
              result.commits.length === 1 ? (
                <>
                  <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-[#99d3b2]"><Check size={13} /> 生成完成 · 请确认后填入</div>
                  <div className="max-h-[220px] overflow-y-auto rounded-xl border border-white/[0.08] bg-[#14171b] p-3">
                    <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[11.5px] leading-[1.7] text-[#dbe3ea]">{buildDraftMessage(result.commits[0])}</pre>
                  </div>
                  <div className="mt-2 text-[10.5px] leading-relaxed text-[#7f8995]">
                    将填入：类型 <span className="text-[#aebbc7]">{result.commits[0].type || "（保持）"}</span>、模块 <span className="text-[#aebbc7]">{result.commits[0].scope || "（留空）"}</span>、消息{result.commits[0].body.trim() ? "、详细说明" : ""}{result.commits[0].breaking.trim() ? "、破坏性更新" : ""}。不会改写 ISSUE，也不会自动提交。
                    <FilesForCommit commit={result.commits[0]} pathById={new Map(result.units.map((u) => [u.id, u.path]))} />
                  </div>
                  {confirmOverwrite && (
                    <div role="alert" className="mt-2.5 rounded-xl border border-[#d7ba7d]/25 bg-[#d7ba7d]/10 p-2.5 text-[11px] leading-relaxed text-[#e8cfa7]">
                      <div>将覆盖你已手动填写或修改的部分字段；类型/模块若未改过会采用 AI 建议。确认后才写入表单。</div>
                      <div className="mt-2 flex gap-2">
                        <button type="button" disabled={applying} className="rounded-lg bg-[#3f8f68] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#357a59] disabled:opacity-50" onClick={() => void applySingle(result.commits[0])}>{applying ? "正在填入…" : "确认填入"}</button>
                        <button type="button" disabled={applying} className="rounded-lg bg-white/5 px-2.5 py-1 text-[11px] text-[#d4d9df] hover:bg-white/10" onClick={() => setConfirmOverwrite(false)}>取消，不改表单</button>
                      </div>
                    </div>
                  )}
                  {actionError && <div role="alert" className="mt-2 text-[11px] text-[#f4aa9d]">{actionError}</div>}
                  {!confirmOverwrite && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button type="button" disabled={applying} onClick={() => void applySingle(result.commits[0])} className="inline-flex items-center gap-1.5 rounded-lg bg-[#3f8f68] px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#357a59] disabled:opacity-50">
                        {applying ? <Loader2 size={12.5} className="animate-spin" /> : <ArrowRight size={12.5} />}{applying ? "正在核对改动…" : "填入表单"}
                      </button>
                      <button type="button" disabled={applying} onClick={retry} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11.5px] text-[#d4d9df] hover:bg-white/10 disabled:opacity-50"><RefreshCw size={12.5} /> 重新生成</button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-[#99d3b2]"><Check size={13} /> 已生成 {result.commits.length} 个提交的拆组计划</div>
                  <div className="flex flex-col gap-2">
                    {result.commits.map((commit, index) => (
                      <div key={index} className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-2.5">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-[#3f8f68]/20 px-1.5 text-[10px] font-semibold text-[#8fd0ab]">#{index + 1}</span>
                          <span className="min-w-0 flex-1 truncate text-[10.5px] text-[#8e99a5]">本组负责 {commit.unitIds.length} 个文件</span>
                        </div>
                        <pre className="m-0 mt-1.5 max-h-[112px] overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-[1.65] text-[#d8e1e9]">{buildDraftMessage(commit)}</pre>
                        <FilesForCommit commit={commit} pathById={pathById} />
                      </div>
                    ))}
                  </div>
                  <p className="mb-0 mt-2 text-[10.5px] leading-relaxed text-[#7f8995]">拆成多少提交由 AI 决定，不能在此调整数量、顺序或分组。打开审阅弹窗后可以编辑每条消息，并一并确认执行。</p>
                  {actionError && <div role="alert" className="mt-2 text-[11px] text-[#f4aa9d]">{actionError}</div>}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" disabled={applying} onClick={async () => {
                      if (!result || applying) return;
                      setApplying(true); setActionError(null);
                      const token = ++applyToken.current;
                      const openAtClick = openSeq.current;
                      try {
                        const fresh = await aiApi().verifyAiContext({ workspace: context.workspace, scope: context.scope, amend: context.amend, fingerprint: result.fingerprint });
                        if (!mounted.current || token !== applyToken.current || openAtClick !== openSeq.current) return;
                        if (!fresh) { setPhase("stale"); setError("改动已变化，生成结果已过期，未打开提交计划。请重新生成。"); return; }
                        setPlanOpen(true);
                      } catch (err) {
                        if (mounted.current) setActionError(errorMessage(err) || "无法核对改动，请重试。");
                      } finally { if (mounted.current) setApplying(false); }
                    }} className="inline-flex items-center gap-1.5 rounded-lg bg-[#3f8f68] px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#357a59] disabled:opacity-50">
                      {applying ? <Loader2 size={12.5} className="animate-spin" /> : <ArrowRight size={12.5} />}{applying ? "正在核对改动…" : "审阅并执行"}
                    </button>
                    <button type="button" disabled={applying} onClick={retry} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11.5px] text-[#d4d9df] hover:bg-white/10 disabled:opacity-50"><RefreshCw size={12.5} /> 重新生成</button>
                  </div>
                </>
              )
            ) : (
              <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3">
                <div role="status" className="text-[11.5px] leading-relaxed text-[#aeb9c5]">{notice || "点击下方按钮，让 AI 根据本次改动生成提交计划。"}</div>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={retry} className="inline-flex items-center gap-1.5 rounded-lg bg-[#3f8f68] px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#357a59] disabled:opacity-50"><Sparkles size={12.5} /> 生成提交计划</button>
                  <button type="button" onClick={openSettings} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11.5px] text-[#d4d9df] hover:bg-white/10"><Settings size={12.5} /> AI 设置</button>
                </div>
              </div>
            )}
          </div>
          <div className="shrink-0 border-t border-white/[0.06] px-3 py-1.5 text-[10px] leading-relaxed text-[#75818d]">点击生成会把本次选定改动的差异发送给当前服务。拆组数量与总长度由 AI 按改动决定。</div>
        </div>,
        document.body,
      )}
      {modalSettings}
      {dialog}
    </>
  );
}
