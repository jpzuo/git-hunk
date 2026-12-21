// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiCommitAssistant } from "../../components/AiCommitAssistant";
import type { AiPlanResult, AiProfileView, AiSettingsView } from "../types";

const mocks = vi.hoisted(() => ({ api: null as Record<string, ReturnType<typeof vi.fn>> | null }));
vi.mock("../api", () => ({
  aiApi: () => mocks.api,
  errorMessage: (error: unknown) => error instanceof Error ? error.message : String(error),
}));

const profile: AiProfileView = {
  id: "p1",
  name: "测试服务",
  baseUrl: "https://example.test/v1",
  model: "test-model",
  contextWindowTokens: 32768,
  maxOutputTokens: 4096,
  hasApiKey: false,
  keyStorage: "none",
};
const settings: AiSettingsView = { profiles: [profile], activeProfileId: "p1", rules: "使用中文", defaultRules: "默认规则" };
const result: AiPlanResult = {
  fingerprint: "fp-1",
  units: [{ id: 1, path: "src/a.ts" }],
  commits: [{ unitIds: [1], type: "fix", scope: "ai", subject: "修复提交助手", body: "调整状态处理。", breaking: "" }],
};

let host: HTMLDivElement;
let root: Root;
const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.api = {
    getAiSettings: vi.fn(async () => settings),
    saveAiProfile: vi.fn(),
    deleteAiProfile: vi.fn(),
    selectAiProfile: vi.fn(),
    saveAiRules: vi.fn(),
    generateAiPlan: vi.fn(async (_request, onEvent) => {
      onEvent({ name: "progress", phase: "collecting", message: "正在读取改动…" });
      onEvent({ name: "commit_started", index: 0, total: 1 });
      onEvent({ name: "delta", index: 0, text: "fix(ai): 修复提交助手" });
      onEvent({ name: "commit_ready", index: 0, total: 1 });
      return result;
    }),
    cancelAiPlan: vi.fn(async () => {}),
    verifyAiContext: vi.fn(async () => true),
    commitPlan: vi.fn(),
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe("AiCommitAssistant", () => {
  it("打开后自动生成，预览后核对上下文并填入，不改写其它内容", async () => {
    const apply = vi.fn();
    const context = { workspace: "/repo", scope: "staged" as const, amend: false };
    await act(async () => {
      root.render(
        <AiCommitAssistant
          context={context}
          stagedCount={1}
          hasConflicts={false}
          allowedTypes={["fix", "feat"]}
          currentFields={{ type: "feat", scope: "", subject: "", body: "", breaking: "" }}
          touched={new Set()}
          onApplyDraft={apply}
        />,
      );
    });
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="AI 提交助手"]')!;
    expect(button.textContent).not.toContain("AI");
    expect(button.querySelector("svg")).toBeTruthy();
    await act(async () => button.click());
    await flush();

    const generate = mocks.api!.generateAiPlan;
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0]).toMatchObject({
      workspace: "/repo", scope: "staged", amend: false, singleOnly: false, allowedTypes: ["fix", "feat"], profileId: "p1",
    });
    expect(document.body.textContent).toContain("生成完成");
    expect(document.body.textContent).toContain("fix(ai): 修复提交助手");

    const applyButton = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes("填入表单"));
    expect(applyButton).toBeTruthy();
    await act(async () => applyButton!.click());
    await flush();

    expect(mocks.api!.verifyAiContext).toHaveBeenCalledWith({ workspace: "/repo", scope: "staged", amend: false, fingerprint: "fp-1" });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0][0]).toMatchObject({ type: "fix", scope: "ai", subject: "修复提交助手", body: "调整状态处理。", breaking: "" });
  });

  it("停止会取消请求并丢弃草稿，不调用填入", async () => {
    let rejectPlan: (reason?: unknown) => void = () => {};
    mocks.api!.generateAiPlan = vi.fn((_request, onEvent) => new Promise((_resolve, reject) => {
      rejectPlan = reject;
      onEvent({ name: "commit_started", index: 0, total: 1 });
      onEvent({ name: "delta", index: 0, text: "未完成" });
    }));
    const apply = vi.fn();
    await act(async () => {
      root.render(
        <AiCommitAssistant
          context={{ workspace: "/repo", scope: "staged", amend: false }}
          stagedCount={1}
          hasConflicts={false}
          allowedTypes={["feat"]}
          currentFields={{ type: "feat", scope: "", subject: "", body: "", breaking: "" }}
          touched={new Set()}
          onApplyDraft={apply}
        />,
      );
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="AI 提交助手"]')!.click());
    await flush();
    expect(document.body.textContent).toContain("未完成");
    const stop = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === "停止");
    await act(async () => stop!.click());
    await flush();
    expect(mocks.api!.cancelAiPlan).toHaveBeenCalledTimes(1);
    await act(async () => rejectPlan(new Error("取消")));
    await flush();
    expect(apply).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("草稿已丢弃");
    expect(document.body.textContent).not.toContain("未完成");
  });

  it("多提交计划先审阅，执行时逐条反馈进度，完成后才回调并关闭", async () => {
    const multi: AiPlanResult = {
      fingerprint: "fp-multi",
      units: [{ id: 1, path: "src/a.ts" }, { id: 2, path: "src/b.ts" }],
      commits: [
        { unitIds: [1], type: "feat", scope: "ai", subject: "第一步", body: "", breaking: "" },
        { unitIds: [2], type: "test", scope: "ai", subject: "补充测试", body: "覆盖拆分流程。", breaking: "" },
      ],
    };
    mocks.api!.generateAiPlan = vi.fn(async () => multi);
    mocks.api!.commitPlan = vi.fn(async (_args, onEvent) => {
      onEvent({ name: "phase", phase: "committing", message: "正在提交…", completed: 0, total: 2 });
      onEvent({ name: "commit_started", index: 0, total: 2, message: "feat(ai): 第一步" });
      onEvent({ name: "commit_done", index: 0, total: 2, oid: "a".repeat(40), summary: "feat(ai): 第一步" });
      onEvent({ name: "commit_started", index: 1, total: 2, message: "test(ai): 补充测试" });
      onEvent({ name: "commit_done", index: 1, total: 2, oid: "b".repeat(40), summary: "test(ai): 补充测试" });
      return { oids: ["a".repeat(40), "b".repeat(40)] };
    });
    const committed = vi.fn(async () => {});
    await act(async () => {
      root.render(
        <AiCommitAssistant
          context={{ workspace: "/repo", scope: "staged", amend: false, onPlanCommitted: committed }}
          stagedCount={2}
          hasConflicts={false}
          allowedTypes={["feat", "test"]}
          noVerify
          currentFields={{ type: "feat", scope: "", subject: "", body: "", breaking: "" }}
          touched={new Set()}
          onApplyDraft={() => {}}
        />,
      );
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="AI 提交助手"]')!.click());
    await flush();
    expect(document.body.textContent).toContain("已生成 2 个提交的拆组计划");
    const review = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes("审阅并执行"));
    await act(async () => review!.click());
    await flush();
    expect(document.body.textContent).toContain("审阅提交计划");
    expect(document.body.textContent).toContain("src/a.ts");
    expect(document.body.textContent).toContain("src/b.ts");
    const execute = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes("确认并提交 2 个提交"));
    expect(execute).toBeTruthy();
    await act(async () => execute!.click());
    await flush(12);
    expect(mocks.api!.commitPlan).toHaveBeenCalledTimes(1);
    expect(mocks.api!.commitPlan.mock.calls[0][0]).toMatchObject({
      workspace: "/repo",
      request: { fingerprint: "fp-multi", scope: "staged", noVerify: true, commits: multi.commits },
    });
    expect(committed).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("审阅提交计划");
  });
});
