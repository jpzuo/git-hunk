import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync, statSync } from "node:fs";
import { resolve } from "node:path";

/**
 * 系统设置 → 快捷键速查页的端到端测试。
 *
 * 页面结构（与实现同步维护）：
 * - 设置弹窗：role=dialog，accessible name "系统设置"
 * - 侧栏入口：button "快捷键"
 * - 搜索框：role=searchbox，aria-label "搜索快捷键"
 * - 分类筛选：role=group aria-label "按分类筛选快捷键"
 * - 列表：data-testid="shortcut-list"；分类 section 带 data-shortcut-category；
 *   条目带 data-shortcut-id；键帽为 kbd.shortcut-key。
 *
 * 快捷键目录口径（与 src/commands/shortcutCatalog.ts 同步维护）：
 * - 命令面板唯一快捷键为 Shift+Shift（Windows/Linux/macOS 相同），旧条目
 *   command-palette-double-shift 已删除；Ctrl+Shift+P / Cmd+Shift+P 不再命中任何条目。
 * - 资源管理器新增 explorer.search（Ctrl+Shift+E / macOS Cmd+Shift+E），位于资源管理器分组首位。
 * - 共 39 条：全局与导航 12 / 文件与编辑 4 / 资源管理器 12 / Git 与冲突 5 / 命令面板与选择器 6。
 */

const CATEGORY_LABELS = ["全部", "全局与导航", "文件与编辑", "资源管理器", "Git 与冲突", "命令面板与选择器"] as const;
const CATEGORY_IDS = ["general", "files", "explorer", "git", "panels"] as const;
const GROUP_LABELS = ["全局与导航", "文件与编辑", "资源管理器", "Git 与冲突", "命令面板与选择器"] as const;
const SHOT_DIR = resolve("test-results");

/** 当前版本快捷键目录的固定口径：总数 39，分类 12 / 4 / 12 / 5 / 6。 */
const EXPECTED_TOTAL = 39;
const EXPECTED_CATEGORY_COUNTS = {
  全部: 39,
  全局与导航: 12,
  文件与编辑: 4,
  资源管理器: 12,
  "Git 与冲突": 5,
  命令面板与选择器: 6,
} as const;
const EXPLORER_GROUP_DESCRIPTION = "目录/文件名搜索与文件树快捷键（作用域见标注）";
const EXPLORER_SEARCH_TITLE = "搜索目录或文件名";
const EXPLORER_SEARCH_DESCRIPTION = "切换到「文件目录」并聚焦搜索框，至少输入 3 个字符后搜索工作区目录与文件";
const COMMAND_PALETTE_DESCRIPTION = "连续轻按两次 Shift，快速打开命令面板";

interface TrackedErrors {
  pageErrors: string[];
  consoleErrors: string[];
}

function trackErrors(page: Page): TrackedErrors {
  const tracked: TrackedErrors = { pageErrors: [], consoleErrors: [] };
  page.on("pageerror", (error) => tracked.pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") tracked.consoleErrors.push(message.text());
  });
  return tracked;
}

/** 只把真正的页面异常/UI 控制台错误算作失败；忽略 favicon 404 等与功能无关的资源噪音。 */
function expectNoErrors(errors: TrackedErrors): void {
  expect(errors.pageErrors, "页面出现未捕获异常").toEqual([]);
  const unexpected = errors.consoleErrors.filter((text) => !/favicon\.ico|Failed to load resource: the server responded with a status of 404/i.test(text));
  expect(unexpected, "控制台出现错误").toEqual([]);
}

const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "系统设置", exact: true });
const shortcutList = (dialog: Locator) => dialog.getByTestId("shortcut-list");
const filterGroup = (dialog: Locator) => dialog.getByRole("group", { name: "按分类筛选快捷键" });
const searchBox = (dialog: Locator) => dialog.getByRole("searchbox", { name: "搜索快捷键", exact: true });
/** 主界面资源管理器搜索框（FileExplorerPanel，仅「文件目录」视图挂载）。 */
const explorerSearchBox = (page: Page) => page.getByRole("textbox", { name: EXPLORER_SEARCH_TITLE, exact: true });
/** 列表顶层常驻且唯一的 sr-only role=status（可见计数行与空态卡片不再有 role=status）。 */
const shortcutStatus = (dialog: Locator) => shortcutList(dialog).getByRole("status");
/** 可见空态卡片：圆角虚线边框容器，内部包含标题、说明与恢复按钮。 */
const emptyCard = (dialog: Locator) => shortcutList(dialog).locator(".border-dashed");

/** 搜索框示例随平台显示 Ctrl+S / Cmd+S。 */
const searchPlaceholder = (isMac: boolean) => `搜索功能或按键，例如「保存」「${isMac ? "Cmd+S" : "Ctrl+S"}」…`;

/** 在 400ms 双击窗口内连续轻按两次 Shift（打开命令面板）。 */
async function tapShiftTwice(page: Page): Promise<void> {
  await page.keyboard.press("Shift");
  await page.waitForTimeout(80);
  await page.keyboard.press("Shift");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 分类按钮的可访问名形如 "资源管理器 12"（图标不贡献名称，允许有无空格）。 */
const categoryButton = (dialog: Locator, label: string) =>
  filterGroup(dialog).getByRole("button", { name: new RegExp(`^${escapeRegExp(label)}\\s*\\d+$`) });

async function openShortcuts(page: Page): Promise<Locator> {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  const dialog = settingsDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog, "打开系统设置后初始焦点应落在 dialog 上").toBeFocused();
  await expect(dialog.getByRole("heading", { name: "系统设置", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "快捷键", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "快捷键", exact: true })).toBeVisible();
  await expect(searchBox(dialog)).toBeVisible();
  await expect(shortcutList(dialog)).toBeVisible();
  return dialog;
}

async function categoryCount(dialog: Locator, label: string): Promise<number> {
  const button = categoryButton(dialog, label);
  await expect(button, `缺少分类按钮：${label}`).toHaveCount(1);
  const text = (await button.innerText()).replace(/\s+/g, " ").trim();
  const match = /(\d+)\s*$/.exec(text);
  expect(match, `分类按钮文本应以计数结尾，实际为：${text}`).not.toBeNull();
  return Number(match![1]);
}

async function readCategoryCounts(dialog: Locator): Promise<Record<string, number>> {
  const pairs = await Promise.all(CATEGORY_LABELS.map(async (label) => [label, await categoryCount(dialog, label)] as const));
  return Object.fromEntries(pairs);
}

interface PlatformBadge {
  text: string;
  total: number;
  isMac: boolean;
}

async function readPlatformBadge(dialog: Locator): Promise<PlatformBadge> {
  const badge = dialog.getByTestId("shortcut-platform-badge");
  await expect(badge).toBeVisible();
  const text = (await badge.innerText()).replace(/\s+/g, " ").trim();
  expect(text).toMatch(/^(Windows \/ Linux 键位|macOS 键位) · \d+ 项$/);
  const total = Number(/(\d+)\s*项/.exec(text)![1]);
  return { text, total, isMac: text.startsWith("macOS") };
}

async function visibleCategoryIds(list: Locator): Promise<string[]> {
  return list
    .locator("[data-shortcut-category]")
    .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-shortcut-category") ?? ""));
}

const keycapTexts = async (dialog: Locator, id: string): Promise<string[]> =>
  dialog.locator(`[data-shortcut-id="${id}"] kbd`).allTextContents();

const joinedKeycaps = async (dialog: Locator, id: string): Promise<string> => (await keycapTexts(dialog, id)).join("+");

/** 条目上记录的最终展示键位（已应用平台覆盖与 macKeyGroups）。 */
const displayedKeys = async (dialog: Locator, id: string): Promise<string> =>
  (await dialog.locator(`[data-shortcut-id="${id}"]`).getAttribute("data-shortcut-keys")) ?? "";

/** 读取列表常驻 sr-only 状态文本，并确保其仍是列表中唯一的 role=status。 */
async function readShortcutStatus(dialog: Locator): Promise<string> {
  const status = shortcutStatus(dialog);
  await expect(status, "快捷键列表应有且仅有一个 role=status").toHaveCount(1);
  return ((await status.textContent()) ?? "").replace(/\s+/g, " ").trim();
}

