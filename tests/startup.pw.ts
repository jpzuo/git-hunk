import { expect, test, type Page } from "@playwright/test";

async function calls(page: Page, command: string) {
  return page.evaluate(command => (window as unknown as { __startup: { calls: { command: string; args: Record<string, unknown> }[] } }).__startup.calls.filter(item => item.command === command), command);
}

test("StrictMode restores only the active workspace and keeps lazy session labels across navigation", async ({ page }) => {
  await page.goto("/tests/fixtures/startup.html?count=10");
  await expect(page.locator("[data-ws-path]")).toHaveCount(10);
  await expect(page.getByText("正在读取 Git 文件状态…", { exact: true })).toBeVisible();
  await expect(page.getByText("README.md", { exact: true })).toBeVisible();
  expect((await calls(page, "workspace_activate")).map(call => call.args.path)).toEqual(["/startup/active"]);
  expect(await calls(page, "repo_status")).toHaveLength(1);
  for (const command of ["repo_history", "repo_branches", "repo_stashes", "repo_tags", "catalog_list", "repo_discover_scripts", "repo_discover"]) expect(await calls(page, command)).toHaveLength(0);
  await page.locator('[data-ws-path="/startup/other-7"]').getByTitle("关闭工作区 (Ctrl+W)").click();
  await expect(page.locator("[data-ws-path]")).toHaveCount(9);
  expect(await calls(page, "workspace_close")).toHaveLength(0);
  await page.evaluate(() => (window as unknown as { __startup: { releaseStatus: () => void } }).__startup.releaseStatus());
  await expect(page.getByText("正在读取 Git 文件状态…", { exact: true })).toHaveCount(0);
  await page.locator('[data-ws-path="/startup/slow"]').click();
  await expect.poll(async () => (await calls(page, "repo_status")).map(call => call.args.workspace)).toEqual(["/startup/active", "/startup/slow"]);
  await page.locator('[data-ws-path="/startup/active"]').click();
  await expect.poll(async () => (await calls(page, "repo_status")).length).toBe(3);
  expect((await calls(page, "workspace_activate")).map(call => call.args.path)).toEqual(["/startup/active", "/startup/slow", "/startup/active"]);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("git-hunk.open-workspaces")!))).toHaveLength(9);

  await page.evaluate(() => (window as unknown as { __startup: { holdActivation: (path: string) => void } }).__startup.holdActivation("/startup/slow"));
  await page.locator('[data-ws-path="/startup/slow"]').click();
  await expect.poll(async () => (await calls(page, "workspace_activate")).length).toBe(4);
  await page.locator('[data-ws-path="/startup/other-0"]').click();
  await page.evaluate(() => (window as unknown as { __startup: { releaseActivation: () => void } }).__startup.releaseActivation());
  await expect.poll(async () => (await calls(page, "repo_status")).map(call => call.args.workspace)).toEqual(["/startup/active", "/startup/slow", "/startup/active", "/startup/other-0"]);
  expect(await page.evaluate(() => localStorage.getItem("git-hunk.active-workspace"))).toBe("/startup/other-0");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("git-hunk.open-workspaces")!))).toHaveLength(9);
});
