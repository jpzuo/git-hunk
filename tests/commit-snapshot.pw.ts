import { expect, test, type Page } from "@playwright/test";
const first = "1".repeat(40);
const second = "2".repeat(40);
async function openHistory(page: Page, extra = "") {
  await page.goto(`/tests/fixtures/app.html?snapshot${extra}`);
  await page.getByRole("button", { name: "提交历史", exact: true }).click();
  await expect(page.getByRole("button", { name: "项目快照", exact: true })).toBeEnabled();
}
const calls = (page: Page, command: string) => page.evaluate(command => (window as unknown as { __fixture: { calls: { command: string; args: Record<string, unknown> }[] } }).__fixture.calls.filter(call => call.command === command), command);

test("snapshot is opt-in, browses unchanged historical files and preserves immutable version tabs", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await openHistory(page);
  const snapshotIcon = page.getByRole("button", { name: "项目快照", exact: true });
  await expect(snapshotIcon).toHaveText("");
  await expect(snapshotIcon.locator("..").locator("..")).toContainText("提交详情");
  await expect(page.getByText("本提交变更", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_commit_tree")).toHaveLength(0);
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect.poll(async () => (await calls(page, "repo_commit_file_pair")).length).toBeGreaterThan(0);
  const diff = page.locator(`[data-tab-id="commit:${first}:file.ts"]`);
  await expect(diff).toBeVisible();
  await page.getByRole("button", { name: "项目快照", exact: true }).click();
  const tree = page.getByLabel("项目快照目录", { exact: true });
  await expect(tree.getByText(".hidden", { exact: true })).toBeVisible();
  await expect(page.getByText("snapshot commit 1", { exact: true })).toBeVisible();
  await expect(diff).toHaveCount(0);
  await tree.getByRole("button", { name: "src", exact: true }).click();
  await tree.getByTitle("src/unchanged.ts", { exact: true }).click();
  await expect(page.getByText("historical version 1 — src/unchanged.ts", { exact: true })).toBeVisible();
  await expect(diff).toBeVisible();
  await expect(page.getByRole("button", { name: "外部打开", exact: true })).toHaveCount(0);
  const tab1 = page.locator(`[data-tab-id="commit-preview:${first}:src/unchanged.ts"]`);
  await tab1.click({ button: "right" });
  await expect(page.getByRole("button", { name: "在文件管理器中显示", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "返回本次变更", exact: true }).click();
  await expect(page.getByText("本提交变更", { exact: true })).toBeVisible();
  await expect(page.getByText("snapshot commit 1", { exact: true })).toBeVisible();
  await expect(tab1).toHaveCount(0);
  await page.getByRole("button", { name: "项目快照", exact: true }).click();
  await expect(tree.getByTitle("src/unchanged.ts", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_commit_tree")).toHaveLength(2);
  await page.getByText("snapshot commit 2", { exact: true }).click();
  await expect(page.getByText("本提交变更", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "项目快照", exact: true }).click();
  await tree.getByRole("button", { name: "src", exact: true }).click();
  await tree.getByTitle("src/unchanged.ts", { exact: true }).click();
  await expect(page.getByText("historical version 2 — src/unchanged.ts", { exact: true })).toBeVisible();
  await expect(page.locator(`[data-tab-id="commit-preview:${second}:src/unchanged.ts"]`)).toBeVisible();
  await tab1.click();
  await expect(page.getByText("historical version 1 — src/unchanged.ts", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_read_file")).toHaveLength(0);
  expect(await calls(page, "repo_branch_checkout")).toHaveLength(0);
  expect(errors).toEqual([]);
});

test("returning to history closes the current file and removes the tab strip without closing other files", async ({ page }) => {
  await openHistory(page);
  const sidebar = page.locator("aside");
  await sidebar.getByText("file.ts", { exact: true }).click();
  const diff = page.locator(`[data-tab-id="commit:${first}:file.ts"]`);
  await expect(diff).toBeVisible();
  await page.getByRole("button", { name: "项目快照", exact: true }).click();
  await page.getByLabel("项目快照目录", { exact: true }).getByTitle("deleted.txt", { exact: true }).click();
  const preview = page.locator(`[data-tab-id="commit-preview:${first}:deleted.txt"]`);
  await expect(preview).toBeVisible();
  await expect(diff).toBeVisible();
  await page.getByRole("button", { name: "回到提交历史列表", exact: true }).click();
  await expect(page.getByLabel("提交历史列表", { exact: true })).toBeVisible();
  await expect(page.locator("[data-tab-id]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "复制完整提交 ID", exact: true })).toHaveText("1111111");
  await page.getByRole("button", { name: "返回本次变更", exact: true }).click();
  await sidebar.getByText("file.ts", { exact: true }).click();
  await expect(diff).toBeVisible();
  await expect(preview).toHaveCount(0);
  await page.getByRole("button", { name: "回到提交历史列表", exact: true }).click();
  await expect(page.getByLabel("提交历史列表", { exact: true })).toBeVisible();
  await expect(page.locator("[data-tab-id]")).toHaveCount(0);
});

test("commit metadata copies full values and reports clipboard errors", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openHistory(page);
  // Windows normalizes clipboard newlines to CRLF.
  const readClipboard = async () => (await page.evaluate(() => navigator.clipboard.readText())).split(String.fromCharCode(13)).join("");
  await page.getByRole("button", { name: "复制完整提交 ID", exact: true }).click();
  await expect.poll(readClipboard).toBe(first);
  await expect(page.getByText("已复制提交 ID", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "复制完整提交描述", exact: true }).click();
  await expect.poll(readClipboard).toBe("selected commit details\n\nFull commit body\n");
  await page.getByRole("button", { name: "复制作者信息", exact: true }).click();
  await expect.poll(readClipboard).toBe("Snapshot Author <test@example.com>");
  const timestamp = page.getByRole("button", { name: "复制提交时间", exact: true });
  const visibleTimestamp = await timestamp.innerText();
  await timestamp.click();
  await expect.poll(readClipboard).toBe(visibleTimestamp);
  await page.getByRole("button", { name: "项目快照", exact: true }).click();
  await page.getByRole("button", { name: "复制完整提交 ID", exact: true }).click();
  await expect.poll(readClipboard).toBe(first);
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: () => Promise.reject(new Error("clipboard unavailable")) });
  });
  await page.getByRole("button", { name: "复制完整提交描述", exact: true }).click();
  await expect(page.getByText("复制失败，请重试", { exact: true })).toBeVisible();
  await expect.poll(readClipboard).toBe(first);
});

test("snapshot previews Markdown and images, reports unavailable previews and supports retry", async ({ page }) => {
  await openHistory(page, "&tree-error&preview-error");
  await page.getByRole("button", { name: "项目快照", exact: true }).click();
  const tree = page.getByLabel("项目快照目录", { exact: true });
  await expect(tree.getByRole("alert")).toContainText("tree unavailable");
  await tree.getByRole("button", { name: "重试", exact: true }).click();
  await tree.getByTitle("deleted.txt", { exact: true }).click();
  await expect(page.getByText("Error: blob unavailable", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByText("historical version 1 — deleted.txt", { exact: true })).toBeVisible();
  await tree.getByTitle("README.md", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "Historical README", exact: true })).toBeVisible();
  await tree.getByTitle("image.png", { exact: true }).click();
  await expect(page.getByRole("img", { name: "image.png", exact: true })).toHaveAttribute("src", new RegExp("^data:image/png;base64,"));
  await tree.getByTitle("large.dat", { exact: true }).click();
  await expect(page.getByText("无法在内置视图中预览此文件", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "在系统默认应用中打开", exact: true })).toHaveCount(0);
  expect(await calls(page, "repo_read_file")).toHaveLength(0);
});

test("late snapshot directory and preview responses cannot replace the newly selected view", async ({ page }) => {
  await openHistory(page, "&slow-tree");
  await page.getByRole("button", { name: "项目快照", exact: true }).click();
  await expect.poll(async () => (await calls(page, "repo_commit_tree")).length).toBe(1);
  await page.getByText("snapshot commit 2", { exact: true }).click();
  await page.evaluate(() => (window as unknown as { __fixture: { releaseSnapshot: () => void } }).__fixture.releaseSnapshot());
  await expect(page.getByText("本提交变更", { exact: true })).toBeVisible();
  await expect(page.getByLabel("项目快照目录", { exact: true })).toHaveCount(0);
  await openHistory(page, "&slow-preview");
  await page.getByRole("button", { name: "项目快照", exact: true }).click();
  const tree = page.getByLabel("项目快照目录", { exact: true });
  await tree.getByTitle("deleted.txt", { exact: true }).click();
  await expect.poll(async () => (await calls(page, "repo_commit_file_preview")).length).toBe(1);
  await tree.getByTitle(".hidden", { exact: true }).click();
  await expect(page.getByText("historical version 1 — .hidden", { exact: true })).toBeVisible();
  await page.evaluate(() => (window as unknown as { __fixture: { releaseSnapshot: () => void } }).__fixture.releaseSnapshot());
  await expect(page.getByText("historical version 1 — .hidden", { exact: true })).toBeVisible();
  await expect(page.getByText("historical version 1 — deleted.txt", { exact: true })).toHaveCount(0);
});

test("empty snapshots show a clear empty state", async ({ page }) => {
  await openHistory(page, "&empty-tree");
  await page.getByRole("button", { name: "项目快照", exact: true }).click();
  await expect(page.getByText("该提交的项目快照为空", { exact: true })).toBeVisible();
});

test("switching workspaces resets snapshot mode and isolates directory caches and pending previews", async ({ page }) => {
  await openHistory(page, "&two-workspaces&slow-preview");
  await page.getByRole("button", { name: "项目快照", exact: true }).click();
  const tree = page.getByLabel("项目快照目录", { exact: true });
  await tree.getByTitle("deleted.txt", { exact: true }).click();
  await expect.poll(async () => (await calls(page, "repo_commit_file_preview")).length).toBe(1);
  await page.locator('[data-ws-path="/fixture/other"]').click();
  await page.getByRole("button", { name: "提交历史", exact: true }).click();
  await expect(page.getByText("本提交变更", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "项目快照", exact: true }).click();
  await expect(tree.getByTitle("other.txt", { exact: true })).toBeVisible();
  await expect(tree.getByTitle("deleted.txt", { exact: true })).toHaveCount(0);
  await tree.getByTitle("other.txt", { exact: true }).click();
  await expect(page.getByText("historical version 1 — other.txt", { exact: true })).toBeVisible();
  await page.evaluate(() => (window as unknown as { __fixture: { releaseSnapshot: () => void } }).__fixture.releaseSnapshot());
  await expect(page.getByText("historical version 1 — other.txt", { exact: true })).toBeVisible();
  await expect(page.getByText("historical version 1 — deleted.txt", { exact: true })).toHaveCount(0);
  expect((await calls(page, "repo_commit_tree")).map(call => call.args.workspace)).toEqual(["/fixture/repo", "/fixture/other"]);
  await page.locator('[data-ws-path="/fixture/repo"]').click();
  await expect(page.getByText("本提交变更", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "项目快照", exact: true })).toBeEnabled();
});
