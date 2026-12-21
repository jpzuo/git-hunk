// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConventionalCommitForm } from "../../components/ConventionalCommitForm";
import type { AiGenerationEvent, AiGenerationResult, AiProfileView, AiSettingsView } from "../types";

const mocks = vi.hoisted(() => ({ api: null as Record<string, ReturnType<typeof vi.fn>> | null }));
vi.mock("../api", () => ({
  aiApi: () => mocks.api,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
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
const configured: AiSettingsView = { profiles: [profile], activeProfileId: "p1", rules: "使用中文", defaultRules: "默认规则" };
const generated: AiGenerationResult = {
  fingerprint: "fp-1",
  draft: {
    type: "fix",
    scope: "ai",
    subject: "修复提交信息生成",
    body: "只在核对暂存区后回填一条消息。",
    breaking: "旧的生成命令不再兼容。",
  },
};

let host: HTMLDivElement;
let root: Root;
let releaseGeneration: ((value: AiGenerationResult) => void) | null;
let emitProgress: ((event: AiGenerationEvent) => void) | null;

const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};

function makeApi() {
  return {
    getAiSettings: vi.fn(async () => configured),
    saveAiProfile: vi.fn(async () => configured),
    deleteAiProfile: vi.fn(async () => configured),
    selectAiProfile: vi.fn(async () => configured),
    saveAiRules: vi.fn(async () => configured),
    generateAiCommit: vi.fn((_request: unknown, onEvent: (event: AiGenerationEvent) => void) => new Promise<AiGenerationResult>((resolve) => {
      releaseGeneration = resolve;
      emitProgress = onEvent;
    })),
    cancelAiGeneration: vi.fn(async () => {}),
    verifyAiStaged: vi.fn(async () => true),
  };
}

function setControlValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

const field = (placeholderPart: string) => host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[placeholder*="${placeholderPart}"]`)!;
const aiButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="AI 生成提交信息"]')!;
const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("button")];
const buttonByText = (text: string) => buttons().find((button) => button.textContent?.includes(text));
const statusText = () => host.querySelector('[role="status"]')?.textContent ?? "";

async function renderForm(overrides: Record<string, unknown> = {}) {
  const props = {
    noVerify: false,
    onNoVerifyChange: vi.fn(),
    initialMessage: "",
    onMessageChange: vi.fn(),
    branch: "main",
    stagedCount: 1,
    hasConflicts: false,
    aiContext: { workspace: "/repo" },
    onCommit: vi.fn(),
    onCommitAndPush: vi.fn(),
    ...overrides,
  };
  await act(async () => { root.render(<ConventionalCommitForm {...props} />); });
  await flush();
  return props;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  releaseGeneration = null;
  emitProgress = null;
  mocks.api = makeApi();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe("提交区 AI 生成", () => {
  it("一次点击只发起一次生成，核对指纹后直接回填，不自动提交或改写 ISSUE", async () => {
    const api = mocks.api!;
    const props = await renderForm({ initialMessage: "feat: 已有手写消息" });
    await act(async () => buttonByText("更多")!.click());
    const issue = field("关闭的 ISSUE");
    await act(async () => setControlValue(issue, "#42"));

    await act(async () => aiButton().click());
    await flush(4);

    expect(api.getAiSettings).toHaveBeenCalledTimes(1);
    expect(api.generateAiCommit).toHaveBeenCalledTimes(1);
    expect(api.generateAiCommit.mock.calls[0][0]).toEqual({
      requestId: expect.any(String),
      workspace: "/repo",
      allowedTypes: expect.arrayContaining(["feat", "fix", "test"]),
    });
    expect(api.generateAiCommit.mock.calls[0][0]).not.toHaveProperty("profileId");
    expect(api.verifyAiStaged).not.toHaveBeenCalled();
    expect(aiButton().getAttribute("aria-busy")).toBe("true");
    expect(field("消息 (Ctrl+Enter 提交)").disabled).toBe(true);
    expect(field("模块 (选填)").disabled).toBe(true);
    expect(field("关闭的 ISSUE").disabled).toBe(true);
    expect(buttonByText("提交 (1)")!.disabled).toBe(true);
    expect(buttonByText("停止")).toBeTruthy();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => emitProgress!({ name: "progress", phase: "generating", message: "正在生成提交信息…" }));
    expect(statusText()).toContain("正在生成提交信息…");
    expect(field("消息 (Ctrl+Enter 提交)").value).toBe("已有手写消息");

    await act(async () => releaseGeneration!(generated));
    await flush(10);

    expect(api.verifyAiStaged).toHaveBeenCalledTimes(1);
    expect(api.verifyAiStaged).toHaveBeenCalledWith({ workspace: "/repo", fingerprint: "fp-1" });
    expect(host.querySelector("select")!.value).toBe("fix");
    expect(field("模块 (选填)").value).toBe("ai");
    expect(field("消息 (Ctrl+Enter 提交)").value).toBe("修复提交信息生成");
    expect(field("详细说明").value).toBe("只在核对暂存区后回填一条消息。");
    expect(field("破坏性更新").value).toBe("旧的生成命令不再兼容。");
    expect(field("关闭的 ISSUE").value).toBe("#42");
    expect(field("消息 (Ctrl+Enter 提交)").disabled).toBe(false);
    expect(buttonByText("提交 (1)")!.disabled).toBe(false);
    expect(statusText()).toContain("已填入提交信息");
    const messageCalls = props.onMessageChange.mock.calls;
    const lastMessage = messageCalls[messageCalls.length - 1]?.[0] as string;
    expect(lastMessage).toContain("fix(ai): 修复提交信息生成");
    expect(lastMessage).toContain("BREAKING CHANGE: 旧的生成命令不再兼容。");
    expect(lastMessage).toContain("Closes #42");
    expect(props.onCommit).not.toHaveBeenCalled();
    expect(props.onCommitAndPush).not.toHaveBeenCalled();
    expect(api.saveAiProfile).not.toHaveBeenCalled();
    expect(api.selectAiProfile).not.toHaveBeenCalled();
    expect(api.saveAiRules).not.toHaveBeenCalled();
  });

  it("停止会取消唯一请求并丢弃迟到结果，不改表单", async () => {
    const api = mocks.api!;
    await renderForm({ initialMessage: "feat: 手写内容" });
    await act(async () => buttonByText("更多")!.click());
    await act(async () => aiButton().click());
    await flush(4);
    const request = api.generateAiCommit.mock.calls[0][0] as { requestId: string };
    const message = host.querySelector<HTMLInputElement>('input.commit-input')!;

    await act(async () => buttonByText("停止")!.click());
    expect(api.cancelAiGeneration).toHaveBeenCalledTimes(1);
    expect(api.cancelAiGeneration).toHaveBeenCalledWith(request.requestId);
    await act(async () => releaseGeneration!(generated));
    await flush(8);

    expect(api.verifyAiStaged).not.toHaveBeenCalled();
    expect(message.value).toBe("手写内容");
    expect(host.querySelector("select")!.value).toBe("feat");
    expect(field("详细说明").value).toBe("");
    expect(statusText()).toContain("已停止生成");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("失败或指纹过期时显示内联提示且不改表单", async () => {
    const api = mocks.api!;
    await renderForm({ initialMessage: "feat: 原有消息" });
    await act(async () => buttonByText("更多")!.click());
    api.generateAiCommit.mockRejectedValueOnce(new Error("服务鉴权失败 (401)"));
    await act(async () => aiButton().click());
    await flush(8);

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("服务鉴权失败");
    expect(field("消息 (Ctrl+Enter 提交)").value).toBe("原有消息");
    expect(api.verifyAiStaged).not.toHaveBeenCalled();

    api.verifyAiStaged.mockResolvedValueOnce(false);
    await act(async () => aiButton().click());
    await flush(4);
    await act(async () => releaseGeneration!(generated));
    await flush(10);

    expect(api.verifyAiStaged).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("已过期");
    expect(field("消息 (Ctrl+Enter 提交)").value).toBe("原有消息");
    expect(field("模块 (选填)").value).toBe("");
    expect(host.querySelector("select")!.value).toBe("feat");
    expect(field("详细说明").value).toBe("");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it("未配置时只显示内联指引，不生成、不打开设置也不修改表单", async () => {
    const api = mocks.api!;
    api.getAiSettings.mockResolvedValue({ profiles: [], activeProfileId: null, rules: "", defaultRules: "默认规则" });
    await renderForm({ initialMessage: "feat: 保留内容" });
    await act(async () => aiButton().click());
    await flush(8);

    expect(api.generateAiCommit).not.toHaveBeenCalled();
    expect(api.verifyAiStaged).not.toHaveBeenCalled();
    expect(aiButton().disabled).toBe(false);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).toContain("尚未配置 AI 服务");
    expect(host.textContent).toContain("系统设置");
    expect(field("消息 (Ctrl+Enter 提交)").value).toBe("保留内容");
    expect(api.saveAiProfile).not.toHaveBeenCalled();
    expect(api.deleteAiProfile).not.toHaveBeenCalled();
    expect(api.selectAiProfile).not.toHaveBeenCalled();
  });

  it("无暂存、冲突或提交中时禁用图标并说明原因", async () => {
    await renderForm({ stagedCount: 0 });
    expect(aiButton().disabled).toBe(true);
    expect(aiButton().title).toContain("先暂存");

    await act(async () => root.render(
      <ConventionalCommitForm
        noVerify={false}
        onNoVerifyChange={vi.fn()}
        initialMessage=""
        onMessageChange={vi.fn()}
        branch="main"
        stagedCount={1}
        hasConflicts
        aiContext={{ workspace: "/repo" }}
        onCommit={vi.fn()}
        onCommitAndPush={vi.fn()}
      />,
    ));
    expect(aiButton().disabled).toBe(true);
    expect(aiButton().title).toContain("冲突");

    let finishCommit: (() => void) | null = null;
    const onCommit = vi.fn(() => new Promise<void>((resolve) => { finishCommit = resolve; }));
    await act(async () => root.unmount());
    root = createRoot(host);
    await renderForm({ initialMessage: "feat: 可提交内容", onCommit });
    await act(async () => buttonByText("提交 (1)")!.click());
    await flush(2);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(aiButton().disabled).toBe(true);
    expect(aiButton().title).toContain("正在提交");
    await act(async () => finishCommit?.());
    await flush(4);
  });
});