/** 读取快捷键页在两种主题下的真实渲染颜色与滚动尺寸（getComputedStyle，而非仅存在性检查）。 */
async function readVisualTokens(page: Page) {
  return page.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="system-settings-title"]');
    if (!dialog) throw new Error("找不到系统设置弹窗");
    const list = dialog.querySelector<HTMLElement>('[data-testid="shortcut-list"]');
    if (!list) throw new Error("找不到快捷键列表");
    const entry = dialog.querySelector<HTMLElement>('[data-shortcut-id="command-palette"]');
    if (!entry) throw new Error("找不到 command-palette 条目");
    const card = entry.parentElement;
    const title = entry.querySelector<HTMLElement>("span");
    const description = entry.querySelector<HTMLElement>("p");
    const keycap = entry.querySelector<HTMLElement>("kbd.shortcut-key");
    const search = dialog.querySelector<HTMLElement>('input[role="searchbox"]');
    if (!card || !title || !description || !keycap || !search) throw new Error("快捷键条目 DOM 结构不完整");

    const style = (element: HTMLElement) => getComputedStyle(element);
    const listRect = list.getBoundingClientRect();
    const entries = Array.from(list.querySelectorAll<HTMLElement>("[data-shortcut-id]"));
    const overflowingEntries = entries
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.right > listRect.right + 1 || rect.left < listRect.left - 1 || element.scrollWidth > element.clientWidth + 1;
      })
      .map((element) => element.getAttribute("data-shortcut-id"));
    const overflowingKeycaps = Array.from(list.querySelectorAll<HTMLElement>("kbd.shortcut-key")).filter(
      (element) => element.getBoundingClientRect().right > listRect.right + 1,
    ).length;

    return {
      theme: document.documentElement.getAttribute("data-theme"),
      storedTheme: localStorage.getItem("git-hunk.theme"),
      dialogBg: style(dialog).backgroundColor,
      dialogColor: style(dialog).color,
      dialogBorder: style(dialog).borderColor,
      dialogShadow: style(dialog).boxShadow,
      cardBg: style(card).backgroundColor,
      titleColor: style(title).color,
      descColor: style(description).color,
      keyBg: style(keycap).backgroundColor,
      keyColor: style(keycap).color,
      keyBorder: style(keycap).borderTopColor,
      keyShadow: style(keycap).boxShadow,
      searchBg: style(search).backgroundColor,
      searchColor: style(search).color,
      listMetrics: {
        overflowY: style(list).overflowY,
        overflowX: style(list).overflowX,
        scrollHeight: list.scrollHeight,
        clientHeight: list.clientHeight,
        scrollWidth: list.scrollWidth,
        clientWidth: list.clientWidth,
      },
      dialogMetrics: {
        scrollWidth: dialog.scrollWidth,
        clientWidth: dialog.clientWidth,
        scrollHeight: dialog.scrollHeight,
        clientHeight: dialog.clientHeight,
      },
      pageMetrics: {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      },
      overflowingEntries,
      overflowingKeycaps,
      firstEntryId: entries[0]?.getAttribute("data-shortcut-id") ?? null,
    };
  });
}

type VisualTokens = Awaited<ReturnType<typeof readVisualTokens>>;

function parseRgb(color: string): { r: number; g: number; b: number; a: number } {
  const match = /rgba?\(([^)]+)\)/.exec(color);
  if (!match) throw new Error(`无法解析颜色：${color}`);
  const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(Number);
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
}

function relativeLuminance(color: string): number {
  const { r, g, b } = parseRgb(color);
  const channel = (value: number) => {
    const normalized = value / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(foreground: string, background: string): number {
  const first = relativeLuminance(foreground);
  const second = relativeLuminance(background);
  const high = Math.max(first, second);
  const low = Math.min(first, second);
  return (high + 0.05) / (low + 0.05);
}

function assertReadable(tokens: VisualTokens, expectedTheme: "dark" | "light"): void {
  expect(tokens.theme, "html[data-theme]").toBe(expectedTheme);
  for (const [name, color] of Object.entries({
    dialogBg: tokens.dialogBg,
    dialogColor: tokens.dialogColor,
    cardBg: tokens.cardBg,
    titleColor: tokens.titleColor,
    descColor: tokens.descColor,
    keyBg: tokens.keyBg,
    keyColor: tokens.keyColor,
    keyBorder: tokens.keyBorder,
    searchBg: tokens.searchBg,
    searchColor: tokens.searchColor,
  })) {
    expect(parseRgb(color).a, `${name} 应为不透明可见颜色，实际为 ${color}`).toBe(1);
  }

  // 主题明暗方向：弹窗背景与正文的亮度必须随主题翻转，而不是两种主题共用同一套颜色。
  const dialogLuminance = relativeLuminance(tokens.dialogBg);
  if (expectedTheme === "dark") {
    expect(dialogLuminance, "深色主题弹窗背景应足够暗").toBeLessThan(0.1);
    expect(relativeLuminance(tokens.titleColor), "深色主题标题文字应足够亮").toBeGreaterThan(0.6);
  } else {
    expect(dialogLuminance, "亮色主题弹窗背景应足够亮").toBeGreaterThan(0.6);
    expect(relativeLuminance(tokens.titleColor), "亮色主题标题文字应足够暗").toBeLessThan(0.25);
  }

  // 可见的背景、文字与键帽：不仅存在，而且对比度达到可读阈值。
  expect(tokens.cardBg, "列表卡片背景应与弹窗背景区分").not.toBe(tokens.dialogBg);
  expect(tokens.keyBg, "键帽背景应与列表卡片背景区分").not.toBe(tokens.cardBg);
  expect(tokens.keyBorder, "键帽描边应与键帽背景区分").not.toBe(tokens.keyBg);
  expect(tokens.searchBg, "搜索框背景应与弹窗背景区分").not.toBe(tokens.dialogBg);
  expect(tokens.keyShadow, "键帽应带立体阴影").not.toBe("none");
  expect(tokens.dialogShadow, "弹窗应带主题阴影").not.toBe("none");
  expect(contrastRatio(tokens.dialogColor, tokens.dialogBg), "弹窗正文对比度").toBeGreaterThanOrEqual(7);
  expect(contrastRatio(tokens.titleColor, tokens.cardBg), "条目标题对比度").toBeGreaterThanOrEqual(7);
  expect(contrastRatio(tokens.descColor, tokens.cardBg), "条目描述对比度").toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(tokens.keyColor, tokens.keyBg), "键帽文字对比度").toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(tokens.searchColor, tokens.searchBg), "搜索框文字对比度").toBeGreaterThanOrEqual(4.5);
}

/** 验证列表在弹窗内纵向滚动、滚到底部可达，并且没有任何横向溢出。 */
async function assertScrollableWithoutHorizontalOverflow(dialog: Locator): Promise<void> {
  const list = shortcutList(dialog);
  const before = await list.evaluate((element) => ({
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
    overflowY: getComputedStyle(element).overflowY,
  }));
  expect(before.overflowY, "快捷键列表应可纵向滚动").toMatch(/auto|scroll/);
  expect(before.scrollHeight, "快捷键列表内容高度应超过可视高度").toBeGreaterThan(before.clientHeight + 100);
  expect(before.scrollWidth, "快捷键列表不应横向溢出").toBeLessThanOrEqual(before.clientWidth + 1);
  expect(before.scrollTop).toBe(0);

  const after = await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    const listRect = element.getBoundingClientRect();
    const lastEntry = element.querySelector<HTMLElement>('[data-shortcut-id="palette.focus"]');
    const lastRect = lastEntry?.getBoundingClientRect();
    const result = {
      scrollTop: element.scrollTop,
      maxScrollTop: element.scrollHeight - element.clientHeight,
      lastTop: lastRect?.top ?? -1,
      lastBottom: lastRect?.bottom ?? -1,
      listTop: listRect.top,
      listBottom: listRect.bottom,
    };
    element.scrollTop = 0;
    return result;
  });
  expect(after.scrollTop, "滚动后 scrollTop 应前进").toBeGreaterThan(0);
  expect(after.scrollTop).toBeGreaterThanOrEqual(after.maxScrollTop - 1);
  expect(after.lastTop, "滚到底部后最后一条快捷键应进入列表可视区域").toBeGreaterThanOrEqual(after.listTop - 1);
  expect(after.lastBottom, "滚到底部后最后一条快捷键应完整位于列表可视区域内").toBeLessThanOrEqual(after.listBottom + 1);

  // 回到顶部等待滚动完成，保证后续截图展示页头与首批条目。
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBe(0);
}

