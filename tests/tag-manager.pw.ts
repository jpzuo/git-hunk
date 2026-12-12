import { expect, test, type Page } from "@playwright/test";

const calls = (page: Page, command: string) => page.evaluate(command =>
  (window as unknown as { __fixture: { calls: { command: string }[] } }).__fixture.calls.filter(call => call.command === command), command);

async function openTags(page: Page) {
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "命令面板", exact: true });
  await palette.getByRole("combobox", { name: "搜索命令", exact: true }).fill("git.viewTags");
  await palette.getByRole("listbox").getByRole("option").first().click();
  const manager = page.getByRole("dialog", { name: "标签管理", exact: true });
  await expect(manager).toBeVisible();
  return manager;
}

test("tag management opens independently without navigating away and supports filtering and dismissal", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?snapshot");
  await expect(page.getByRole("button", { name: "文件目录", exact: true })).toBeVisible();
  expect(await calls(page, "repo_history")).toHaveLength(0);
  const manager = await openTags(page);
  const filter = manager.getByPlaceholder("过滤标签名称、说明或提交...");
  await expect(filter).toBeFocused();
  await expect(manager.getByText("v1.0.0", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_history")).toHaveLength(0);
  await filter.fill("v2");
  await expect(manager.getByText("v2.0.0", { exact: true })).toBeVisible();
  await expect(manager.getByText("v1.0.0", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(manager).toHaveCount(0);
  expect(await calls(page, "repo_history")).toHaveLength(0);
  await openTags(page);
  await manager.getByRole("button", { name: "关闭标签管理 (Esc)", exact: true }).click();
  await expect(manager).toHaveCount(0);
});

test("history has no tag management toolbar and the palette can open a tag's commit", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?snapshot");
  await page.getByRole("button", { name: "提交历史", exact: true }).click();
  await expect(page.getByRole("button", { name: "项目快照", exact: true })).toBeEnabled();
  await expect(page.getByTitle("查看与管理 Git 标签", { exact: true })).toHaveCount(0);
  await expect(page.getByTitle("筛选提交历史的分支范围", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_tags")).toHaveLength(0);
  await expect(page.getByRole("button", { name: "在 1111111 上新建标签", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "文件目录", exact: true }).click();
  const manager = await openTags(page);
  await manager.getByText("v2.0.0", { exact: true }).hover();
  await manager.getByRole("button", { name: "在提交历史图中定位并查看该提交", exact: true }).click();
  await expect(manager).toHaveCount(0);
  await expect(page.getByRole("button", { name: "复制完整提交 ID", exact: true })).toHaveText("2222222");
  await expect(page.getByText("本提交变更", { exact: true })).toBeVisible();
});
