// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SystemSettingsDialog } from "../../components/SystemSettingsDialog";
import type { AiSaveProfileInput, AiSettingsView } from "../types";

const mocks = vi.hoisted(() => ({ api: null as Record<string, ReturnType<typeof vi.fn>> | null }));
vi.mock("../api", () => ({
  aiApi: () => mocks.api,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

const base: AiSettingsView = {
  profiles: [
    { id: "p1", name: "第一服务", baseUrl: "https://one.test/v1", model: "model-one", contextWindowTokens: 32768, maxOutputTokens: 4096, hasApiKey: false, keyStorage: "none" },
    { id: "p2", name: "第二服务", baseUrl: "https://two.test/v1", model: "model-two", contextWindowTokens: 32768, maxOutputTokens: 4096, hasApiKey: true, keyStorage: "keychain" },
  ],
  activeProfileId: "p1",
  rules: "旧规则",
  defaultRules: "默认规则",
};

let host: HTMLDivElement;
let root: Root;

const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const buttons = () => [...document.body.querySelectorAll<HTMLButtonElement>("button")];
const buttonByText = (text: string) => buttons().find((button) => button.textContent?.includes(text));

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.api = {
    getAiSettings: vi.fn(async () => base),
    saveAiProfile: vi.fn(),
    deleteAiProfile: vi.fn(),
    selectAiProfile: vi.fn(async (id: string) => ({ ...base, activeProfileId: id })),
    saveAiRules: vi.fn(async (rules: string) => ({ ...base, rules })),
    generateAiCommit: vi.fn(),
    cancelAiGeneration: vi.fn(),
    verifyAiStaged: vi.fn(),
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe("系统设置 · AI 提交", () => {
  it("StrictMode 下修改并保存现有服务后结束加载状态", async () => {
    const api = mocks.api!;
    api.saveAiProfile.mockImplementation(async (input: AiSaveProfileInput) => ({
      ...base,
      profiles: base.profiles.map((profile) => profile.id === input.id
        ? { ...profile, name: input.name, model: input.model }
        : profile),
    }));
    await act(async () => { root.render(<StrictMode><SystemSettingsDialog onClose={vi.fn()} /></StrictMode>); });
    await flush();

    const nameInput = document.body.querySelector<HTMLInputElement>('input[placeholder="例如：公司网关 / 本地模型"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(nameInput, "第一服务（已修改）");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => buttonByText("保存服务")!.click());
    await flush();

    expect(api.saveAiProfile).toHaveBeenCalledTimes(1);
    expect(api.saveAiProfile.mock.calls[0][0]).toMatchObject({ id: "p1", name: "第一服务（已修改）" });
    expect(document.body.textContent).toContain("服务设置已保存");
    const saveButton = buttonByText("保存服务")!;
    expect(saveButton.disabled).toBe(false);
    expect(saveButton.querySelector(".animate-spin")).toBeNull();
  });

  it("可查看多服务、切换当前服务、恢复并保存全局单条消息规则，Escape 可关闭", async () => {
    const api = mocks.api!;
    const onClose = vi.fn();
    await act(async () => { root.render(<SystemSettingsDialog onClose={onClose} />); });
    await flush();

    expect(document.body.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBeNull();
    expect(document.body.textContent).toContain("系统设置");
    expect(document.body.textContent).toContain("第一服务");
    expect(document.body.textContent).toContain("第二服务");
    expect(document.body.textContent).toContain("当前使用");
    expect(document.body.textContent).toContain("单条提交信息生成规则");
    expect(document.body.textContent).not.toMatch(/提交计划|拆组|审阅执行|拆成几/);

    await act(async () => buttonByText("第二服务")!.click());
    expect(document.body.textContent).toContain("编辑：第二服务");
    const makeCurrent = buttonByText("设为当前");
    expect(makeCurrent).toBeTruthy();
    await act(async () => makeCurrent!.click());
    await flush();

    expect(api.selectAiProfile).toHaveBeenCalledTimes(1);
    expect(api.selectAiProfile).toHaveBeenCalledWith("p2");
    expect(document.body.textContent).toContain("已将「第二服务」设为当前 AI 服务");
    expect(buttonByText("设为当前")).toBeUndefined();
    expect([...document.body.querySelectorAll("span")].some((item) => item.textContent?.includes("当前使用"))).toBe(true);

    const rules = document.body.querySelector<HTMLTextAreaElement>('textarea[aria-label="全局单条提交信息生成规则"]')!;
    expect(rules.value).toBe("旧规则");
    await act(async () => buttonByText("恢复默认")!.click());
    expect(rules.value).toBe("默认规则");
    await act(async () => buttonByText("保存规则")!.click());
    await flush();

    expect(api.saveAiRules).toHaveBeenCalledTimes(1);
    expect(api.saveAiRules).toHaveBeenCalledWith("默认规则");
    expect(document.body.textContent).toContain("生成规则已保存");

    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("可切换到快捷键速查页，展示键帽与分类并保留原有 AI 面板，Escape 仍可关闭", async () => {
    const onClose = vi.fn();
    await act(async () => { root.render(<SystemSettingsDialog onClose={onClose} />); });
    await flush();

    const shortcutsTab = buttonByText("快捷键");
    expect(shortcutsTab).toBeTruthy();
    await act(async () => shortcutsTab!.click());

    expect(shortcutsTab!.getAttribute("aria-current")).toBe("page");
    const shortcutRows = [...document.body.querySelectorAll("[data-shortcut-id]")];
    expect(shortcutRows.length).toBeGreaterThanOrEqual(30);
    expect(document.body.textContent).toContain("打开命令面板");
    const paletteRow = document.body.querySelector('[data-shortcut-id="command-palette"]');
    expect(paletteRow?.getAttribute("data-shortcut-keys")).toBe("Shift+Shift");
    expect(paletteRow?.textContent).toContain("连续轻按两次 Shift，快速打开命令面板");
    expect([...paletteRow!.querySelectorAll("kbd")].map((key) => key.textContent)).toEqual(["Shift", "Shift"]);
    expect(document.body.querySelector('[data-shortcut-id="command-palette-double-shift"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Ctrl+Shift+P");
    const explorerSearchRow = document.body.querySelector('[data-shortcut-id="explorer.search"]');
    expect(explorerSearchRow?.getAttribute("data-shortcut-keys")).toBe("Ctrl+Shift+E");
    expect(explorerSearchRow?.textContent).toContain("搜索目录或文件名");
    expect(explorerSearchRow?.textContent).toContain("已打开仓库");
    expect(document.body.textContent).toContain("资源管理器");
    expect([...document.body.querySelectorAll("kbd")].some((key) => key.textContent === "F2")).toBe(true);
    expect(document.body.querySelector('[role="searchbox"][aria-label="搜索快捷键"]')).not.toBeNull();
    // AI 面板仍保持挂载（切换分类不会丢失其加载状态），但快捷键页处于前台。
    expect(document.body.textContent).toContain("第一服务");

    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