test("默认展示全部快捷键、分类计数、键帽与平台徽标", async ({ page }) => {
  const errors = trackErrors(page);
  const dialog = await openShortcuts(page);
  const list = shortcutList(dialog);

  // 平台徽标与总项数：当前目录固定 39 条。
  const badge = await readPlatformBadge(dialog);
  expect(badge.total).toBe(EXPECTED_TOTAL);
  expect(badge.text).toBe(`${badge.isMac ? "macOS 键位" : "Windows / Linux 键位"} · ${EXPECTED_TOTAL} 项`);

  // 默认展示全部 5 个分类，分类计数固定为 12 / 4 / 12 / 5 / 6 且之和等于总项数。
  await expect(categoryButton(dialog, "全部")).toHaveAttribute("aria-pressed", "true");
  const counts = await readCategoryCounts(dialog);
  expect(counts).toEqual(EXPECTED_CATEGORY_COUNTS);
  expect(counts["全部"]).toBe(badge.total);
  for (const label of GROUP_LABELS) {
    expect(counts[label], `分类「${label}」计数应大于 0`).toBeGreaterThan(0);
    await expect(categoryButton(dialog, label)).toHaveAttribute("aria-pressed", "false");
    await expect(categoryButton(dialog, label)).toBeVisible();
  }
  expect(GROUP_LABELS.reduce((sum, label) => sum + counts[label], 0)).toBe(badge.total);

  // 默认列表：5 个分组 + 全部条目 + 顶部汇总状态。
  await expect(list.locator("[data-shortcut-category]")).toHaveCount(5);
  expect(await visibleCategoryIds(list)).toEqual([...CATEGORY_IDS]);
  for (const label of GROUP_LABELS) {
    await expect(list.getByRole("heading", { name: label, exact: true })).toBeVisible();
  }
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(badge.total);
  // 可访问性：列表顶层常驻唯一的 sr-only role=status；可见计数行不带 role=status。
  await expect(shortcutStatus(dialog)).toHaveCount(1);
  expect(await readShortcutStatus(dialog)).toBe(`共 ${badge.total} 条快捷键，分为 5 个分类`);
  await expect(list.getByText(`共 ${badge.total} 条快捷键 · 5 个分类`, { exact: true })).toBeVisible();
  await expect(searchBox(dialog)).toHaveAttribute("aria-controls", "shortcut-list");
  // 搜索框示例随平台显示 Ctrl+S / Cmd+S（不再使用已移除的 Ctrl+Shift+P）。
  await expect(searchBox(dialog)).toHaveAttribute("placeholder", searchPlaceholder(badge.isMac));
  if (!badge.isMac) {
    await expect(searchBox(dialog)).toHaveAttribute("placeholder", "搜索功能或按键，例如「保存」「Ctrl+S」…");
  }
  await expect(list).toHaveAttribute("id", "shortcut-list");
  await expect(list.getByRole("button", { name: "清空筛选", exact: true })).toHaveCount(0);

  // 键帽：平台徽标决定 Ctrl/Alt 或 Cmd/Option 标签；F2/F7/Delete 等实体键不受平台影响。
  const modifier = badge.isMac ? "Cmd" : "Ctrl";
  // 命令面板唯一键位是 Shift+Shift（Windows/Linux/macOS 相同），旧条目已移除。
  expect(await keycapTexts(dialog, "command-palette")).toEqual(["Shift", "Shift"]);
  expect(await joinedKeycaps(dialog, "command-palette")).toBe("Shift+Shift");
  await expect(dialog.locator('[data-shortcut-id="command-palette-double-shift"]')).toHaveCount(0);
  const commandPaletteEntry = dialog.locator('[data-shortcut-id="command-palette"]');
  await expect(commandPaletteEntry).toContainText("打开命令面板");
  await expect(commandPaletteEntry).toContainText("全局");
  await expect(commandPaletteEntry).toContainText(COMMAND_PALETTE_DESCRIPTION);
  // 列表不再把 Ctrl+Shift+P / Cmd+Shift+P 展示为命令面板键帽。
  await expect(list.getByText(`${modifier}+Shift+P`, { exact: false })).toHaveCount(0);
  expect(await joinedKeycaps(dialog, "git.commit")).toBe(`${modifier}+Enter`);
  if (!badge.isMac) {
    expect(await joinedKeycaps(dialog, "git.commit")).toBe("Ctrl+Enter");
  }
  expect(await joinedKeycaps(dialog, "explorer.rename")).toBe("F2");
  // Delete 键帽标签由 KEY_LABELS 统一为 "Delete"（不再是大写 "DELETE"），Shift+Delete 同理。
  expect(await keycapTexts(dialog, "explorer.delete")).toEqual(["Delete"]);
  expect(await joinedKeycaps(dialog, "explorer.delete")).toBe("Delete");
  expect(await keycapTexts(dialog, "explorer.deletePermanent")).toEqual(["Shift", "Delete"]);
  expect(await joinedKeycaps(dialog, "explorer.deletePermanent")).toBe("Shift+Delete");
  expect(await keycapTexts(dialog, "conflict.navigate")).toEqual(["F7", "Shift", "F7"]);
  // 新增资源管理器搜索：Ctrl+Shift+E（macOS 显示 Cmd+Shift+E），位于资源管理器分组首位。
  expect(await keycapTexts(dialog, "explorer.search")).toEqual([modifier, "Shift", "E"]);
  expect(await joinedKeycaps(dialog, "explorer.search")).toBe(`${modifier}+Shift+E`);
  if (!badge.isMac) {
    // 当前 Windows/Linux 环境必须真实渲染任务要求的 Ctrl 组合键帽。
    expect(await keycapTexts(dialog, "explorer.search")).toEqual(["Ctrl", "Shift", "E"]);
  }
  // 展示键位属性与键帽一致（涉及多组替代键位与平台例外）。
  expect(await displayedKeys(dialog, "command-palette")).toBe("Shift+Shift");
  expect(await displayedKeys(dialog, "git.commit")).toBe(`${modifier}+Enter`);
  expect(await displayedKeys(dialog, "explorer.delete")).toBe("Delete");
  expect(await displayedKeys(dialog, "explorer.deletePermanent")).toBe("Shift+Delete");
  expect(await displayedKeys(dialog, "tabs.cycle")).toBe(`${modifier}+PageDown | ${modifier}+PageUp`);
  expect(await displayedKeys(dialog, "conflict.navigate")).toBe("F7 | Shift+F7");
  expect(await displayedKeys(dialog, "explorer.search")).toBe(`${modifier}+Shift+E`);

  // 分组排序与文案：命令面板仍是首组首条，explorer.search 位于资源管理器分组首位。
  await expect(list.locator('[data-shortcut-category="general"] [data-shortcut-id]').first()).toHaveAttribute(
    "data-shortcut-id",
    "command-palette",
  );
  const explorerSection = list.locator('[data-shortcut-category="explorer"]');
  await expect(explorerSection.locator("[data-shortcut-id]").first()).toHaveAttribute("data-shortcut-id", "explorer.search");
  await expect(explorerSection.getByText(EXPLORER_SEARCH_TITLE, { exact: true })).toBeVisible();
  await expect(explorerSection.getByText("已打开仓库", { exact: true })).toBeVisible();
  await expect(explorerSection.getByText(EXPLORER_SEARCH_DESCRIPTION, { exact: true })).toBeVisible();
  await expect(explorerSection.getByText(EXPLORER_GROUP_DESCRIPTION, { exact: true })).toBeVisible();

  // 每条快捷键都渲染了至少一个 kbd 键帽，且实体键帽使用统一样式类。
  const keycapCount = await list.locator("kbd.shortcut-key").count();
  expect(keycapCount).toBeGreaterThanOrEqual(badge.total);
  await expect(dialog.locator("kbd.shortcut-key").first()).toBeVisible();

  expectNoErrors(errors);
});

