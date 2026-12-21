/** AI 能力的前端调用面。只做类型收敛，真正的 IPC 方法在 src/api.ts 的 api 单例上。 */
import { api } from "../api";
import type {
  AiContextVerifyArgs,
  AiPlanEvent,
  AiPlanRequest,
  AiPlanResult,
  AiSaveProfileInput,
  AiSettingsView,
  CommitPlanProgress,
  CommitPlanRequest,
  CommitPlanResult,
} from "./types";

export interface AiApi {
  getAiSettings(): Promise<AiSettingsView>;
  saveAiProfile(input: AiSaveProfileInput): Promise<AiSettingsView>;
  deleteAiProfile(id: string): Promise<AiSettingsView>;
  selectAiProfile(id: string): Promise<AiSettingsView>;
  saveAiRules(rules: string): Promise<AiSettingsView>;
  generateAiPlan(request: AiPlanRequest, onEvent: (event: AiPlanEvent) => void): Promise<AiPlanResult>;
  cancelAiPlan(requestId: string): Promise<void>;
  verifyAiContext(args: AiContextVerifyArgs): Promise<boolean>;
  commitPlan(
    args: { workspace: string; request: CommitPlanRequest },
    onEvent: (event: CommitPlanProgress) => void,
  ): Promise<CommitPlanResult>;
}

/** api 单例由主集成层扩展；接口缺失时给出可读错误而不是 undefined 调用。 */
export function aiApi(): AiApi {
  return api as unknown as AiApi;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || "未知错误";
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message?: unknown }).message ?? "未知错误");
  }
  return String(error ?? "未知错误");
}
