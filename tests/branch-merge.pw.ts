import { expect, test } from "@playwright/test";

test("merge selects a source and executes directly from search and branch management", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?merge");
  await expect(page.getByRole("button", { name: "工作区", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "命令面板", exact: true }).click();
  await page.getByPlaceholder("搜索操作…").fill("git.mergeBranch");
  await page.getByRole("option", { name: /合并分支到当前分支/ }).click();
  const dialog = page.getByRole("dialog", { name: "合并分支到当前分支", exact: true });
  await expect(dialog.getByLabel("合并方式")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "下一步", exact: true })).toHaveCount(0);
  await dialog.getByRole("option", { name: /origin\/topic/ }).click();
  await expect(dialog.getByRole("status")).toHaveText("合并成功");
  const calls = await page.evaluate(() => (window as unknown as { __fixture: { calls: { command: string; args: unknown }[] } }).__fixture.calls);
  expect(calls.filter(call => call.command === "repo_merge_branch")).toEqual([{
    command: "repo_merge_branch", args: { workspace: "/fixture/repo", message: "", plan: {
      repository_id: "/fixture/repo/.git", target_ref: "refs/heads/feature/publish", target_oid: "commit1",
      source_ref: "refs/remotes/origin/topic", source_oid: "topic12345678", mode: "normal", relation: "diverged", incoming_count: 2,
    } },
  }]);
  await dialog.getByRole("button", { name: "完成", exact: true }).click();
  await page.getByTitle("点击切换或新建分支").click();
  await page.getByRole("button", { name: "将 topic 合并到当前分支", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("合并成功");
  const after = await page.evaluate(() => (window as unknown as { __fixture: { calls: { command: string; args: { plan?: { source_ref: string } } }[] } }).__fixture.calls);
  expect(after.filter(call => call.command === "repo_merge_branch").map(call => call.args.plan?.source_ref)).toEqual(["refs/remotes/origin/topic", "refs/heads/topic"]);
});
