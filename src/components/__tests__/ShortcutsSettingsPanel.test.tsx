// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ShortcutsSettingsPanel } from "../ShortcutsSettingsPanel";
import {
  detectShortcutPlatform,
  formatShortcutKeyGroups,
  shortcutCategories,
  shortcutEntries,
  shortcutGroups,
  shortcutPlatformLabel,
  totalShortcutCount,
  type ShortcutEntry,
  type ShortcutPlatform,
} from "../../commands/shortcutCatalog";

function entryById(id: string): ShortcutEntry {
  const entry = shortcutEntries.find((item) => item.id === id);
  if (!entry) throw new Error(`快捷键目录缺少条目：${id}`);
  return entry;
}

function commandEntry(commandId: string): ShortcutEntry {
  const entry = shortcutEntries.find((item) => item.commandId === commandId);
  if (!entry) throw new Error(`快捷键目录缺少命令条目：${commandId}`);
  return entry;
}

const clean = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function renderPanel(platform?: ShortcutPlatform): Promise<void> {
  await act(async () => {
    root.render(
      <StrictMode>
        <ShortcutsSettingsPanel platform={platform} />
      </StrictMode>,
    );
  });
}

function el<T extends Element = HTMLElement>(selector: string): T {
  const found = host.querySelector<T>(selector);
  if (!found) throw new Error(`未找到元素：${selector}`);
  return found;
}

function els<T extends Element = HTMLElement>(selector: string): T[] {
  return [...host.querySelectorAll<T>(selector)];
}

const searchbox = (): HTMLInputElement =>
  el<HTMLInputElement>('input[role="searchbox"][aria-label="搜索快捷键"]');

const buttons = (): HTMLButtonElement[] => els<HTMLButtonElement>("button");

const buttonByLabel = (label: string): HTMLButtonElement | undefined =>
  buttons().find((button) => button.getAttribute("aria-label") === label);

const buttonByText = (text: string): HTMLButtonElement | undefined =>
  buttons().find((button) => button.textContent?.trim() === text);

/** 分类 chip 以 aria-pressed 标识，首个子 span 是「全部」或分类名。 */
const chip = (label: string): HTMLButtonElement | undefined =>
  buttons().find(
    (button) => button.getAttribute("aria-pressed") !== null && button.querySelector("span")?.textContent === label,
  );

const groupIds = (): string[] =>
  els<HTMLElement>("[data-shortcut-category]").map((section) => section.getAttribute("data-shortcut-category")!);

const rowIds = (): string[] =>
  els<HTMLElement>("[data-shortcut-id]").map((row) => row.getAttribute("data-shortcut-id")!);

const row = (id: string): HTMLElement => el<HTMLElement>(`[data-shortcut-id="${id}"]`);

const keycaps = (id: string): string[] =>
  els<HTMLElement>(`[data-shortcut-id="${id}"] kbd`).map((kbd) => kbd.textContent ?? "");

const status = (): HTMLElement => el<HTMLElement>('[role="status"]');

const statusText = (): string => status().textContent ?? "";

const statusNodes = (): HTMLElement[] => els<HTMLElement>('[role="status"]');

const defaultStatusText = (): string =>
  `共 ${totalShortcutCount} 条快捷键，分为 ${shortcutGroups.length} 个分类`;

const filteredStatusText = (count: number): string => `显示 ${count} / ${totalShortcutCount} 条快捷键`;

