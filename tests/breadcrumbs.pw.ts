import { expect, test, type Page } from "@playwright/test";

const calls = (page: Page, command: string) => page.evaluate(command => (window as unknown as { __fixture: { calls: { command: string }[] } }).__fixture.calls.filter(call => call.command === command), command);
const picker = (page: Page) => page.getByRole("dialog", { name: "路径导航", exact: true });
const breadcrumbs = (page: Page) => page.getByLabel("文件路径", { exact: true });
async function openFile(page: Page, extra = "") {
  await page.goto(`/tests/fixtures/app.html?reveal&breadcrumbs${extra}`);
  await page.locator("aside").getByText("目录 #1", { exact: true }).click();
  await page.locator("aside").getByText("测试 文件.txt", { exact: true }).click();
  await expect(page.getByText("preview: 目录 #1/测试 文件.txt", { exact: true })).toBeVisible();
}

test("file breadcrumbs browse siblings and nested folders inside the app", async ({ page }) => {
  await openFile(page);
  await breadcrumbs(page).getByRole("button", { name: "浏览 测试 文件.txt 的同级目录和文件", exact: true }).click();
  await expect(picker(page).getByRole("option")).toHaveCount(3);
  await expect(picker(page).getByRole("option").first()).toHaveText("子目录");
  await picker(page).getByRole("option", { name: "同级.txt", exact: true }).click();
  await expect(page.getByText("preview: 目录 #1/同级.txt", { exact: true })).toBeVisible();
  await expect(picker(page)).toHaveCount(0);
  await breadcrumbs(page).getByRole("button", { name: "浏览 目录 #1 的同级目录和文件", exact: true }).click();
  await expect(picker(page).getByRole("option", { name: "其他目录", exact: true })).toBeVisible();
  await picker(page).getByRole("option", { name: "目录 #1", exact: true }).click();
  await picker(page).getByRole("option", { name: "子目录", exact: true }).click();
  await picker(page).getByRole("option", { name: "nested.txt", exact: true }).click();
  await expect(page.getByText("preview: 目录 #1/子目录/nested.txt", { exact: true })).toBeVisible();
  await expect(page.locator('aside [data-file-path="目录 #1/子目录/nested.txt"]')).toBeVisible();
  expect(await calls(page, "system_reveal_in_explorer")).toHaveLength(0);
  expect(await calls(page, "system_open_file")).toHaveLength(0);
});

test("breadcrumb picker supports search, keyboard navigation, dismissal and directory retry", async ({ page }) => {
  await openFile(page, "&directory-error");
  const fileSegment = breadcrumbs(page).getByRole("button", { name: "浏览 测试 文件.txt 的同级目录和文件", exact: true });
  await fileSegment.click();
  const search = picker(page).getByRole("textbox", { name: "搜索同级文件或目录", exact: true });
  await expect(search).toBeFocused();
  await search.fill("does-not-exist");
  await expect(picker(page).getByText("没有匹配的文件或目录", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  await expect(fileSegment).toBeFocused();
  await fileSegment.click();
  await search.fill("同级");
  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(page.getByText("preview: 目录 #1/同级.txt", { exact: true })).toBeVisible();
  const rootSegment = breadcrumbs(page).getByRole("button", { name: "浏览 repo 的同级目录和文件", exact: true });
  await rootSegment.click();
  await picker(page).getByRole("option", { name: "其他目录", exact: true }).click();
  await expect(picker(page).getByRole("alert")).toContainText("directory temporarily unavailable");
  await picker(page).getByRole("button", { name: "重试", exact: true }).click();
  await expect(picker(page).getByText("空目录", { exact: true })).toBeVisible();
  await picker(page).getByRole("button", { name: "返回上级目录", exact: true }).click();
  await expect(picker(page).getByRole("option", { name: "root.txt", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await expect(picker(page)).toHaveCount(0);
  await expect(breadcrumbs(page).getByRole("button", { name: /浏览/ })).toHaveCount(0);
  expect(await calls(page, "system_reveal_in_explorer")).toHaveLength(0);
});

test("commit diffs and snapshots have inert breadcrumb paths", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?snapshot");
  await page.getByRole("button", { name: "提交历史", exact: true }).click();
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(breadcrumbs(page).getByText("file.ts", { exact: true })).toBeVisible();
  await breadcrumbs(page).getByText("file.ts", { exact: true }).click();
  await expect(breadcrumbs(page).getByRole("button", { name: /浏览/ })).toHaveCount(0);
  await expect(picker(page)).toHaveCount(0);
  await page.getByRole("button", { name: "项目快照", exact: true }).click();
  await page.getByLabel("项目快照目录", { exact: true }).getByTitle("deleted.txt", { exact: true }).click();
  await breadcrumbs(page).getByText("deleted.txt", { exact: true }).click();
  await expect(breadcrumbs(page).getByRole("button", { name: /浏览/ })).toHaveCount(0);
  await expect(picker(page)).toHaveCount(0);
  expect(await calls(page, "repo_read_dir")).toHaveLength(1);
  expect(await calls(page, "system_reveal_in_explorer")).toHaveLength(0);
});
