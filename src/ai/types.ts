/** AI 提交信息生成的共享类型；Rust DTO 使用 camelCase 序列化对齐。 */

export type AiKeyStorage = "keychain" | "memory" | "none";

/** 系统设置中展示的非敏感服务信息；密钥永远不会回传给前端。 */
export interface AiProfileView {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  /** 模型可用上下文窗口（token），用于请求预算，不是字符上限。 */
  contextWindowTokens: number;
  /** 单次回答最多生成的 token 数，不是总生成限制。 */
  maxOutputTokens: number;
  hasApiKey: boolean;
  keyStorage: AiKeyStorage;
}

export interface AiSettingsView {
  profiles: AiProfileView[];
  activeProfileId: string | null;
  rules: string;
  defaultRules: string;
}

/** id 为空表示新增；修改时提供已有 id。apiKey 留空且不 clearApiKey 表示保持原密钥。 */
export interface AiSaveProfileInput {
  id?: string | null;
  name: string;
  baseUrl: string;
  model: string;
  contextWindowTokens: number;
  maxOutputTokens: number;
  apiKey?: string;
  clearApiKey?: boolean;
}

/** 只读取当前暂存区生成一条提交信息；当前服务由后端配置决定。 */
export interface AiGenerateCommitRequest {
  requestId: string;
  workspace: string;
  allowedTypes: string[];
}

export interface AiCommitDraft {
  type: string;
  scope: string;
  subject: string;
  body: string;
  breaking: string;
}

export type AiGenerationPhase =
  | "collecting"
  | "analyzing"
  | "generating"
  | "validating"
  | "done";

export type AiGenerationEvent = {
  name: "progress";
  phase: AiGenerationPhase;
  message?: string;
};

export interface AiGenerationResult {
  fingerprint: string;
  draft: AiCommitDraft;
}

export interface AiVerifyStagedArgs {
  workspace: string;
  fingerprint: string;
}