async function typeQuery(value: string): Promise<void> {
  await act(async () => {
    const input = searchbox();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function clickButton(element: HTMLElement | undefined): Promise<void> {
  if (!element) throw new Error("待点击的按钮不存在");
  await act(async () => {
    element.click();
  });
}

describe("系统设置 · 快捷键速查面板", () => {
  it("默认展示全部分组、计数与代表性键帽", async () => {
    await renderPanel("windows-linux");

    expect(el('section[aria-labelledby="shortcuts-settings-title"]')).toBeTruthy();
    expect(el("#shortcuts-settings-title").textContent).toBe("快捷键");
    expect(host.textContent).toContain(`Windows / Linux 键位 · ${totalShortcutCount} 项`);
    expect(searchbox().getAttribute("aria-label")).toBe("搜索快捷键");
    expect(searchbox().getAttribute("aria-controls")).toBe("shortcut-list");
    expect(el("#shortcut-list").getAttribute("data-testid")).toBe("shortcut-list");
    expect(searchbox().value).toBe("");
    expect(searchbox().placeholder).toContain("例如「保存」「Ctrl+S」");
    expect(buttonByLabel("清除快捷键搜索")).toBeUndefined();
    expect(totalShortcutCount).toBe(39);

    const filterGroup = el('[role="group"][aria-label="按分类筛选快捷键"]');
    expect(filterGroup.querySelectorAll("button")).toHaveLength(shortcutCategories.length + 1);
    expect(clean(chip("全部")?.textContent)).toBe(`全部${totalShortcutCount}`);
    expect(chip("全部")!.getAttribute("aria-pressed")).toBe("true");
    for (const category of shortcutCategories) {
      const categoryChip = chip(category.label);
      expect(categoryChip, category.id).toBeTruthy();
      expect(categoryChip!.getAttribute("aria-pressed"), category.id).toBe("false");
      const expectedCount = shortcutGroups.find((group) => group.id === category.id)!.items.length;
      expect(clean(categoryChip!.textContent), category.id).toBe(`${category.label}${expectedCount}`);
    }
    expect(clean(chip("全部")?.textContent)).toBe("全部39");
    expect(clean(chip("全局与导航")?.textContent)).toBe("全局与导航12");
    expect(clean(chip("文件与编辑")?.textContent)).toBe("文件与编辑4");
    expect(clean(chip("资源管理器")?.textContent)).toBe("资源管理器12");
    expect(clean(chip("Git 与冲突")?.textContent)).toBe("Git 与冲突5");
    expect(clean(chip("命令面板与选择器")?.textContent)).toBe("命令面板与选择器6");

    expect(groupIds()).toEqual(shortcutGroups.map((group) => group.id));
    expect(rowIds()).toEqual(shortcutEntries.map((entry) => entry.id));
    expect(statusNodes()).toHaveLength(1);
    expect(el("#shortcut-list").firstElementChild).toBe(status());
    expect(status().classList.contains("sr-only")).toBe(true);
    expect(status().getAttribute("aria-live")).toBe("polite");
    expect(status().querySelector("button")).toBeNull();
    expect(statusText()).toBe(defaultStatusText());
    expect(host.textContent).toContain(`共 ${totalShortcutCount} 条快捷键 · ${shortcutGroups.length} 个分类`);

    for (const group of shortcutGroups) {
      const section = el(`[data-shortcut-category="${group.id}"]`);
      expect(section.getAttribute("aria-labelledby")).toBe(`shortcuts-group-${group.id}`);
      expect(section.querySelector("h4")?.textContent).toBe(group.label);
      expect(section.querySelectorAll("[data-shortcut-id]")).toHaveLength(group.items.length);
      expect(section.textContent).toContain(group.description);
    }
    expect(el('[data-shortcut-category="files"]').textContent).toContain("CodeMirror");
    expect(el('[data-shortcut-category="explorer"]').textContent).toContain(
      "目录/文件名搜索与文件树快捷键（作用域见标注）",
    );
    expect(el('[data-shortcut-category="explorer"]').textContent).toContain("首字母");

    const palette = entryById("command-palette");
    expect(palette.title).toBe("打开命令面板");
    expect(row(palette.id).textContent).toContain("打开命令面板");
    expect(row(palette.id).textContent).toContain(palette.scope);
    expect(keycaps(palette.id)).toEqual(["Shift", "Shift"]);
    expect(row(palette.id).textContent).toContain("连续轻按两次 Shift，快速打开命令面板");
    expect(row(palette.id).getAttribute("data-shortcut-keys")).toBe("Shift+Shift");
    expect(row(palette.id).textContent).not.toContain("或");
    expect(rowIds()).not.toContain("command-palette-double-shift");
    expect(host.textContent).not.toContain("Ctrl+Shift+P");

    const explorerSearch = commandEntry("explorer.search");
    expect(row(explorerSearch.id).textContent).toContain("搜索目录或文件名");
    expect(row(explorerSearch.id).textContent).toContain("已打开仓库");
    expect(keycaps(explorerSearch.id)).toEqual(["Ctrl", "Shift", "E"]);
    expect(row(explorerSearch.id).getAttribute("data-shortcut-keys")).toBe("Ctrl+Shift+E");

    expect(keycaps(commandEntry("file.save").id)).toEqual(["Ctrl", "S"]);
    expect(keycaps(commandEntry("file.saveAll").id)).toEqual(["Ctrl", "Shift", "S"]);
    expect(keycaps(commandEntry("git.checkout").id)).toEqual(["Ctrl", "B"]);
    expect(row(commandEntry("git.commit").id).textContent).toContain("提交当前更改");
    expect(keycaps(commandEntry("git.commit").id)).toEqual(["Ctrl", "Enter"]);
    expect(keycaps(commandEntry("view.findInFile").id)).toEqual(["Ctrl", "F"]);
    expect(keycaps(commandEntry("view.zoomIn").id)).toEqual(["Ctrl", "="]);
    expect(row(commandEntry("explorer.rename").id).textContent).toContain("重命名");
    expect(keycaps(commandEntry("explorer.rename").id)).toEqual(["F2"]);
    expect(row(commandEntry("explorer.deletePermanent").id).textContent).toContain("永久删除");
    expect(keycaps(commandEntry("explorer.delete").id)).toEqual(["Delete"]);
    expect(keycaps(commandEntry("explorer.deletePermanent").id)).toEqual(["Shift", "Delete"]);
    expect(row(commandEntry("explorer.deletePermanent").id).getAttribute("data-shortcut-keys")).toBe(
      "Shift+Delete",
    );
    expect(keycaps(entryById("tabs.cycle").id)).toEqual(["Ctrl", "PageDown", "Ctrl", "PageUp"]);
    expect(row(entryById("tabs.cycle").id).textContent).toContain("或");
    expect(row(entryById("tabs.cycle").id).textContent).toContain("Ctrl+PageDown或Ctrl+PageUp");
    expect(row(entryById("tabs.cycle").id).getAttribute("data-shortcut-keys")).toBe(
      "Ctrl+PageDown | Ctrl+PageUp",
    );
    expect(keycaps(entryById("workspace.jump").id)).toEqual(["Alt", "1…9"]);
    expect(keycaps(entryById("explorer.move").id)).toEqual(["↑", "↓"]);
    expect(row(entryById("explorer.move").id).textContent).toContain("↑或↓");
    expect(row(entryById("explorer.move").id).getAttribute("data-shortcut-keys")).toBe("↑ | ↓");
    expect(keycaps(entryById("picker.move").id)).toEqual(["↑", "↓"]);
    expect(row(entryById("picker.move").id).textContent).toContain("↑或↓");
    expect(row(entryById("picker.move").id).getAttribute("data-shortcut-keys")).toBe("↑ | ↓");
    expect(keycaps(entryById("conflict.navigate").id)).toEqual(["F7", "Shift", "F7"]);
    expect(row(entryById("conflict.navigate").id).getAttribute("data-shortcut-keys")).toBe("F7 | Shift+F7");
  });

  it("platform=\"windows-linux\" 展示 Ctrl / Alt 键位与说明", async () => {
    await renderPanel("windows-linux");

    expect(host.textContent).toContain(`Windows / Linux 键位 · ${totalShortcutCount} 项`);
    expect(searchbox().placeholder).toContain("Ctrl+S");
    expect(searchbox().placeholder).not.toContain("Ctrl+Shift+P");
    expect(keycaps(entryById("command-palette").id)).toEqual(["Shift", "Shift"]);
    expect(keycaps(commandEntry("explorer.search").id)).toEqual(["Ctrl", "Shift", "E"]);
    expect(row(commandEntry("explorer.search").id).getAttribute("data-shortcut-keys")).toBe("Ctrl+Shift+E");
    expect(keycaps(entryById("workspace.jump").id)).toEqual(["Alt", "1…9"]);
    expect(keycaps(entryById("changes.navigate").id)).toEqual(["Alt", "↑", "Alt", "↓"]);
    expect(keycaps(commandEntry("view.zoomIn").id)).toEqual(["Ctrl", "="]);
    expect(keycaps(commandEntry("explorer.copy").id)).toEqual(["Ctrl", "C"]);
    expect(row(commandEntry("explorer.copy").id).getAttribute("data-shortcut-keys")).toBe("Ctrl+C");
    expect(row(commandEntry("workspace.next").id).getAttribute("data-shortcut-keys")).toBe("Ctrl+Tab");
    expect(row(commandEntry("workspace.prev").id).getAttribute("data-shortcut-keys")).toBe("Ctrl+Shift+Tab");
    expect(host.textContent).toContain(
      "Windows / Linux 键位；macOS 上对应的 Ctrl / Alt 键显示为 Cmd / Option。",
    );
  });

  it("platform=\"macos\" 使用 Cmd / Option 键帽并支持 Cmd 组合搜索", async () => {
    await renderPanel("macos");

    expect(host.textContent).toContain(`macOS 键位 · ${totalShortcutCount} 项`);
    expect(host.textContent).not.toContain("Windows / Linux 键位");
    expect(searchbox().placeholder).toContain("Cmd+S");
    expect(searchbox().placeholder).not.toContain("Cmd+Shift+P");
    expect(host.textContent).toContain(
      "本页按 macOS 显示 Cmd / Option；工作区切换保留 Ctrl+Tab，标签关闭与资源管理器复制 / 剪切 / 粘贴 / 全选保留 Ctrl 键（系统默认菜单占用 Cmd 组合）。",
    );
    expect(host.textContent).toContain(
      "F2 / F3 / F7 / Home / End / PageUp / PageDown / Delete 在笔记本键盘上可能需配合 Fn。",
    );

    const palette = entryById("command-palette");
    expect(keycaps(palette.id)).toEqual(["Shift", "Shift"]);
    expect(row(palette.id).getAttribute("data-shortcut-keys")).toBe("Shift+Shift");
    const explorerSearch = commandEntry("explorer.search");
    expect(keycaps(explorerSearch.id)).toEqual(["Cmd", "Shift", "E"]);
    expect(row(explorerSearch.id).getAttribute("data-shortcut-keys")).toBe("Cmd+Shift+E");
    expect(keycaps(commandEntry("file.save").id)).toEqual(["Cmd", "S"]);
    expect(keycaps(commandEntry("git.checkout").id)).toEqual(["Cmd", "B"]);
    expect(keycaps(commandEntry("git.commit").id)).toEqual(["Cmd", "Enter"]);
    expect(keycaps(commandEntry("view.zoomIn").id)).toEqual(["Cmd", "="]);
    expect(keycaps(entryById("workspace.jump").id)).toEqual(["Option", "1…9"]);
    expect(keycaps(commandEntry("explorer.copy").id)).toEqual(["Ctrl", "C"]);
    expect(keycaps(commandEntry("explorer.cut").id)).toEqual(["Ctrl", "X"]);
    expect(keycaps(commandEntry("explorer.paste").id)).toEqual(["Ctrl", "V"]);
    expect(row(commandEntry("explorer.copy").id).getAttribute("data-shortcut-keys")).toBe("Ctrl+C");
    expect(keycaps(entryById("tab.close").id)).toEqual(["Ctrl", "W"]);
    expect(keycaps(entryById("explorer.select-all").id)).toEqual(["Ctrl", "A"]);
    expect(row(commandEntry("workspace.next").id).getAttribute("data-shortcut-keys")).toBe("Ctrl+Tab");
    expect(row(commandEntry("workspace.prev").id).getAttribute("data-shortcut-keys")).toBe("Ctrl+Shift+Tab");
    expect(keycaps(entryById("tabs.cycle").id)).toEqual(["Cmd", "PageDown", "Cmd", "PageUp"]);
    expect(keycaps(entryById("find.match").id)).toEqual(["F3", "Shift", "F3"]);
    expect(keycaps(entryById("changes.navigate").id)).toEqual(["Option", "↑", "Option", "↓"]);

    // 旧命令面板快捷键不再命中任何条目；新 Shift+Shift 命中唯一一条。
    await typeQuery("Cmd+Shift+P");
    expect(rowIds()).toEqual([]);
    expect(statusText()).toBe("没有找到匹配的快捷键");
    expect(host.textContent).toContain("没有与“Cmd+Shift+P”匹配的功能或按键，试试更短的关键词。");

    await typeQuery("Ctrl+Shift+P");
    expect(rowIds()).toEqual([]);

    await typeQuery("Shift+Shift");
    expect(rowIds()).toEqual([palette.id]);
    expect(statusText()).toBe(filteredStatusText(1));

    // 新增 explorer.search：macOS 下 Cmd+Shift+E 命中。
    await typeQuery("Cmd+Shift+E");
    expect(rowIds()).toEqual([explorerSearch.id]);
    expect(statusText()).toBe(filteredStatusText(1));

    await typeQuery("Cmd+Shift+S");
    expect(rowIds()).toEqual([commandEntry("file.saveAll").id]);

    await typeQuery("Cmd+S");
    expect(rowIds()).toEqual([commandEntry("file.save").id]);

    await typeQuery("Option+9");
    expect(rowIds()).toEqual([entryById("workspace.jump").id]);

    await typeQuery("Cmd+Tab");
    expect(rowIds()).toEqual([]);
    expect(statusText()).toBe("没有找到匹配的快捷键");
    expect(host.textContent).toContain("没有与“Cmd+Tab”匹配的功能或按键，试试更短的关键词。");

    await typeQuery("Ctrl+Tab");
    expect(rowIds()).toEqual([commandEntry("workspace.next").id]);

    await typeQuery("Cmd+C");
    expect(rowIds()).toEqual([]);
    expect(statusText()).toBe("没有找到匹配的快捷键");
    expect(host.textContent).toContain("没有与“Cmd+C”匹配的功能或按键，试试更短的关键词。");

    await typeQuery("Ctrl+C");
    expect(rowIds()).toEqual([commandEntry("explorer.copy").id]);

    await typeQuery("Option+↑");
    expect(rowIds()).toEqual([entryById("changes.navigate").id, entryById("palette.category").id]);

    await typeQuery("Option+Up");
    expect(rowIds()).toEqual([entryById("changes.navigate").id, entryById("palette.category").id]);
  });

  it("未传入 platform 时按运行环境自动识别键位", async () => {
    const detected = detectShortcutPlatform();
    await renderPanel();

    expect(host.textContent).toContain(`${shortcutPlatformLabel(detected)} · ${totalShortcutCount} 项`);
    const palette = entryById("command-palette");
    expect(keycaps(palette.id)).toEqual(formatShortcutKeyGroups(palette.keyGroups, detected)[0]);
    expect(keycaps(palette.id)).toEqual(["Shift", "Shift"]);
    expect(searchbox().placeholder).toContain(detected === "macos" ? "Cmd+S" : "Ctrl+S");
  });

  it("点击分类 chip 只展示该分组，并同步 aria-pressed、计数与清空筛选入口", async () => {
    await renderPanel("windows-linux");
    const explorerGroup = shortcutGroups.find((group) => group.id === "explorer")!;
    const gitGroup = shortcutGroups.find((group) => group.id === "git")!;

    await clickButton(chip("资源管理器"));

    expect(groupIds()).toEqual(["explorer"]);
    expect(rowIds()).toEqual(explorerGroup.items.map((entry) => entry.id));
    expect(chip("资源管理器")!.getAttribute("aria-pressed")).toBe("true");
    expect(chip("全部")!.getAttribute("aria-pressed")).toBe("false");
    for (const category of shortcutCategories) {
      expect(chip(category.label)!.getAttribute("aria-pressed"), category.id).toBe(
        String(category.id === "explorer"),
      );
    }
    expect(statusNodes()).toHaveLength(1);
    expect(statusText()).toBe(filteredStatusText(explorerGroup.items.length));
    expect(host.textContent).toContain(`显示 ${explorerGroup.items.length} / ${totalShortcutCount} 条`);
    expect(buttonByText("清空筛选")).toBeTruthy();
    expect(buttonByLabel("清除快捷键搜索")).toBeUndefined();
    expect(row(commandEntry("explorer.search").id).getAttribute("data-shortcut-keys")).toBe("Ctrl+Shift+E");
    expect(el('[data-shortcut-category="explorer"]').textContent).toContain(
      "目录/文件名搜索与文件树快捷键（作用域见标注）",
    );
    expect(el('[data-shortcut-category="explorer"]').textContent).toContain("首字母");
    expect(host.querySelector('[data-shortcut-id="file.save"]')).toBeNull();

    await clickButton(chip("Git 与冲突"));

    expect(groupIds()).toEqual(["git"]);
    expect(rowIds()).toEqual(gitGroup.items.map((entry) => entry.id));
    expect(chip("Git 与冲突")!.getAttribute("aria-pressed")).toBe("true");
    expect(chip("资源管理器")!.getAttribute("aria-pressed")).toBe("false");
    expect(statusText()).toBe(filteredStatusText(gitGroup.items.length));
    expect(row("conflict.navigate")).toBeTruthy();

    await clickButton(chip("全部"));

    expect(groupIds()).toEqual(shortcutGroups.map((group) => group.id));
    expect(rowIds()).toHaveLength(totalShortcutCount);
    expect(chip("全部")!.getAttribute("aria-pressed")).toBe("true");
    expect(statusText()).toBe(defaultStatusText());
    expect(host.textContent).toContain(`共 ${totalShortcutCount} 条快捷键 · ${shortcutGroups.length} 个分类`);
    expect(buttonByText("清空筛选")).toBeUndefined();
  });

  it("搜索中文功能词后只展示匹配分组，清空搜索按钮恢复全部条目", async () => {
    await renderPanel("windows-linux");
    await typeQuery("保存");

    const save = commandEntry("file.save");
    const saveAll = commandEntry("file.saveAll");
    expect(rowIds()).toEqual([save.id, saveAll.id]);
    expect(groupIds()).toEqual(["files"]);
    expect(statusText()).toBe(filteredStatusText(2));
    expect(clean(chip("全部")?.textContent)).toBe("全部2");
    expect(clean(chip("全局与导航")?.textContent)).toBe("全局与导航0");
    expect(clean(chip("文件与编辑")?.textContent)).toBe("文件与编辑2");
    expect(clean(chip("资源管理器")?.textContent)).toBe("资源管理器0");
    expect(clean(chip("Git 与冲突")?.textContent)).toBe("Git 与冲突0");
    expect(clean(chip("命令面板与选择器")?.textContent)).toBe("命令面板与选择器0");
    expect(el('[data-shortcut-category="files"]').textContent).toContain(save.title);
    expect(el('[data-shortcut-category="files"]').textContent).toContain(saveAll.title);
    expect(buttonByText("清空筛选")).toBeTruthy();

    const clearSearch = buttonByLabel("清除快捷键搜索");
    expect(clearSearch).toBeTruthy();
    expect(searchbox().value).toBe("保存");

    await clickButton(clearSearch);

    expect(document.activeElement).toBe(searchbox());
    expect(searchbox().value).toBe("");
    expect(buttonByLabel("清除快捷键搜索")).toBeUndefined();
    expect(buttonByText("清空筛选")).toBeUndefined();
    expect(groupIds()).toEqual(shortcutGroups.map((group) => group.id));
    expect(rowIds()).toHaveLength(totalShortcutCount);
    expect(statusText()).toBe(defaultStatusText());
    expect(host.textContent).toContain(`共 ${totalShortcutCount} 条快捷键 · ${shortcutGroups.length} 个分类`);
  });

  it("搜索按键组合按平台匹配：Windows 下 Ctrl 生效而 Cmd 查无结果", async () => {
    await renderPanel("windows-linux");
    const palette = entryById("command-palette");
    const explorerSearch = commandEntry("explorer.search");

    // 新增 explorer.search：Ctrl+Shift+E 只命中资源管理器搜索。
    await typeQuery("Ctrl+Shift+E");

    expect(rowIds()).toEqual([explorerSearch.id]);
    expect(groupIds()).toEqual(["explorer"]);
    expect(statusText()).toBe(filteredStatusText(1));
    expect(clean(chip("全局与导航")?.textContent)).toBe("全局与导航0");
    expect(clean(chip("文件与编辑")?.textContent)).toBe("文件与编辑0");
    expect(clean(chip("资源管理器")?.textContent)).toBe("资源管理器1");
    expect(row(explorerSearch.id).textContent).toContain(explorerSearch.title);

    // 旧命令面板快捷键不再命中任何条目，空态可一键清除搜索与筛选。
    await typeQuery("Ctrl+Shift+P");
    expect(rowIds()).toEqual([]);
    expect(groupIds()).toEqual([]);
    expect(statusText()).toBe("没有找到匹配的快捷键");
    expect(host.textContent).toContain("没有与“Ctrl+Shift+P”匹配的功能或按键，试试更短的关键词。");
    expect(buttonByText("清除搜索与筛选")).toBeTruthy();

    // 新命令面板快捷键 Shift+Shift 命中唯一一条。
    await typeQuery("Shift+Shift");
    expect(rowIds()).toEqual([palette.id]);
    expect(groupIds()).toEqual(["general"]);
    expect(statusText()).toBe(filteredStatusText(1));
    expect(clean(chip("全局与导航")?.textContent)).toBe("全局与导航1");
    expect(row(palette.id).textContent).toContain(palette.title);

    // 完整组合键按 token 精确匹配：Ctrl+S 不应被 Ctrl+Shift+S / Ctrl+Shift+E 前缀误命中。
    await typeQuery("Ctrl+S");
    expect(rowIds()).toEqual([commandEntry("file.save").id]);
    expect(groupIds()).toEqual(["files"]);
    expect(statusText()).toBe(filteredStatusText(1));

    await typeQuery("Ctrl+S 保存");
    expect(rowIds()).toEqual([commandEntry("file.save").id]);

    await typeQuery("Ctrl + Shift + E");
    expect(rowIds()).toEqual([explorerSearch.id]);

    await typeQuery("Ctrl + Shift + P");
    expect(rowIds()).toEqual([]);

    await typeQuery("Shift+Tab");
    expect(rowIds()).toEqual([entryById("workspace.prev").id]);

    await typeQuery("Alt+Up");
    expect(rowIds()).toEqual([entryById("changes.navigate").id, entryById("palette.category").id]);

    await typeQuery("Cmd+Shift+E");
    expect(rowIds()).toEqual([]);

    await typeQuery("Cmd+Shift+P");

    expect(rowIds()).toEqual([]);
    expect(groupIds()).toEqual([]);
    expect(statusNodes()).toHaveLength(1);
    expect(statusText()).toBe("没有找到匹配的快捷键");
    expect(host.textContent).toContain("没有与“Cmd+Shift+P”匹配的功能或按键，试试更短的关键词。");
    expect(buttonByText("在全部快捷键中查看")).toBeUndefined();
    expect(buttonByText("清除搜索与筛选")).toBeTruthy();

    await typeQuery("F2");
    expect(rowIds()).toEqual([commandEntry("explorer.rename").id]);
    expect(groupIds()).toEqual(["explorer"]);

    await typeQuery("Ctrl+Enter");
    expect(rowIds()).toEqual([commandEntry("git.commit").id]);
    expect(groupIds()).toEqual(["git"]);
  });

  it("分类与搜索叠加无结果时展示空态、说明和两个恢复按钮", async () => {
    await renderPanel("windows-linux");
    await clickButton(chip("资源管理器"));
    await typeQuery("保存");

    expect(rowIds()).toEqual([]);
    expect(groupIds()).toEqual([]);
    expect(host.textContent).toContain("没有找到匹配的快捷键");
    expect(statusNodes()).toHaveLength(1);
    expect(status().classList.contains("sr-only")).toBe(true);
    expect(status().querySelector("button")).toBeNull();
    expect(statusText()).toBe("当前分类「资源管理器」中没有匹配的快捷键");
    expect(host.textContent).toContain("当前分类「资源管理器」中没有与“保存”匹配的条目，可到全部快捷键中查找。");
    expect(status().getAttribute("aria-live")).toBe("polite");
    expect(buttonByText("在全部快捷键中查看")).toBeTruthy();
    expect(buttonByText("清除搜索与筛选")).toBeTruthy();
    expect(buttonByLabel("清除快捷键搜索")).toBeTruthy();
    expect(searchbox().value).toBe("保存");
    expect(chip("资源管理器")!.getAttribute("aria-pressed")).toBe("true");
    expect(clean(chip("全部")?.textContent)).toBe("全部2");
    expect(clean(chip("资源管理器")?.textContent)).toBe("资源管理器0");

    await clickButton(buttonByText("在全部快捷键中查看"));

    expect(document.activeElement).toBe(searchbox());
    expect(chip("全部")!.getAttribute("aria-pressed")).toBe("true");
    expect(chip("资源管理器")!.getAttribute("aria-pressed")).toBe("false");
    expect(searchbox().value).toBe("保存");
    expect(rowIds()).toEqual([commandEntry("file.save").id, commandEntry("file.saveAll").id]);
    expect(groupIds()).toEqual(["files"]);
    expect(statusText()).toBe(filteredStatusText(2));
    expect(buttonByText("在全部快捷键中查看")).toBeUndefined();

    await typeQuery("zzz-不存在");

    expect(statusText()).toBe("没有找到匹配的快捷键");
    expect(host.textContent).toContain("没有与“zzz-不存在”匹配的功能或按键，试试更短的关键词。");
    expect(buttonByText("在全部快捷键中查看")).toBeUndefined();
    expect(buttonByText("清除搜索与筛选")).toBeTruthy();

    await clickButton(buttonByText("清除搜索与筛选"));

    expect(document.activeElement).toBe(searchbox());
    expect(searchbox().value).toBe("");
    expect(chip("全部")!.getAttribute("aria-pressed")).toBe("true");
    expect(groupIds()).toEqual(shortcutGroups.map((group) => group.id));
    expect(rowIds()).toHaveLength(totalShortcutCount);
    expect(statusText()).toBe(defaultStatusText());
  });

  it("空态「清除搜索与筛选」同时重置关键词与分类", async () => {
    await renderPanel("windows-linux");
    await clickButton(chip("Git 与冲突"));
    await typeQuery("保存");

    expect(rowIds()).toEqual([]);
    expect(statusText()).toBe("当前分类「Git 与冲突」中没有匹配的快捷键");
    expect(host.textContent).toContain("当前分类「Git 与冲突」中没有与“保存”匹配的条目，可到全部快捷键中查找。");
    expect(buttonByText("在全部快捷键中查看")).toBeTruthy();

    await clickButton(buttonByText("清除搜索与筛选"));

    expect(document.activeElement).toBe(searchbox());
    expect(searchbox().value).toBe("");
    expect(chip("全部")!.getAttribute("aria-pressed")).toBe("true");
    expect(chip("Git 与冲突")!.getAttribute("aria-pressed")).toBe("false");
    expect(groupIds()).toEqual(shortcutGroups.map((group) => group.id));
    expect(rowIds()).toHaveLength(totalShortcutCount);
    expect(buttonByLabel("清除快捷键搜索")).toBeUndefined();
    expect(statusText()).toBe(defaultStatusText());
  });

  it("状态栏「清空筛选」同时重置关键词与分类", async () => {
    await renderPanel("windows-linux");
    await clickButton(chip("文件与编辑"));
    await typeQuery("保存");

    expect(rowIds()).toEqual([commandEntry("file.save").id, commandEntry("file.saveAll").id]);
    expect(groupIds()).toEqual(["files"]);
    expect(statusText()).toBe(filteredStatusText(2));
    const clearFilters = buttonByText("清空筛选");
    expect(clearFilters).toBeTruthy();

    await clickButton(clearFilters);

    expect(document.activeElement).toBe(searchbox());
    expect(searchbox().value).toBe("");
    expect(chip("全部")!.getAttribute("aria-pressed")).toBe("true");
    expect(chip("文件与编辑")!.getAttribute("aria-pressed")).toBe("false");
    expect(groupIds()).toEqual(shortcutGroups.map((group) => group.id));
    expect(rowIds()).toHaveLength(totalShortcutCount);
    expect(buttonByText("清空筛选")).toBeUndefined();
    expect(statusText()).toBe(defaultStatusText());
  });

  it("所有分类都没有匹配时，分类空态不再提供「在全部快捷键中查看」", async () => {
    await renderPanel("windows-linux");
    await clickButton(chip("资源管理器"));
    await typeQuery("zzz-全部无匹配");

    expect(rowIds()).toEqual([]);
    expect(statusText()).toBe("当前分类「资源管理器」中没有匹配的快捷键");
    expect(host.textContent).toContain("没有与“zzz-全部无匹配”匹配的功能或按键，试试更短的关键词。");
    expect(buttonByText("在全部快捷键中查看")).toBeUndefined();
    expect(buttonByText("清除搜索与筛选")).toBeTruthy();
    expect(clean(chip("全部")?.textContent)).toBe("全部0");

    await clickButton(buttonByText("清除搜索与筛选"));
    expect(groupIds()).toEqual(shortcutGroups.map((group) => group.id));
    expect(rowIds()).toHaveLength(totalShortcutCount);
  });
});
