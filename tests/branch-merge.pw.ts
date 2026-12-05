import { expect, test } from "@playwright/test";

test("merge confirmation preserves direction and parameters from palette and branch manager", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?merge");
  await expect(page.getByRole("button", { name: "工作区", exact: true })).toBeVisible();
  await page.keyboard.press("Control+Shift+P");
  await page.getByPlaceholder("输入命令名，或直接描述你想做什么…").fill("git.mergeBranch");
  await page.getByRole("button", { name: /Git: Merge Branch into/ }).click();
  const dialog = page.getByRole("dialog", { name: "合并分支到当前分支", exact: true });
  await dialog.getByLabel("来源分支", { exact: true }).selectOption("refs/remotes/origin/topic");
  await dialog.getByLabel("合并方式").selectOption("no_ff");
  await dialog.getByRole("button", { name: "下一步", exact: true }).click();
  await expect(dialog.getByText("将 origin/topic 合入 feature/publish", { exact: true })).toBeVisible();
  await dialog.getByLabel("合并提交信息").fill("Integrate topic");
  await dialog.getByRole("button", { name: "上一步", exact: true }).click();
  await expect(dialog.getByLabel("来源分支", { exact: true })).toHaveValue("refs/remotes/origin/topic");
  await expect(dialog.getByLabel("合并方式")).toHaveValue("no_ff");
  await dialog.getByRole("button", { name: "下一步", exact: true }).click();
  await expect(dialog.getByLabel("合并提交信息")).toHaveValue("Integrate topic");
  await dialog.getByRole("button", { name: "合并到 feature/publish", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("合并成功");
  const calls = await page.evaluate(() => (window as unknown as { __fixture: { calls: { command: string; args: unknown }[] } }).__fixture.calls);
  expect(calls.filter(call => call.command === "repo_merge_branch")).toEqual([{
    command: "repo_merge_branch", args: { workspace: "/fixture/repo", message: "Integrate topic", plan: {
      repository_id: "/fixture/repo/.git", target_ref: "refs/heads/feature/publish", target_oid: "commit1",
      source_ref: "refs/remotes/origin/topic", source_oid: "topic12345678", mode: "no_ff", relation: "diverged", incoming_count: 2,
    } },
  }]);
  await dialog.getByRole("button", { name: "完成", exact: true }).click();
  await page.keyboard.press("Control+b");
  // Ctrl+B is checkout; use its close button, then the status bar opens management.
  await page.getByRole("dialog", { name: "切换分支", exact: true }).getByRole("button", { name: /关闭/ }).click();
  await page.getByTitle("点击切换或新建分支").click();
  await page.getByRole("button", { name: "将 topic 合并到当前分支", exact: true }).click();
  await expect(dialog.getByLabel("来源分支", { exact: true })).toHaveValue("refs/heads/topic");
});
