import type { AiCommitDraft, AiPlanResult } from "./types";

/** 与 ConventionalCommitForm.buildCommitMessage 一致的纯函数，避免组件和 AI 模块循环依赖。 */
export function buildDraftMessage(draft: Pick<AiCommitDraft, "type" | "scope" | "subject" | "body" | "breaking">): string {
  const subject = draft.subject.trim();
  if (!subject) return "";
  const type = draft.type.trim() || "feat";
  const scope = draft.scope.trim();
  const parts = [scope ? `${type}(${scope}): ${subject}` : `${type}: ${subject}`];
  if (draft.body.trim()) parts.push("", draft.body.trim());
  if (draft.breaking.trim()) parts.push("", `BREAKING CHANGE: ${draft.breaking.trim()}`);
  return parts.join("\n");
}

export interface DraftFieldValues {
  type: string;
  scope: string;
  subject: string;
  body: string;
  breaking: string;
}

export type DraftEditableField = keyof DraftFieldValues;

/**
 * 判断程序性填入前是否需要用户确认。
 * - 手填过的字段（包括从命令面板草稿恢复的消息）只要会变化就确认；
 * - 未手改的默认类型/分支模块可以直接替换。
 */
export function draftNeedsConfirmation(
  draft: Pick<AiCommitDraft, DraftEditableField>,
  current: DraftFieldValues,
  touched: ReadonlySet<DraftEditableField>,
): boolean {
  const textFields: DraftEditableField[] = ["subject", "body", "breaking"];
  const allFields: DraftEditableField[] = ["type", "scope", "subject", "body", "breaking"];
  return allFields.some((field) => {
    if (draft[field] === current[field]) return false;
    if (textFields.includes(field) && current[field].trim() !== "") return true;
    return touched.has(field);
  });
}

export function validatePlanResult(result: AiPlanResult | null | undefined): string | null {
  if (!result || !result.fingerprint) return "生成结果缺少改动指纹，请重新生成。";
  if (!Array.isArray(result.commits) || result.commits.length === 0) return "AI 没有生成可用的提交信息，请重新生成。";
  if (!Array.isArray(result.units)) return "生成结果缺少文件分组，请重新生成。";
  const unitIds = new Set(result.units.map((unit) => unit.id));
  const seen = new Set<number>();
  for (const [index, commit] of result.commits.entries()) {
    if (!commit.subject?.trim()) return `第 ${index + 1} 条提交缺少消息，无法应用。`;
    if (!Array.isArray(commit.unitIds) || commit.unitIds.length === 0) return `第 ${index + 1} 条提交没有关联文件，无法应用。`;
    for (const id of commit.unitIds) {
      if (!unitIds.has(id)) return `第 ${index + 1} 条提交引用了不存在的变更单元（${id}）。`;
      if (seen.has(id)) return "同一个文件被分到了多个提交，计划无效，请重新生成。";
      seen.add(id);
    }
  }
  if (result.units.length > 0 && seen.size !== result.units.length) {
    return "部分文件没有归入任何提交，计划无效，请重新生成。";
  }
  return null;
}

/** 判断后端错误是否意味着计划已过期，界面据此禁用重试并提供重新生成。 */
export function isStalePlanError(message: string): boolean {
  return /(过期|已变化|发生变化|指纹|fingerprint|stale|changed since)/i.test(message);
}

/** 仅当后端明确表示自动回滚也失败时禁用重试，避免重复创建提交。 */
export function isRollbackFailure(message: string): boolean {
  return /回滚.{0,12}(失败|未完成|异常)|rollback.{0,12}fail/i.test(message);
}
