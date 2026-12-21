/**
 * AI 提交助手的共享类型。
 *
 * 所有索引均为 0-based；Rust 侧 DTO 使用 camelCase 序列化即可直接对齐。
 * 此文件只包含类型，不依赖 React 或 Tauri，便于后端契约和单元测试引用。
 */

export type AiChangeScope = "staged" | "all";
export type AiKeyStorage = "keychain" | "memory" | "none";

/** 设置在界面上展示的非敏感服务信息；密钥永远不会回传给前端。 */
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

export interface AiPlanRequest {
  requestId: string;
  workspace: string;
  scope: AiChangeScope;
  amend: boolean;
  /** 仅有一条提交可用（例如 amend）时为 true，后端只能返回一个提交。 */
  singleOnly: boolean;
  /** 当前表单允许的 Conventional Commit 类型值。 */
  allowedTypes: string[];
  profileId: string;
}

export type AiPlanPhase =
  | "collecting"
  | "thinking"
  | "generating"
  | "validating"
  | "done";

/** 生成阶段事件。索引 0-based；delta 文本是模型返回的原始提交信息文本。 */
export type AiPlanEvent =
  | { name: "progress"; phase: AiPlanPhase; message?: string; index?: number; total?: number }
  | { name: "commit_started"; index: number; total: number }
  | { name: "delta"; index: number; text: string }
  | { name: "commit_ready"; index: number; total: number; commit?: AiCommitDraft };

export interface AiUnitView {
  id: number;
  path: string;
  status?: string;
  additions?: number;
  deletions?: number;
}

export interface AiCommitDraft {
  /** 这一提交包含的变更单元 id，对应 AiPlanResult.units。 */
  unitIds: number[];
  type: string;
  scope: string;
  subject: string;
  body: string;
  breaking: string;
}

export interface AiPlanResult {
  fingerprint: string;
  units: AiUnitView[];
  commits: AiCommitDraft[];
}

export interface AiContextVerifyArgs {
  workspace: string;
  scope: AiChangeScope;
  amend: boolean;
  fingerprint: string;
}

/** 审阅弹窗把用户编辑后的消息和原计划指纹交给后端执行。 */
export interface CommitPlanRequest {
  fingerprint: string;
  scope: AiChangeScope;
  commits: AiCommitDraft[];
  noVerify: boolean;
}

export interface CommitPlanResult {
  /** 实际创建的提交 OID，顺序与请求中的 commits 一致。 */
  oids: string[];
}

/** 提交计划执行进度。phase 为主要阶段，commit_* 表示逐个提交的进度。 */
export type CommitPlanProgress =
  | {
      name: "phase";
      phase: "preparing" | "committing" | "rolling_back" | "done";
      message?: string;
      completed?: number;
      total?: number;
    }
  | { name: "commit_started"; index: number; total: number; message?: string }
  | { name: "commit_done"; index: number; total: number; oid: string; summary?: string };
