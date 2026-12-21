import { describe, expect, it } from "vitest";
import { buildDraftMessage } from "../message";
import type { AiCommitDraft } from "../types";

const draft: AiCommitDraft = {
  type: "feat",
  scope: "ai",
  subject: "增加提交信息生成",
  body: "根据暂存区改动生成一条提交信息。",
  breaking: "旧配置需要迁移。",
};

describe("AI 提交信息格式化", () => {
  it("与表单使用相同的 Conventional Commit 布局", () => {
    expect(buildDraftMessage(draft)).toBe(
      "feat(ai): 增加提交信息生成\n\n根据暂存区改动生成一条提交信息。\n\nBREAKING CHANGE: 旧配置需要迁移。",
    );
    expect(buildDraftMessage({ ...draft, scope: "  ", body: " ", breaking: "" })).toBe("feat: 增加提交信息生成");
    expect(buildDraftMessage({ ...draft, subject: "  " })).toBe("");
  });
});
