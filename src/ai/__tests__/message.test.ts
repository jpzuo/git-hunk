import { describe, expect, it } from "vitest";
import { buildDraftMessage, draftNeedsConfirmation, validatePlanResult } from "../message";
import type { AiPlanResult } from "../types";

const draft = {
  type: "feat",
  scope: "ai",
  subject: "生成提交计划",
  body: "说明改动",
  breaking: "旧配置不再生效",
};

describe("AI commit draft helpers", () => {
  it("builds the same conventional layout as the form", () => {
    expect(buildDraftMessage(draft)).toBe(
      "feat(ai): 生成提交计划\n\n说明改动\n\nBREAKING CHANGE: 旧配置不再生效",
    );
    expect(buildDraftMessage({ ...draft, scope: "", body: "", breaking: "" })).toBe(
      "feat: 生成提交计划",
    );
    expect(buildDraftMessage({ ...draft, subject: "   " })).toBe("");
  });

  it("only asks before overwriting touched or already filled text", () => {
    const empty = { type: "feat", scope: "", subject: "", body: "", breaking: "" };
    expect(draftNeedsConfirmation({ ...draft, scope: "", body: "", breaking: "" }, empty, new Set())).toBe(false);
    expect(draftNeedsConfirmation({ ...draft, scope: "", body: "", breaking: "" }, { ...empty, type: "fix" }, new Set(["type"]))).toBe(true);
    expect(draftNeedsConfirmation(draft, { ...empty, subject: "手写消息" }, new Set())).toBe(true);
  });

  it("rejects incomplete or duplicated plans before enabling execution", () => {
    const valid: AiPlanResult = {
      fingerprint: "abc",
      units: [{ id: 0, path: "a.ts" }, { id: 1, path: "b.ts" }],
      commits: [
        { unitIds: [0], ...draft },
        { unitIds: [1], ...draft, subject: "另一个提交" },
      ],
    };
    expect(validatePlanResult(valid)).toBeNull();
    expect(validatePlanResult({ ...valid, fingerprint: "" })).toContain("指纹");
    expect(validatePlanResult({ ...valid, commits: [] })).toContain("可用的提交");
    expect(validatePlanResult({ ...valid, commits: [{ unitIds: [0], ...draft }, { unitIds: [0, 1], ...draft }] })).toContain("多个提交");
    expect(validatePlanResult({ ...valid, commits: [{ unitIds: [0], ...draft }] })).toContain("没有归入");
  });
});
