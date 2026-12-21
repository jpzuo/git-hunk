import { useCallback, useEffect, useRef, useState } from "react";
import { aiApi, errorMessage } from "./api";
import type { AiCommitDraft, AiGenerationPhase, AiGenerationResult } from "./types";

export type AiCommitStatus =
  | "idle"
  | "preparing"
  | "generating"
  | "verifying"
  | "stopped"
  | "success"
  | "unconfigured"
  | "error";

export type AiCommitTone = "progress" | "info" | "success" | "error" | null;

interface Options {
  workspace: string;
  allowedTypes: string[];
  disabled?: boolean;
  onApplyDraft: (draft: AiCommitDraft) => void;
}

export interface AiCommitGeneration {
  /** 正在读取配置、请求模型或核对指纹；期间表单字段与提交按钮都应禁用。 */
  active: boolean;
  status: AiCommitStatus;
  message: string | null;
  tone: AiCommitTone;
  start: () => void;
  stop: () => void;
}

function newRequestId(): string {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* fall through */ }
  return `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function phaseMessage(phase: AiGenerationPhase): string {
  switch (phase) {
    case "collecting": return "正在读取暂存区的改动…";
    case "analyzing": return "正在分析改动内容…";
    case "generating": return "正在生成提交信息…";
    case "validating": return "正在检查生成结果…";
    case "done": return "正在完成生成…";
  }
}

function validateResult(result: AiGenerationResult | null | undefined, allowedTypes: string[]): string | null {
  if (!result || typeof result !== "object") return "AI 返回了空结果，表单未修改。请重试。";
  if (typeof result.fingerprint !== "string" || !result.fingerprint.trim()) {
    return "AI 结果缺少暂存区指纹，无法确认是否过期，表单未修改。请重试。";
  }
  const draft = result.draft;
  if (!draft || typeof draft !== "object") return "AI 没有返回可用的提交信息，表单未修改。请重试。";
  for (const field of ["type", "scope", "subject", "body", "breaking"] as const) {
    if (typeof draft[field] !== "string") return "AI 返回的提交信息格式不完整，表单未修改。请重试。";
  }
  if (!draft.subject.trim()) return "AI 返回的提交信息缺少消息，表单未修改。请重试。";
  if (!allowedTypes.includes(draft.type)) return "AI 返回了当前表单不支持的提交类型，表单未修改。请重试。";
  return null;
}

function toneFor(status: AiCommitStatus): AiCommitTone {
  if (status === "preparing" || status === "generating" || status === "verifying") return "progress";
  if (status === "success") return "success";
  if (status === "error") return "error";
  if (status === "stopped" || status === "unconfigured") return "info";
  return null;
}

/**
 * 单次提交信息生成的轻量状态机。
 * 只有“请求成功 + 暂存区指纹仍然一致”才会调用 onApplyDraft；取消、失败或过期从不改表单。
 */
export function useAiCommitGeneration({
  workspace,
  allowedTypes,
  disabled = false,
  onApplyDraft,
}: Options): AiCommitGeneration {
  const [status, setStatus] = useState<AiCommitStatus>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const mounted = useRef(true);
  const requestSeq = useRef(0);
  const activeRef = useRef(false);
  const activeRequestId = useRef<string | null>(null);
  const onApplyRef = useRef(onApplyDraft);
  onApplyRef.current = onApplyDraft;
  const allowedTypesRef = useRef(allowedTypes);
  allowedTypesRef.current = allowedTypes;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const cancelBackend = useCallback((requestId: string | null) => {
    if (!requestId) return;
    try {
      void aiApi().cancelAiGeneration(requestId).catch(() => { /* 请求可能已经结束 */ });
    } catch { /* 保持界面可恢复 */ }
  }, []);

  const cancelSilently = useCallback((clearNotice: boolean) => {
    requestSeq.current += 1;
    activeRef.current = false;
    const id = activeRequestId.current;
    activeRequestId.current = null;
    cancelBackend(id);
    if (clearNotice && mounted.current) {
      setStatus("idle");
      setMessage(null);
    }
  }, [cancelBackend]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestSeq.current += 1;
      activeRef.current = false;
      const id = activeRequestId.current;
      activeRequestId.current = null;
      cancelBackend(id);
    };
  }, [cancelBackend]);

  const previousWorkspace = useRef(workspace);
  useEffect(() => {
    if (previousWorkspace.current === workspace) return;
    previousWorkspace.current = workspace;
    cancelSilently(true);
  }, [cancelSilently, workspace]);

  useEffect(() => {
    if (!disabled) return;
    cancelSilently(true);
  }, [cancelSilently, disabled]);

  const start = useCallback(() => {
    if (activeRef.current || disabledRef.current) return;
    const seq = ++requestSeq.current;
    activeRef.current = true;
    setStatus("preparing");
    setMessage("正在检查 AI 配置…");
    const isCurrent = () => seq === requestSeq.current && mounted.current;

    void (async () => {
      try {
        const settings = await aiApi().getAiSettings();
        if (!isCurrent()) return;
        const profile = settings.profiles.find((item) => item.id === settings.activeProfileId) ?? null;
        if (!profile) {
          activeRef.current = false;
          setStatus("unconfigured");
          setMessage("尚未配置 AI 服务。请打开左下角「系统设置 → AI 提交」添加服务并设为当前使用。");
          return;
        }
        const requestId = newRequestId();
        activeRequestId.current = requestId;
        setStatus("generating");
        setMessage("正在读取暂存区的改动…");
        const result = await aiApi().generateAiCommit(
          { requestId, workspace, allowedTypes: allowedTypesRef.current },
          (event) => {
            if (!isCurrent()) return;
            const text = event.message?.trim() || phaseMessage(event.phase);
            setStatus("generating");
            setMessage(text);
          },
        );
        if (!isCurrent()) return;
        if (activeRequestId.current === requestId) activeRequestId.current = null;
        const invalid = validateResult(result, allowedTypesRef.current);
        if (invalid) {
          activeRef.current = false;
          setStatus("error");
          setMessage(invalid);
          return;
        }
        setStatus("verifying");
        setMessage("正在核对暂存区是否变化…");
        const fresh = await aiApi().verifyAiStaged({ workspace, fingerprint: result.fingerprint });
        if (!isCurrent()) return;
        if (!fresh) {
          activeRef.current = false;
          setStatus("error");
          setMessage("暂存区已变化，生成结果已过期，表单未修改。请重新生成。");
          return;
        }
        onApplyRef.current(result.draft);
        activeRef.current = false;
        setStatus("success");
        setMessage("已填入提交信息，请检查后手动提交。");
      } catch (error) {
        if (!isCurrent()) return;
        activeRef.current = false;
        activeRequestId.current = null;
        const text = errorMessage(error) || "生成失败，表单未修改。请重试。";
        if (/(尚未配置|未配置\s*AI|没有.*(?:AI\s*)?服务)/i.test(text)) {
          setStatus("unconfigured");
          setMessage("尚未配置 AI 服务。请打开左下角「系统设置 → AI 提交」添加服务并设为当前使用。");
        } else {
          setStatus("error");
          setMessage(text);
        }
      } finally {
        if (seq === requestSeq.current) activeRequestId.current = null;
      }
    })();
  }, [workspace]);

  const stop = useCallback(() => {
    if (!activeRef.current) return;
    requestSeq.current += 1;
    activeRef.current = false;
    const id = activeRequestId.current;
    activeRequestId.current = null;
    cancelBackend(id);
    if (!mounted.current) return;
    setStatus("stopped");
    setMessage("已停止生成，表单内容未改变。");
  }, [cancelBackend]);

  const active = status === "preparing" || status === "generating" || status === "verifying";
  return { active, status, message, tone: toneFor(status), start, stop };
}