test("分类筛选只显示所选分类，并可切回全部", async ({ page }) => {
  const errors = trackErrors(page);
  const dialog = await openShortcuts(page);
  const list = shortcutList(dialog);
  const badge = await readPlatformBadge(dialog);
  const allCount = await categoryCount(dialog, "全部");
  const explorerCount = await categoryCount(dialog, "资源管理器");
  const gitCount = await categoryCount(dialog, "Git 与冲突");
  expect(allCount).toBe(badge.total);
  expect(allCount).toBe(EXPECTED_TOTAL);
  expect(explorerCount).toBe(EXPECTED_CATEGORY_COUNTS["资源管理器"]);
  expect(gitCount).toBe(EXPECTED_CATEGORY_COUNTS["Git 与冲突"]);
  expect(explorerCount + gitCount).toBeLessThan(allCount);

  // 资源管理器
  await categoryButton(dialog, "资源管理器").click();
  await expect(categoryButton(dialog, "资源管理器")).toHaveAttribute("aria-pressed", "true");
  await expect(categoryButton(dialog, "全部")).toHaveAttribute("aria-pressed", "false");
  await expect(categoryButton(dialog, "Git 与冲突")).toHaveAttribute("aria-pressed", "false");
  await expect(list.locator("[data-shortcut-category]")).toHaveCount(1);
  expect(await visibleCategoryIds(list)).toEqual(["explorer"]);
  await expect(list.getByRole("heading", { name: "资源管理器", exact: true })).toBeVisible();
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(explorerCount);
  // 新增的 explorer.search 位于资源管理器分组首位，键帽与分组说明同步展示。
  const explorerSection = list.locator('[data-shortcut-category="explorer"]');
  await expect(explorerSection.locator("[data-shortcut-id]").first()).toHaveAttribute("data-shortcut-id", "explorer.search");
  await expect(explorerSection.getByText(EXPLORER_SEARCH_TITLE, { exact: true })).toBeVisible();
  await expect(explorerSection.getByText("已打开仓库", { exact: true })).toBeVisible();
  await expect(explorerSection.getByText(EXPLORER_SEARCH_DESCRIPTION, { exact: true })).toBeVisible();
  await expect(explorerSection.getByText(EXPLORER_GROUP_DESCRIPTION, { exact: true })).toBeVisible();
  expect(await keycapTexts(dialog, "explorer.search")).toEqual([badge.isMac ? "Cmd" : "Ctrl", "Shift", "E"]);
  await expect(list.getByText("重命名", { exact: true })).toBeVisible();
  await expect(list.getByText("删除（移入回收站）", { exact: true })).toBeVisible();
  await expect(list.getByText("永久删除", { exact: true })).toBeVisible();
  // 其他分类的条目不应出现
  await expect(list.getByText("打开命令面板", { exact: true })).toHaveCount(0);
  await expect(list.getByText("打开工作区", { exact: true })).toHaveCount(0);
  await expect(list.getByText("保存当前文件", { exact: true })).toHaveCount(0);
  await expect(list.getByText("切换分支", { exact: true })).toHaveCount(0);
  expect(await readShortcutStatus(dialog)).toBe(`显示 ${explorerCount} / ${allCount} 条快捷键`);
  await expect(list.getByText(`显示 ${explorerCount} / ${allCount} 条`, { exact: true })).toBeVisible();
  await expect(list.getByRole("button", { name: "清空筛选", exact: true })).toBeVisible();
  await expect(list.getByRole("heading", { name: "全局与导航", exact: true })).toHaveCount(0);
  await expect(list.getByRole("heading", { name: "Git 与冲突", exact: true })).toHaveCount(0);

  // Git 与冲突
  await categoryButton(dialog, "Git 与冲突").click();
  await expect(categoryButton(dialog, "Git 与冲突")).toHaveAttribute("aria-pressed", "true");
  await expect(categoryButton(dialog, "资源管理器")).toHaveAttribute("aria-pressed", "false");
  await expect(list.locator("[data-shortcut-category]")).toHaveCount(1);
  expect(await visibleCategoryIds(list)).toEqual(["git"]);
  await expect(list.getByRole("heading", { name: "Git 与冲突", exact: true })).toBeVisible();
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(gitCount);
  await expect(list.getByText("切换分支", { exact: true })).toBeVisible();
  await expect(list.getByText("聚焦到变更视图", { exact: true })).toBeVisible();
  await expect(list.getByText("提交当前更改", { exact: true })).toBeVisible();
  await expect(list.getByText("上一个 / 下一个变更文件", { exact: true })).toBeVisible();
  await expect(list.getByText("下一个 / 上一个冲突块", { exact: true })).toBeVisible();
  await expect(list.getByText(EXPLORER_SEARCH_TITLE, { exact: true })).toHaveCount(0);
  await expect(list.getByText("打开工作区", { exact: true })).toHaveCount(0);
  await expect(list.getByText("重命名", { exact: true })).toHaveCount(0);
  await expect(list.getByText("永久删除", { exact: true })).toHaveCount(0);
  await expect(list.getByText("保存当前文件", { exact: true })).toHaveCount(0);
  expect(await readShortcutStatus(dialog)).toBe(`显示 ${gitCount} / ${allCount} 条快捷键`);
  await expect(list.getByText(`显示 ${gitCount} / ${allCount} 条`, { exact: true })).toBeVisible();
  await expect(list.getByRole("heading", { name: "资源管理器", exact: true })).toHaveCount(0);

  // 切回全部
  await categoryButton(dialog, "全部").click();
  await expect(categoryButton(dialog, "全部")).toHaveAttribute("aria-pressed", "true");
  await expect(categoryButton(dialog, "Git 与冲突")).toHaveAttribute("aria-pressed", "false");
  await expect(list.locator("[data-shortcut-category]")).toHaveCount(5);
  expect(await visibleCategoryIds(list)).toEqual([...CATEGORY_IDS]);
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(allCount);
  await expect(list.getByText("打开工作区", { exact: true })).toBeVisible();
  await expect(list.getByText("重命名", { exact: true })).toBeVisible();
  await expect(list.getByText("切换分支", { exact: true })).toBeVisible();
  await expect(list.getByText(EXPLORER_SEARCH_TITLE, { exact: true })).toBeVisible();
  await expect(list.getByText("打开命令面板", { exact: true })).toBeVisible();
  expect(await readShortcutStatus(dialog)).toBe(`共 ${allCount} 条快捷键，分为 5 个分类`);
  await expect(list.getByText(`共 ${allCount} 条快捷键 · 5 个分类`, { exact: true })).toBeVisible();
  await expect(list.getByRole("button", { name: "清空筛选", exact: true })).toHaveCount(0);

  expectNoErrors(errors);
});

test("搜索中文功能词与按键组合，分类计数同步匹配数并可清除搜索", async ({ page }) => {
  const errors = trackErrors(page);
  const dialog = await openShortcuts(page);
  const list = shortcutList(dialog);
  const search = searchBox(dialog);
  const badge = await readPlatformBadge(dialog);
  const total = badge.total;
  const restoredBefore = await readCategoryCounts(dialog);

  // 中文功能词「保存」
  await search.fill("保存");
  await expect(search).toHaveValue("保存");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(2);
  await expect(list.getByText("保存当前文件", { exact: true })).toBeVisible();
  await expect(list.getByText("保存全部文件", { exact: true })).toBeVisible();
  await expect(list.getByText("打开命令面板", { exact: true })).toHaveCount(0);
  await expect(list.locator("[data-shortcut-category]")).toHaveCount(1);
  expect(await visibleCategoryIds(list)).toEqual(["files"]);
  expect(await readShortcutStatus(dialog)).toBe(`显示 2 / ${total} 条快捷键`);
  await expect(list.getByText(`显示 2 / ${total} 条`, { exact: true })).toBeVisible();
  // 搜索期间分类按钮展示各分类的匹配数（而非默认总数）
  expect(await readCategoryCounts(dialog)).toEqual({
    全部: 2,
    全局与导航: 0,
    文件与编辑: 2,
    资源管理器: 0,
    "Git 与冲突": 0,
    命令面板与选择器: 0,
  });
  // 仅计数变化不会擅自切换分类
  await expect(categoryButton(dialog, "全部")).toHaveAttribute("aria-pressed", "true");
  await expect(categoryButton(dialog, "文件与编辑")).toHaveAttribute("aria-pressed", "false");

  // 用搜索框内的清除按钮恢复
  const clearButton = dialog.getByRole("button", { name: "清除快捷键搜索", exact: true });
  await expect(clearButton).toBeVisible();
  await clearButton.click();
  await expect(search).toHaveValue("");
  await expect(search, "点击清除搜索后焦点应回到搜索框").toBeFocused();
  await expect(clearButton).toHaveCount(0);
  await expect(list.locator("[data-shortcut-category]")).toHaveCount(5);
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(total);
  expect(await readShortcutStatus(dialog)).toBe(`共 ${total} 条快捷键，分为 5 个分类`);
  await expect(list.getByText(`共 ${total} 条快捷键 · 5 个分类`, { exact: true })).toBeVisible();
  expect(await readCategoryCounts(dialog)).toEqual(restoredBefore);
  expect(restoredBefore["全部"]).toBe(total);

  // 旧的命令面板键位 Ctrl+Shift+P 已移除：搜索不再命中任何快捷键，进入空态。
  await search.fill("Ctrl+Shift+P");
  await expect(search).toHaveValue("Ctrl+Shift+P");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(0);
  await expect(emptyCard(dialog)).toBeVisible();
  await expect(shortcutStatus(dialog)).toHaveText("没有找到匹配的快捷键");
  await expect(emptyCard(dialog).getByText("没有找到匹配的快捷键", { exact: true })).toBeVisible();
  await expect(emptyCard(dialog).getByText("没有与“Ctrl+Shift+P”匹配的功能或按键，试试更短的关键词。", { exact: true })).toBeVisible();
  await expect(emptyCard(dialog).getByRole("button", { name: "在全部快捷键中查看", exact: true })).toHaveCount(0);
  await expect(emptyCard(dialog).getByRole("button", { name: "清除搜索与筛选", exact: true })).toBeVisible();
  expect(await readCategoryCounts(dialog)).toEqual({
    全部: 0,
    全局与导航: 0,
    文件与编辑: 0,
    资源管理器: 0,
    "Git 与冲突": 0,
    命令面板与选择器: 0,
  });
  await expect(dialog.locator('[data-shortcut-id="command-palette"]')).toHaveCount(0);
  await expect(dialog.locator('[data-shortcut-id="command-palette-double-shift"]')).toHaveCount(0);

  // 命令面板唯一键位 Shift+Shift：只命中此时唯一命令面板条目，标题/作用域/描述/键帽齐全。
  await search.fill("Shift+Shift");
  await expect(search).toHaveValue("Shift+Shift");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(1);
  const commandPaletteEntry = dialog.locator('[data-shortcut-id="command-palette"]');
  await expect(commandPaletteEntry).toBeVisible();
  await expect(list.getByText("打开命令面板", { exact: true })).toBeVisible();
  await expect(commandPaletteEntry).toContainText("打开命令面板");
  await expect(commandPaletteEntry).toContainText("全局");
  await expect(commandPaletteEntry).toContainText(COMMAND_PALETTE_DESCRIPTION);
  await expect(commandPaletteEntry).toHaveAttribute("data-shortcut-keys", "Shift+Shift");
  expect(await keycapTexts(dialog, "command-palette")).toEqual(["Shift", "Shift"]);
  await expect(dialog.locator('[data-shortcut-id="command-palette-double-shift"]')).toHaveCount(0);
  expect(await readShortcutStatus(dialog)).toBe(`显示 1 / ${total} 条快捷键`);
  await expect(list.getByText(`显示 1 / ${total} 条`, { exact: true })).toBeVisible();
  expect(await visibleCategoryIds(list)).toEqual(["general"]);
  expect(await readCategoryCounts(dialog)).toEqual({
    全部: 1,
    全局与导航: 1,
    文件与编辑: 0,
    资源管理器: 0,
    "Git 与冲突": 0,
    命令面板与选择器: 0,
  });

  // 新增 explorer.search：Ctrl+Shift+E 唯一命中「搜索目录或文件名」，归属资源管理器分类。
  await search.fill("Ctrl+Shift+E");
  await expect(search).toHaveValue("Ctrl+Shift+E");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(1);
  const explorerSearchEntry = dialog.locator('[data-shortcut-id="explorer.search"]');
  await expect(explorerSearchEntry).toBeVisible();
  await expect(list.getByText(EXPLORER_SEARCH_TITLE, { exact: true })).toBeVisible();
  await expect(explorerSearchEntry).toContainText(EXPLORER_SEARCH_TITLE);
  await expect(explorerSearchEntry).toContainText("已打开仓库");
  await expect(explorerSearchEntry).toContainText(EXPLORER_SEARCH_DESCRIPTION);
  await expect(explorerSearchEntry).toHaveAttribute("data-shortcut-keys", "Ctrl+Shift+E");
  expect(await keycapTexts(dialog, "explorer.search")).toEqual(["Ctrl", "Shift", "E"]);
  expect(await readShortcutStatus(dialog)).toBe(`显示 1 / ${total} 条快捷键`);
  await expect(list.getByText(`显示 1 / ${total} 条`, { exact: true })).toBeVisible();
  expect(await visibleCategoryIds(list)).toEqual(["explorer"]);
  expect(await readCategoryCounts(dialog)).toEqual({
    全部: 1,
    全局与导航: 0,
    文件与编辑: 0,
    资源管理器: 1,
    "Git 与冲突": 0,
    命令面板与选择器: 0,
  });
  await expect(dialog.locator('[data-shortcut-id="file.save"]')).toHaveCount(0);
  await expect(dialog.locator('[data-shortcut-id="command-palette"]')).toHaveCount(0);

  // 组合键按 token 连续匹配：Ctrl+S 只返回「保存当前文件」，
  // 不再前缀误命中「保存全部文件」(Ctrl+Shift+S) 或「搜索目录或文件名」(Ctrl+Shift+E)。
  await search.fill("Ctrl+S");
  await expect(search).toHaveValue("Ctrl+S");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(1);
  await expect(dialog.locator('[data-shortcut-id="file.save"]')).toBeVisible();
  await expect(list.getByText("保存当前文件", { exact: true })).toBeVisible();
  await expect(list.getByText("保存全部文件", { exact: true })).toHaveCount(0);
  await expect(dialog.locator('[data-shortcut-id="file.saveAll"]')).toHaveCount(0);
  await expect(dialog.locator('[data-shortcut-id="command-palette"]')).toHaveCount(0);
  await expect(dialog.locator('[data-shortcut-id="explorer.search"]')).toHaveCount(0);
  await expect(dialog.locator('[data-shortcut-id="file.save"]')).toHaveAttribute("data-shortcut-keys", "Ctrl+S");
  expect(await readShortcutStatus(dialog)).toBe(`显示 1 / ${total} 条快捷键`);
  expect(await readCategoryCounts(dialog)).toEqual({
    全部: 1,
    全局与导航: 0,
    文件与编辑: 1,
    资源管理器: 0,
    "Git 与冲突": 0,
    命令面板与选择器: 0,
  });

  // 反向：Ctrl+Shift+S 只命中「保存全部文件」；Ctrl+P 不命中任何快捷键（空态）
  await search.fill("Ctrl+Shift+S");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(1);
  await expect(dialog.locator('[data-shortcut-id="file.saveAll"]')).toBeVisible();
  await expect(dialog.locator('[data-shortcut-id="file.save"]')).toHaveCount(0);
  await expect(dialog.locator('[data-shortcut-id="explorer.search"]')).toHaveCount(0);
  await expect(list.getByText("保存全部文件", { exact: true })).toBeVisible();
  expect(await readShortcutStatus(dialog)).toBe(`显示 1 / ${total} 条快捷键`);

  await search.fill("Ctrl+P");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(0);
  await expect(emptyCard(dialog)).toBeVisible();
  await expect(shortcutStatus(dialog)).toHaveText("没有找到匹配的快捷键");
  await expect(emptyCard(dialog).getByText("没有找到匹配的快捷键", { exact: true })).toBeVisible();
  await expect(emptyCard(dialog).getByText("没有与“Ctrl+P”匹配的功能或按键，试试更短的关键词。", { exact: true })).toBeVisible();

  // 连续子序列匹配：Shift+Tab 命中 Ctrl+Shift+Tab「上一个工作区」
  await search.fill("Shift+Tab");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(1);
  await expect(dialog.locator('[data-shortcut-id="workspace.prev"]')).toBeVisible();
  await expect(dialog.locator('[data-shortcut-id="workspace.next"]')).toHaveCount(0);

  // 再次清除，恢复全部
  await expect(clearButton).toBeVisible();
  await clearButton.click();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await expect(clearButton).toHaveCount(0);
  await expect(list.locator("[data-shortcut-category]")).toHaveCount(5);
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(total);
  expect(await readShortcutStatus(dialog)).toBe(`共 ${total} 条快捷键，分为 5 个分类`);
  await expect(list.getByText(`共 ${total} 条快捷键 · 5 个分类`, { exact: true })).toBeVisible();
  expect(await readCategoryCounts(dialog)).toEqual(restoredBefore);

  expectNoErrors(errors);
});

