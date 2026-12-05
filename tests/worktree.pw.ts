import { test, expect } from "@playwright/test";

test("create a worktree from the command palette without opening it", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?changed");
  await expect(page.getByRole("button", { name: "工作区", exact: true })).toBeVisible();
  await page.keyboard.press("Control+Shift+P");
  await page.getByPlaceholder("输入命令名，或直接描述你想做什么…").fill("worktree");
  await page.getByRole("button", { name: /Git: Create Worktree/ }).click();
  const dialog = page.getByRole("dialog", { name: "创建工作树", exact: true });
  await dialog.getByLabel("创建方式").selectOption("existing_branch");
  await expect(dialog.getByRole("option", { name: /main.*已占用/ })).toBeDisabled();
  await dialog.getByLabel("创建方式").selectOption("new_branch");
  await dialog.getByLabel("新分支名称").fill("feature/login");
  await dialog.getByRole("button", { name: "下一步", exact: true }).click();
  await expect(dialog.getByLabel("目标目录", { exact: false })).toHaveValue("/fixture/repo-feature-login");
  await dialog.getByLabel("创建后打开").uncheck();
  await dialog.getByRole("button", { name: "下一步", exact: true }).click();
  await expect(dialog.getByText("HEAD · abc12345", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "上一步", exact: true }).click();
  await expect(dialog.getByLabel("目标目录", { exact: false })).toHaveValue("/fixture/repo-feature-login");
  await dialog.getByRole("button", { name: "下一步", exact: true }).click();
  await dialog.getByRole("button", { name: "创建工作树", exact: true }).click();
  await expect(dialog.getByText("工作树已创建", { exact: true })).toBeVisible();
  const calls = await page.evaluate(() => (window as unknown as { __fixture: { calls: { command: string; args: unknown }[] } }).__fixture.calls);
  expect(calls.filter(call => call.command === "repo_worktree_create")).toEqual([{
    command: "repo_worktree_create",
    args: {
      workspace: "/fixture/repo", group: "project",
      plan: { input: { mode: "new_branch", branch: "feature/login", start_ref: "HEAD", path: "/fixture/repo-feature-login" },
        repository_id: "/fixture/repo/.git", reference: "refs/heads/feature/login", oid: "abc123456789" },
    },
  }]);
  expect(calls.filter(call => call.command === "workspace_open" && (call.args as { path: string }).path === "/fixture/repo-feature-login")).toHaveLength(0);
});
