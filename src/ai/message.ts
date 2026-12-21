import type { AiCommitDraft } from "./types";

/** 与 ConventionalCommitForm.buildCommitMessage 一致的标准提交消息格式。 */
export function buildDraftMessage(
  draft: Pick<AiCommitDraft, "type" | "scope" | "subject" | "body" | "breaking">,
): string {
  const subject = draft.subject.trim();
  if (!subject) return "";
  const type = draft.type.trim() || "feat";
  const scope = draft.scope.trim();
  const parts = [scope ? `${type}(${scope}): ${subject}` : `${type}: ${subject}`];
  if (draft.body.trim()) parts.push("", draft.body.trim());
  if (draft.breaking.trim()) parts.push("", `BREAKING CHANGE: ${draft.breaking.trim()}`);
  return parts.join("\n");
}