test("无结果空态提供在全部快捷键中查看与清除搜索筛选", async ({ page }) => {
  const errors = trackErrors(page);
  const dialog = await openShortcuts(page);
  const list = shortcutList(dialog);
  const search = searchBox(dialog);
  const badge = await readPlatformBadge(dialog);
  const total = badge.total;
  const allCount = await categoryCount(dialog, "全部");
  expect(allCount).toBe(total);
  const card = emptyCard(dialog);

  // 1) 先选「资源管理器」，再输入在该分类无匹配、但其他分类有匹配的「保存」
  await categoryButton(dialog, "资源管理器").click();
  await expect(categoryButton(dialog, "资源管理器")).toHaveAttribute("aria-pressed", "true");
  await search.fill("保存");
  await expect(list.locator("[data-shortcut-category]")).toHaveCount(0);
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(0);
  // 可访问性：唯一的 role=status 是列表顶层的 sr-only 文本；可见空态卡片不再带 role=status。
  await expect(shortcutStatus(dialog)).toHaveCount(1);
  await expect(shortcutStatus(dialog)).toHaveText("当前分类「资源管理器」中没有匹配的快捷键");
  await expect(list.locator('[role="status"]')).toHaveCount(1);
  await expect(card).toBeVisible();
  await expect(card).not.toHaveAttribute("role", "status");
  await expect(card.getByText("没有找到匹配的快捷键", { exact: true })).toBeVisible();
  await expect(card.getByText("当前分类「资源管理器」中没有与“保存”匹配的条目，可到全部快捷键中查找。", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "在全部快捷键中查看", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "清除搜索与筛选", exact: true })).toBeVisible();
  await expect(list.getByRole("button", { name: "清空筛选", exact: true })).toHaveCount(0);
  // 空态下分类按钮仍显示各分类匹配数
  expect(await readCategoryCounts(dialog)).toEqual({
    全部: 2,
    全局与导航: 0,
    文件与编辑: 2,
    资源管理器: 0,
    "Git 与冲突": 0,
    命令面板与选择器: 0,
  });

  // 「在全部快捷键中查看」→ 切回全部分类，保留搜索词并显示跨分类结果
  await card.getByRole("button", { name: "在全部快捷键中查看", exact: true }).click();
  await expect(categoryButton(dialog, "全部")).toHaveAttribute("aria-pressed", "true");
  await expect(categoryButton(dialog, "资源管理器")).toHaveAttribute("aria-pressed", "false");
  await expect(search).toHaveValue("保存");
  await expect(card).toHaveCount(0);
  await expect(list.getByText(/没有找到匹配的快捷键/)).toHaveCount(0);
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(2);
  await expect(list.getByText("保存当前文件", { exact: true })).toBeVisible();
  await expect(list.getByText("保存全部文件", { exact: true })).toBeVisible();
  expect(await readShortcutStatus(dialog)).toBe(`显示 2 / ${total} 条快捷键`);
  await expect(list.getByText(`显示 2 / ${total} 条`, { exact: true })).toBeVisible();
  await expect(list.getByRole("button", { name: "在全部快捷键中查看", exact: true })).toHaveCount(0);

  // 2) 再选「资源管理器」+ 完全不匹配关键字 → 所有分类都无匹配，空态不再提供「在全部快捷键中查看」
  await categoryButton(dialog, "资源管理器").click();
  await search.fill("zzz-不存在-快捷键");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(0);
  await expect(shortcutStatus(dialog)).toHaveText("当前分类「资源管理器」中没有匹配的快捷键");
  await expect(card).toBeVisible();
  await expect(card.getByText("没有找到匹配的快捷键", { exact: true })).toBeVisible();
  await expect(card.getByText("没有与“zzz-不存在-快捷键”匹配的功能或按键，试试更短的关键词。", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "在全部快捷键中查看", exact: true })).toHaveCount(0);
  expect(Object.values(await readCategoryCounts(dialog)).every((count) => count === 0)).toBe(true);
  await card.getByRole("button", { name: "清除搜索与筛选", exact: true }).click();
  await expect(search).toHaveValue("");
  await expect(search, "空态点击清除搜索与筛选后焦点应回到搜索框").toBeFocused();
  await expect(categoryButton(dialog, "全部")).toHaveAttribute("aria-pressed", "true");
  await expect(list.locator("[data-shortcut-category]")).toHaveCount(5);
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(total);
  expect(await readShortcutStatus(dialog)).toBe(`共 ${total} 条快捷键，分为 5 个分类`);
  await expect(list.getByText(`共 ${total} 条快捷键 · 5 个分类`, { exact: true })).toBeVisible();
  await expect(list.getByRole("button", { name: "清空筛选", exact: true })).toHaveCount(0);

  // 3) 「全部」分类下无匹配：只提供「清除搜索与筛选」，不出现「在全部快捷键中查看」
  await search.fill("zzz-不存在-快捷键");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(0);
  await expect(shortcutStatus(dialog)).toHaveText("没有找到匹配的快捷键");
  await expect(card).toBeVisible();
  await expect(card.getByText("没有找到匹配的快捷键", { exact: true })).toBeVisible();
  await expect(card.getByText("没有与“zzz-不存在-快捷键”匹配的功能或按键，试试更短的关键词。", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "在全部快捷键中查看", exact: true })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "清除搜索与筛选", exact: true })).toBeVisible();
  await card.getByRole("button", { name: "清除搜索与筛选", exact: true }).click();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await expect(list.locator("[data-shortcut-category]")).toHaveCount(5);
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(total);
  expect(await readShortcutStatus(dialog)).toBe(`共 ${total} 条快捷键，分为 5 个分类`);
  await expect(card).toHaveCount(0);

  expectNoErrors(errors);
});

