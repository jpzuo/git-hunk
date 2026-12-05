import { expect, test, type Page } from "@playwright/test";

async function calls(page: Page, command: string) {
  return page.evaluate(command => (window as unknown as { __fixture: { calls: { command: string; args: Record<string, unknown> }[] } }).__fixture.calls.filter(item => item.command === command), command);
}
async function command(page: Page, id: string) {
  await page.keyboard.press("Control+Shift+P");
  await page.getByPlaceholder("输入命令名，或直接描述你想做什么…").fill(id);
  await page.getByRole("button", { name: id === "git.pullRebase" ? /Git: Pull \(Rebase\)/ : /Git: Push \(Force with Lease\)/ }).click();
}

test("remote workflows share explicit targets, preserve parameters and stop between sync stages", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?multiple");
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  const publish = page.getByRole("dialog", { name: "发布分支", exact: true });
  await publish.getByLabel("远端", { exact: true }).selectOption("upstream");
  await publish.getByLabel("目标分支", { exact: true }).fill("review/topic");
  await expect(publish.getByLabel("推送成功后设置上游")).toBeChecked();
  await publish.getByRole("button", { name: "查询并预览", exact: true }).click();
  await expect(publish.getByText("feature/publish → upstream/review/topic", { exact: true })).toBeVisible();
  await publish.getByRole("button", { name: "上一步", exact: true }).click();
  await expect(publish.getByLabel("目标分支", { exact: true })).toHaveValue("review/topic");
  await publish.getByRole("button", { name: "查询并预览", exact: true }).click();
  await publish.getByRole("button", { name: "确认推送", exact: true }).click();
  await expect(publish.getByText("远端推送已成功", { exact: true })).toBeVisible();
  expect((await calls(page, "repo_push_apply"))[0].args).toMatchObject({ workspace: "/fixture/repo", plan: { remote: "upstream", branch: "review/topic", set_upstream: true, mode: "normal" } });
  await publish.getByRole("button", { name: "完成", exact: true }).click();

  await command(page, "git.pullRebase");
  const pull = page.getByRole("dialog", { name: "Pull 拉取", exact: true });
  await expect(pull.getByLabel("整合策略", { exact: true })).toHaveValue("rebase");
  await pull.getByLabel("远端", { exact: true }).selectOption("origin");
  await pull.getByLabel("来源分支", { exact: true }).fill("main");
  await pull.getByRole("button", { name: "获取并预览", exact: true }).click();
  await expect(pull.getByText("将 origin/main 拉入 feature/publish", { exact: true })).toBeVisible();
  await pull.getByLabel("整合策略", { exact: true }).selectOption("ff_only");
  await expect(pull.getByRole("button", { name: "确认整合", exact: true })).toBeDisabled();
  await pull.getByLabel("整合策略", { exact: true }).selectOption("rebase");
  await pull.getByRole("button", { name: "确认整合", exact: true }).click();
  await expect(pull.getByText("Rebase 成功", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_pull_prepare")).toHaveLength(1);
  expect((await calls(page, "repo_pull_apply"))[0].args).toMatchObject({ plan: { remote: "origin", branch: "main", strategy: "rebase", merge: { source_oid: "remote123456" } } });
  await pull.getByRole("button", { name: "完成", exact: true }).click();

  await command(page, "git.pushForce");
  const force = page.getByRole("dialog", { name: "Push 强推（版本检查）", exact: true });
  await force.getByRole("button", { name: "查询并预览", exact: true }).click();
  await expect(force.getByText(/远端版本：remote12/)).toBeVisible();
  await force.getByRole("button", { name: "确认版本检查强推", exact: true }).click();
  await expect(force.getByText("远端推送已成功", { exact: true })).toBeVisible();
  expect((await calls(page, "repo_push_apply"))[1].args).toMatchObject({ plan: { mode: "force", remote_oid: "remote123456", set_upstream: false } });
  await force.getByRole("button", { name: "完成", exact: true }).click();

  await page.getByRole("button", { name: "同步当前分支", exact: true }).click();
  const sync = page.getByRole("dialog", { name: "同步：先 Pull，再确认 Push", exact: true });
  await sync.getByRole("button", { name: "获取并预览", exact: true }).click();
  await sync.getByRole("button", { name: "确认整合", exact: true }).click();
  await expect(sync.getByRole("button", { name: "继续确认 Push", exact: true })).toBeVisible();
  expect(await calls(page, "repo_push_apply")).toHaveLength(2);
  await sync.getByRole("button", { name: "继续确认 Push", exact: true }).click();
  const syncPush = page.getByRole("dialog", { name: "Push 推送", exact: true });
  await expect(syncPush.getByRole("button", { name: "查询并预览", exact: true })).toBeVisible();
  expect(await calls(page, "repo_push_apply")).toHaveLength(2);
});
