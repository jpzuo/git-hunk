import { expect, test } from "@playwright/test";

const explorerPanel = (page: import("@playwright/test").Page) => page.locator('[data-panel="explorer"]');
const explorerSearch = (page: import("@playwright/test").Page) =>
  page.getByRole("textbox", { name: "搜索目录或文件名", exact: true });

test("Ctrl+Shift+E 聚焦并选中资源管理器搜索框，输入后按名称搜索且 Esc 清空", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/tests/fixtures/app.html?explorer");
  const panel = explorerPanel(page);
  const search = explorerSearch(page);
  await expect(search).toBeVisible();

  // 先输入查询并让搜索框失焦，验证快捷键会全选已有文本，直接键入可替换。
  await search.fill("README");
  await expect(panel.getByText(/命中 1 项/)).toBeVisible();
  await panel.getByText("资源管理器", { exact: true }).click();
  await expect(search).not.toBeFocused();

  await page.keyboard.press("Control+Shift+E");
  await expect(search).toBeFocused();
  await expect
    .poll(() => search.evaluate((input: HTMLInputElement) => ({
      value: input.value,
      start: input.selectionStart,
      end: input.selectionEnd,
    })))
    .toEqual({ value: "README", start: 0, end: 6 });

  await page.keyboard.type("file");
  await expect(search).toHaveValue("file");
  await expect(panel.getByText(/命中 1 项/)).toBeVisible();
  await expect(panel.getByText("file.ts", { exact: true }).first()).toBeVisible();

  // 搜索框内 Esc 仍只清空文本并回到目录树，不关闭面板。
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(panel.getByText("README.md", { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("从其它视图通过 Ctrl+Shift+E 或命令面板打开资源管理器搜索并保持聚焦", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/tests/fixtures/app.html?explorer");
  const panel = explorerPanel(page);
  const search = explorerSearch(page);
  await expect(panel).toBeVisible();

  // 1) 从非文件目录视图按快捷键：切回文件目录并聚焦搜索框。
  await page.getByRole("button", { name: "提交历史", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await page.keyboard.press("Control+Shift+E");
  await expect(panel).toBeVisible();
  await expect(search).toBeFocused();
  await page.keyboard.type("file");
  await expect(panel.getByText(/命中 1 项/)).toBeVisible();
  await expect(panel.getByText("file.ts", { exact: true }).first()).toBeVisible();

  // 2) 从命令面板执行 explorer.search：面板关闭后的焦点恢复不能抢走搜索框焦点。
  await page.getByRole("button", { name: "提交历史", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "命令面板", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "命令面板", exact: true });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox", { name: "搜索命令", exact: true }).fill("explorer.search");
  await page.keyboard.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(search).toBeFocused();
  await page.keyboard.type("README");
  await expect(panel.getByText(/命中 1 项/)).toBeVisible();
  await expect(panel.getByText("README.md", { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});