test("系统设置打开期间双击 Shift、Ctrl+B、Ctrl+S、Ctrl+Shift+E、Ctrl+Shift+P 不泄露，关闭后恢复", async ({ page }) => {
  const errors = trackErrors(page);

  // 准备一个已修改但未保存的文档，用来同时验证 Ctrl+S 不会误保存。
  await page.goto("/tests/fixtures/app.html?documents&changed");
  const editor = page.getByRole("textbox", { name: "文件内容编辑器", exact: true });
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(editor).toBeVisible();
  await editor.fill("const isolated = 1;\n");
  const dirtyMarker = page.locator('[data-tab-id="preview:file.ts"] [aria-label="未保存修改"]');
  await expect(dirtyMarker).toBeVisible();
  const saveCallCount = () =>
    page.evaluate(
      () =>
        (window as unknown as { __fixture: { calls: { command: string }[] } }).__fixture.calls.filter(
          (call) => call.command === "repo_save_text_document",
        ).length,
    );
  expect(await saveCallCount()).toBe(0);

  // 顶栏命令面板按钮：aria-label="命令面板"，键帽为两个 Shift（不再展示 Ctrl+Shift+P）。
  const paletteButton = page.getByRole("button", { name: "命令面板", exact: true });
  await expect(paletteButton).toBeVisible();
  await expect(paletteButton).toHaveAttribute("aria-label", "命令面板");
  await expect(paletteButton.locator("kbd")).toHaveText(["Shift", "Shift"]);

  // 先把左侧切到「工作区」：若 Ctrl+Shift+E 泄露，会切回文件目录并挂载资源管理器搜索框。
  const filesNav = page.getByRole("button", { name: "文件目录", exact: true });
  const changesNav = page.getByRole("button", { name: "工作区", exact: true });
  const explorerSearch = explorerSearchBox(page);
  const settingsButton = page.getByRole("button", { name: "系统设置", exact: true });
  await changesNav.click();
  await expect(changesNav, "准备阶段应已切到工作区视图").toHaveClass(/bg-vsc-active-inactive/);
  await expect(filesNav).not.toHaveClass(/bg-vsc-active-inactive/);
  await expect(explorerSearch, "工作区视图下不应挂载资源管理器搜索框").toHaveCount(0);
  await expect(editor, "切换左侧视图不应关闭已打开的编辑标签").toBeVisible();

  // 打开系统设置并进入快捷键页
  await settingsButton.click();
  const settings = settingsDialog(page);
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "快捷键", exact: true }).click();
  const search = searchBox(settings);
  await expect(search).toBeVisible();
  await search.click();
  await expect(search).toBeFocused();

  const paletteDialog = page.getByRole("dialog", { name: "命令面板", exact: true });
  const branchDialog = page.getByRole("dialog", { name: /分支/ });
  const assertShortcutsBlocked = async (label: string) => {
    await expect(settings, `${label}：设置弹窗仍应保持打开`).toBeVisible();
    await expect(page.getByRole("dialog"), `${label}：设置弹窗打开期间不应出现第二个对话框`).toHaveCount(1);
    await expect(paletteDialog, `${label}：命令面板不应被快捷键唤起`).toHaveCount(0);
    await expect(branchDialog, `${label}：分支选择器不应被快捷键唤起`).toHaveCount(0);
    await expect(search, `${label}：焦点应留在快捷键搜索框`).toBeFocused();
    await expect(search).toHaveValue("");
    await expect(changesNav, `${label}：左侧应仍停留在工作区视图`).toHaveClass(/bg-vsc-active-inactive/);
    await expect(filesNav, `${label}：文件目录视图不应被切换`).not.toHaveClass(/bg-vsc-active-inactive/);
    await expect(explorerSearch, `${label}：资源管理器搜索框不应出现或聚焦`).toHaveCount(0);
    await expect(dirtyMarker, `${label}：未保存标记应保留`).toBeVisible();
    expect(await saveCallCount(), `${label}：不应触发保存`).toBe(0);
  };

  // 1) 双击 Shift（两次按键间隔在 400ms 双击窗口内）
  await tapShiftTwice(page);
  await page.waitForTimeout(250);
  await assertShortcutsBlocked("双击 Shift");

  // 2) Ctrl+B
  await page.keyboard.press("Control+B");
  await page.waitForTimeout(200);
  await assertShortcutsBlocked("Ctrl+B");

  // 3) Ctrl+S 不应触发保存
  await page.keyboard.press("Control+S");
  await page.waitForTimeout(500);
  await assertShortcutsBlocked("Ctrl+S");

  // 4) Ctrl+Shift+E 不应切到文件目录，也不应聚焦资源管理器搜索框
  await page.keyboard.press("Control+Shift+E");
  await page.waitForTimeout(250);
  await assertShortcutsBlocked("Ctrl+Shift+E");

  // 5) Ctrl+Shift+P 已不再绑定命令面板，设置打开期间同样不应泄露
  await page.keyboard.press("Control+Shift+P");
  await page.waitForTimeout(250);
  await assertShortcutsBlocked("Ctrl+Shift+P");

  // 关闭设置后，原有快捷键应恢复正常：双击 Shift 打开命令面板，Ctrl+Shift+P 不再打开。
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(settingsButton, "关闭设置后焦点应归还系统设置按钮").toBeFocused();

  await page.keyboard.press("Control+Shift+P");
  await page.waitForTimeout(300);
  await expect(paletteDialog, "关闭设置后 Ctrl+Shift+P 也不应打开命令面板").toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(changesNav, "Ctrl+Shift+P 不应改变当前视图").toHaveClass(/bg-vsc-active-inactive/);
  await expect(explorerSearch, "Ctrl+Shift+P 不应挂载资源管理器搜索框").toHaveCount(0);

  await tapShiftTwice(page);
  await expect(paletteDialog, "关闭设置后双击 Shift 应正常打开命令面板").toBeVisible();
  // 面板打开后会把焦点交给搜索框；等焦点落稳再按 Esc，避免在挂载同帧内把按键发给 body。
  await expect(paletteDialog.getByRole("combobox", { name: "搜索命令", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(paletteDialog).toHaveCount(0);
  await expect(settings).toHaveCount(0);

  await page.keyboard.press("Control+B");
  await expect(branchDialog, "关闭设置后 Ctrl+B 应正常打开分支选择器").toBeVisible();
  await expect(branchDialog.getByRole("combobox", { name: "搜索分支", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(branchDialog).toHaveCount(0);

  await page.keyboard.press("Control+S");
  await expect.poll(saveCallCount, { message: "关闭设置后 Ctrl+S 应恢复正常保存" }).toBe(1);
  await expect(dirtyMarker, "保存成功后未保存标记应消失").toHaveCount(0);

  // Ctrl+Shift+E：切回文件目录并聚焦资源管理器搜索框（不只是切视图）。
  await page.keyboard.press("Control+Shift+E");
  await expect(changesNav, "Ctrl+Shift+E 应离开工作区视图").not.toHaveClass(/bg-vsc-active-inactive/);
  await expect(filesNav, "Ctrl+Shift+E 应切回文件目录视图").toHaveClass(/bg-vsc-active-inactive/);
  await expect(explorerSearch, "Ctrl+Shift+E 应显示资源管理器搜索框").toBeVisible();
  await expect(explorerSearch, "Ctrl+Shift+E 应聚焦资源管理器搜索框").toBeFocused();
  await expect(explorerSearch).toHaveValue("");
  await expect(dirtyMarker).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  expectNoErrors(errors);
});

test("Esc 关闭系统设置，焦点归还触发按钮并由 Tab 焦点陷阱约束", async ({ page }) => {
  const errors = trackErrors(page);
  const settingsButton = page.getByRole("button", { name: "系统设置", exact: true });
  const dialog = await openShortcuts(page);
  const search = searchBox(dialog);
  await search.fill("保存");
  await expect(search).toHaveValue("保存");

  // Esc 在搜索框聚焦时也应收起整个设置弹窗，并把焦点归还触发按钮
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(settingsButton).toBeVisible();
  await expect(settingsButton, "关闭设置后焦点应归还系统设置按钮").toBeFocused();

  // 再次打开：初始焦点在 dialog；Tab / Shift+Tab 在弹窗首尾之间回环，不逃逸到背景
  await settingsButton.click();
  const reopened = settingsDialog(page);
  await expect(reopened).toBeVisible();
  await expect(reopened, "打开设置后初始焦点应落在 dialog 上").toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(
    reopened.getByRole("button", { name: "关闭", exact: true }),
    "Shift+Tab 应从 dialog 回绕到末尾的关闭按钮",
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    reopened.getByRole("button", { name: "关闭系统设置", exact: true }),
    "Tab 应从末尾回绕到弹窗首个关闭按钮",
  ).toBeFocused();

  // 组件重新挂载，搜索词不残留
  await reopened.getByRole("button", { name: "快捷键", exact: true }).click();
  await expect(searchBox(reopened)).toHaveValue("");
  await expect(shortcutList(reopened).locator("[data-shortcut-category]")).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(reopened).toHaveCount(0);
  await expect(settingsButton).toBeFocused();

  expectNoErrors(errors);
});

test("macOS 键位：Cmd/Option 与保留 Ctrl 的例外，支持 Cmd+S 与 Cmd+Shift+E 精确搜索", async ({ page }) => {
  const errors = trackErrors(page);
  // 在应用脚本执行前模拟 macOS 指纹，让 detectShortcutPlatform() 走 macOS 分支。
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel", configurable: true });
    Object.defineProperty(navigator, "userAgent", {
      get: () => "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
      configurable: true,
    });
  });
  const dialog = await openShortcuts(page);
  const list = shortcutList(dialog);
  const search = searchBox(dialog);
  const badge = await readPlatformBadge(dialog);
  expect(badge.isMac, "模拟 macOS 后平台徽标应显示 macOS 键位").toBe(true);
  expect(badge.text).toBe("macOS 键位 · 39 项");
  const total = badge.total;
  expect(total).toBe(EXPECTED_TOTAL);
  // 分类计数不随平台变化：12 / 4 / 12 / 5 / 6。
  expect(await readCategoryCounts(dialog)).toEqual(EXPECTED_CATEGORY_COUNTS);
  // 搜索框示例在 macOS 上显示 Cmd+S。
  await expect(search).toHaveAttribute("placeholder", searchPlaceholder(true));
  expect(await search.getAttribute("placeholder")).toBe("搜索功能或按键，例如「保存」「Cmd+S」…");

  // 命令面板唯一快捷键为 Shift+Shift（macOS 同样不映射成 Cmd），旧条目已删除。
  expect(await keycapTexts(dialog, "command-palette")).toEqual(["Shift", "Shift"]);
  expect(await joinedKeycaps(dialog, "command-palette")).toBe("Shift+Shift");
  expect(await displayedKeys(dialog, "command-palette")).toBe("Shift+Shift");
  await expect(dialog.locator('[data-shortcut-id="command-palette-double-shift"]')).toHaveCount(0);

  // 新增 explorer.search：macOS 显示 Cmd+Shift+E，键帽为 Cmd / Shift / E，位于资源管理器分组首位。
  expect(await keycapTexts(dialog, "explorer.search")).toEqual(["Cmd", "Shift", "E"]);
  expect(await joinedKeycaps(dialog, "explorer.search")).toBe("Cmd+Shift+E");
  expect(await displayedKeys(dialog, "explorer.search")).toBe("Cmd+Shift+E");
  const explorerSection = list.locator('[data-shortcut-category="explorer"]');
  await expect(explorerSection.locator("[data-shortcut-id]").first()).toHaveAttribute("data-shortcut-id", "explorer.search");
  await expect(explorerSection.getByText(EXPLORER_SEARCH_TITLE, { exact: true })).toBeVisible();
  await expect(explorerSection.getByText("已打开仓库", { exact: true })).toBeVisible();
  await expect(explorerSection.getByText(EXPLORER_SEARCH_DESCRIPTION, { exact: true })).toBeVisible();
  await expect(explorerSection.getByText(EXPLORER_GROUP_DESCRIPTION, { exact: true })).toBeVisible();

  // 常规组合键显示 Cmd / Option
  expect(await joinedKeycaps(dialog, "git.checkout")).toBe("Cmd+B");
  expect(await joinedKeycaps(dialog, "workspace.open")).toBe("Cmd+O");
  expect(await joinedKeycaps(dialog, "git.commit")).toBe("Cmd+Enter");
  expect(await joinedKeycaps(dialog, "view.zoomIn")).toBe("Cmd+=");
  expect(await keycapTexts(dialog, "workspace.jump")).toEqual(["Option", "1…9"]);
  expect(await keycapTexts(dialog, "changes.navigate")).toEqual(["Option", "↑", "Option", "↓"]);
  expect(await displayedKeys(dialog, "tabs.cycle")).toBe("Cmd+PageDown | Cmd+PageUp");

  // macKeyGroups 例外：工作区切换保留 Ctrl+Tab / Ctrl+Shift+Tab；
  // 标签关闭与资源管理器复制 / 剪切 / 粘贴 / 全选保留 Ctrl（系统默认菜单占用 Cmd 组合）。
  expect(await keycapTexts(dialog, "workspace.next")).toEqual(["Ctrl", "Tab"]);
  expect(await displayedKeys(dialog, "workspace.next")).toBe("Ctrl+Tab");
  expect(await keycapTexts(dialog, "workspace.prev")).toEqual(["Ctrl", "Shift", "Tab"]);
  expect(await displayedKeys(dialog, "workspace.prev")).toBe("Ctrl+Shift+Tab");
  expect(await keycapTexts(dialog, "tab.close")).toEqual(["Ctrl", "W"]);
  expect(await displayedKeys(dialog, "tab.close")).toBe("Ctrl+W");
  expect(await keycapTexts(dialog, "explorer.copy")).toEqual(["Ctrl", "C"]);
  expect(await keycapTexts(dialog, "explorer.cut")).toEqual(["Ctrl", "X"]);
  expect(await keycapTexts(dialog, "explorer.paste")).toEqual(["Ctrl", "V"]);
  expect(await keycapTexts(dialog, "explorer.select-all")).toEqual(["Ctrl", "A"]);
  expect(await displayedKeys(dialog, "explorer.copy")).toBe("Ctrl+C");
  expect(await displayedKeys(dialog, "explorer.cut")).toBe("Ctrl+X");
  expect(await displayedKeys(dialog, "explorer.paste")).toBe("Ctrl+V");
  expect(await displayedKeys(dialog, "explorer.select-all")).toBe("Ctrl+A");
  // Delete 键帽文案与平台无关
  expect(await keycapTexts(dialog, "explorer.delete")).toEqual(["Delete"]);
  expect(await keycapTexts(dialog, "explorer.deletePermanent")).toEqual(["Shift", "Delete"]);
  expect(await displayedKeys(dialog, "explorer.deletePermanent")).toBe("Shift+Delete");

  // 命令面板在 macOS 的搜索中同样只由 Shift+Shift 命中。
  await search.fill("Shift+Shift");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(1);
  await expect(dialog.locator('[data-shortcut-id="command-palette"]')).toBeVisible();
  await expect(dialog.locator('[data-shortcut-id="command-palette"]')).toHaveAttribute("data-shortcut-keys", "Shift+Shift");
  expect(await visibleCategoryIds(list)).toEqual(["general"]);

  // Cmd+Shift+E 只命中「搜索目录或文件名」，分类为资源管理器。
  await search.fill("Cmd+Shift+E");
  await expect(search).toHaveValue("Cmd+Shift+E");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(1);
  await expect(dialog.locator('[data-shortcut-id="explorer.search"]')).toBeVisible();
  await expect(list.getByText(EXPLORER_SEARCH_TITLE, { exact: true })).toBeVisible();
  await expect(dialog.locator('[data-shortcut-id="explorer.search"]')).toContainText(EXPLORER_SEARCH_DESCRIPTION);
  await expect(dialog.locator('[data-shortcut-id="explorer.search"]')).toHaveAttribute("data-shortcut-keys", "Cmd+Shift+E");
  await expect(dialog.locator('[data-shortcut-id="command-palette"]')).toHaveCount(0);
  await expect(dialog.locator('[data-shortcut-id="file.save"]')).toHaveCount(0);
  expect(await readShortcutStatus(dialog)).toBe(`显示 1 / ${total} 条快捷键`);
  await expect(list.getByText(`显示 1 / ${total} 条`, { exact: true })).toBeVisible();
  expect(await visibleCategoryIds(list)).toEqual(["explorer"]);
  expect(await readCategoryCounts(dialog)).toEqual({
    全部: 1,
    全局与导航: 0,
    文件与编辑: 0,
    资源管理器: 1,
    "Git 与冲突": 0,
    命令面板与选择器: 0,
  });

  // macOS 上原始 Ctrl 组合仍可通过搜索命中：Ctrl+Shift+E 同样只命中 explorer.search。
  await search.fill("Ctrl+Shift+E");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(1);
  await expect(dialog.locator('[data-shortcut-id="explorer.search"]')).toBeVisible();

  // 已移除的命令面板键位在 macOS 上也不再命中：Cmd+Shift+P / Ctrl+Shift+P 均进入空态。
  await search.fill("Cmd+Shift+P");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(0);
  await expect(emptyCard(dialog)).toBeVisible();
  await expect(shortcutStatus(dialog)).toHaveText("没有找到匹配的快捷键");
  await expect(emptyCard(dialog).getByText("没有与“Cmd+Shift+P”匹配的功能或按键，试试更短的关键词。", { exact: true })).toBeVisible();
  expect(await readCategoryCounts(dialog)).toEqual({
    全部: 0,
    全局与导航: 0,
    文件与编辑: 0,
    资源管理器: 0,
    "Git 与冲突": 0,
    命令面板与选择器: 0,
  });
  await expect(dialog.locator('[data-shortcut-id="command-palette"]')).toHaveCount(0);
  await search.fill("Ctrl+Shift+P");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(0);
  await expect(emptyCard(dialog)).toBeVisible();
  await expect(emptyCard(dialog).getByText("没有与“Ctrl+Shift+P”匹配的功能或按键，试试更短的关键词。", { exact: true })).toBeVisible();

  // Cmd+S 只命中「保存当前文件」，不误中 Cmd+Shift+S「保存全部文件」或 Cmd+Shift+E「搜索目录或文件名」
  await search.fill("Cmd+S");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(1);
  await expect(dialog.locator('[data-shortcut-id="file.save"]')).toBeVisible();
  await expect(list.getByText("保存当前文件", { exact: true })).toBeVisible();
  await expect(dialog.locator('[data-shortcut-id="file.saveAll"]')).toHaveCount(0);
  await expect(dialog.locator('[data-shortcut-id="command-palette"]')).toHaveCount(0);
  await expect(dialog.locator('[data-shortcut-id="explorer.search"]')).toHaveCount(0);
  expect(await readShortcutStatus(dialog)).toBe(`显示 1 / ${total} 条快捷键`);
  expect(await readCategoryCounts(dialog)).toEqual({
    全部: 1,
    全局与导航: 0,
    文件与编辑: 1,
    资源管理器: 0,
    "Git 与冲突": 0,
    命令面板与选择器: 0,
  });

  // macOS 上原始 Ctrl 组合仍可通过搜索命中（Ctrl+S 只命中 file.save）
  await search.fill("Ctrl+S");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(1);
  await expect(dialog.locator('[data-shortcut-id="file.save"]')).toBeVisible();
  await expect(dialog.locator('[data-shortcut-id="file.saveAll"]')).toHaveCount(0);

  // macKeyGroups 展示键也参与精确匹配：Ctrl+Tab 只命中「下一个工作区」
  await search.fill("Ctrl+Tab");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(1);
  await expect(dialog.locator('[data-shortcut-id="workspace.next"]')).toBeVisible();
  await expect(dialog.locator('[data-shortcut-id="workspace.prev"]')).toHaveCount(0);

  // Cmd+Shift+S 只命中「保存全部文件」
  await search.fill("Cmd+Shift+S");
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(1);
  await expect(dialog.locator('[data-shortcut-id="file.saveAll"]')).toBeVisible();
  await expect(dialog.locator('[data-shortcut-id="file.save"]')).toHaveCount(0);
  await expect(dialog.locator('[data-shortcut-id="explorer.search"]')).toHaveCount(0);

  // 清除搜索恢复全量；焦点回到搜索框
  await dialog.getByRole("button", { name: "清除快捷键搜索", exact: true }).click();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await expect(list.locator("[data-shortcut-id]")).toHaveCount(total);
  expect(await readShortcutStatus(dialog)).toBe(`共 ${total} 条快捷键，分为 5 个分类`);
  await expect(list.getByText(`共 ${total} 条快捷键 · 5 个分类`, { exact: true })).toBeVisible();
  expect(await readCategoryCounts(dialog)).toEqual(EXPECTED_CATEGORY_COUNTS);
  await expect(search).toHaveAttribute("placeholder", searchPlaceholder(true));

  expectNoErrors(errors);
});

test("暗色与亮色主题截图：可读配色、可滚动列表且无横向溢出", async ({ page }) => {
  const errors = trackErrors(page);
  const dialog = await openShortcuts(page);
  const list = shortcutList(dialog);
  mkdirSync(SHOT_DIR, { recursive: true });

  // 默认主题应为深色；若环境默认不同则显式通过外观设置切换，保证截图语义正确。
  if ((await page.locator("html").getAttribute("data-theme")) !== "dark") {
    await dialog.getByRole("button", { name: "外观", exact: true }).click();
    await dialog.getByRole("radio", { name: /深色/ }).check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await dialog.getByRole("button", { name: "快捷键", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "快捷键", exact: true })).toBeVisible();
  }
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.waitForTimeout(200);

  const darkTokens = await readVisualTokens(page);
  assertReadable(darkTokens, "dark");
  expect(darkTokens.overflowingEntries, "深色主题下条目不应横向溢出").toEqual([]);
  expect(darkTokens.overflowingKeycaps, "深色主题下键帽不应溢出列表").toBe(0);
  expect(darkTokens.listMetrics.scrollWidth).toBeLessThanOrEqual(darkTokens.listMetrics.clientWidth + 1);
  expect(darkTokens.dialogMetrics.scrollWidth).toBeLessThanOrEqual(darkTokens.dialogMetrics.clientWidth + 1);
  expect(darkTokens.dialogMetrics.scrollHeight).toBeLessThanOrEqual(darkTokens.dialogMetrics.clientHeight + 1);
  expect(darkTokens.pageMetrics.scrollWidth).toBeLessThanOrEqual(darkTokens.pageMetrics.innerWidth + 1);
  await assertScrollableWithoutHorizontalOverflow(dialog);

  // 深色截图（整页 + 弹窗近景）
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(100);
  const darkShot = resolve(SHOT_DIR, "shortcuts-dark.png");
  const darkDialogShot = resolve(SHOT_DIR, "shortcuts-dark-dialog.png");
  await page.screenshot({ path: darkShot });
  await dialog.screenshot({ path: darkDialogShot });
  expect(statSync(darkShot).size, "深色截图应已写入").toBeGreaterThan(20_000);
  expect(statSync(darkDialogShot).size, "深色弹窗截图应已写入").toBeGreaterThan(20_000);

  // 切到亮色主题：系统设置 → 外观 → 亮色，再切回快捷键页
  await dialog.getByRole("button", { name: "外观", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "外观", exact: true })).toBeVisible();
  await dialog.getByRole("radio", { name: /亮色/ }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("git-hunk.theme"))).toBe("light");
  await dialog.getByRole("button", { name: "快捷键", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "快捷键", exact: true })).toBeVisible();
  await expect(list).toBeVisible();
  // 等待颜色过渡结束，避免读取到过渡中间态
  await page.waitForTimeout(300);

  const lightTokens = await readVisualTokens(page);
  assertReadable(lightTokens, "light");
  expect(lightTokens.overflowingEntries, "亮色主题下条目不应横向溢出").toEqual([]);
  expect(lightTokens.overflowingKeycaps, "亮色主题下键帽不应溢出列表").toBe(0);
  expect(lightTokens.listMetrics.scrollWidth).toBeLessThanOrEqual(lightTokens.listMetrics.clientWidth + 1);
  expect(lightTokens.dialogMetrics.scrollWidth).toBeLessThanOrEqual(lightTokens.dialogMetrics.clientWidth + 1);
  expect(lightTokens.dialogMetrics.scrollHeight).toBeLessThanOrEqual(lightTokens.dialogMetrics.clientHeight + 1);
  expect(lightTokens.pageMetrics.scrollWidth).toBeLessThanOrEqual(lightTokens.pageMetrics.innerWidth + 1);
  await assertScrollableWithoutHorizontalOverflow(dialog);

  // 两种主题必须真实换色，而不是只切换了 data-theme 属性。
  expect(lightTokens.dialogBg).not.toBe(darkTokens.dialogBg);
  expect(lightTokens.cardBg).not.toBe(darkTokens.cardBg);
  expect(lightTokens.keyBg).not.toBe(darkTokens.keyBg);
  expect(lightTokens.titleColor).not.toBe(darkTokens.titleColor);
  expect(lightTokens.descColor).not.toBe(darkTokens.descColor);
  expect(lightTokens.searchBg).not.toBe(darkTokens.searchBg);
  expect(relativeLuminance(lightTokens.dialogBg)).toBeGreaterThan(relativeLuminance(darkTokens.dialogBg));
  expect(relativeLuminance(lightTokens.titleColor)).toBeLessThan(relativeLuminance(darkTokens.titleColor));

  // 亮色截图（整页 + 弹窗近景）
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(100);
  const lightShot = resolve(SHOT_DIR, "shortcuts-light.png");
  const lightDialogShot = resolve(SHOT_DIR, "shortcuts-light-dialog.png");
  await page.screenshot({ path: lightShot });
  await dialog.screenshot({ path: lightDialogShot });
  expect(statSync(lightShot).size, "亮色截图应已写入").toBeGreaterThan(20_000);
  expect(statSync(lightDialogShot).size, "亮色弹窗截图应已写入").toBeGreaterThan(20_000);

  expectNoErrors(errors);
});
