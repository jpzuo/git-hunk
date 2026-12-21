/** AI 能力的前端调用面；实际 IPC 方法在 src/api.ts 的 api 单例上。 */
import { api } from "../api";
import type {
  AiGenerateCommitRequest,
  AiGenerationEvent,
  AiGenerationResult,
  AiSaveProfileInput,
  AiSettingsView,
  AiVerifyStagedArgs,
} from "./types";

export interface AiApi {
  getAiSettings(): Promise<AiSettingsView>;
  saveAiProfile(input: AiSaveProfileInput): Promise<AiSettingsView>;
  deleteAiProfile(id: string): Promise<AiSettingsView>;
  selectAiProfile(id: string): Promise<AiSettingsView>;
  saveAiRules(rules: string): Promise<AiSettingsView>;
  generateAiCommit(
    request: AiGenerateCommitRequest,
    onEvent: (event: AiGenerationEvent) => void,
  ): Promise<AiGenerationResult>;
  cancelAiGeneration(requestId: string): Promise<void>;
  verifyAiStaged(args: AiVerifyStagedArgs): Promise<boolean>;
}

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
