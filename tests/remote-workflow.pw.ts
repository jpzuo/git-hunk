import { expect, test, type Page } from "@playwright/test";

async function calls(page: Page, command: string) {
  return page.evaluate(
    (command) =>
      (
        window as unknown as {
          __fixture: { calls: { command: string; args: Record<string, unknown> }[] };
        }
      ).__fixture.calls.filter((item) => item.command === command),
    command,
  );
}

async function runCommand(page: Page, id: string) {
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await page.getByPlaceholder("搜索操作…").fill(id);
  await page.locator('[id="command-option-' + id + '"]').click();
}

test("the status bar sync runs fetch, integration and push in one action without a dialog", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/app.html?published");
  const sync = page.getByRole("button", { name: "同步当前分支", exact: true });
  await expect(sync).toBeEnabled();
  await sync.click();

  await expect.poll(async () => (await calls(page, "repo_sync")).length).toBe(1);
  expect((await calls(page, "repo_sync"))[0].args).toMatchObject({ strategy: "merge" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(/已同步/)).toBeVisible();
  // 一键同步不再逐段调用 pull / push 的旧接口。
  expect(await calls(page, "repo_pull_apply")).toHaveLength(0);
  expect(await calls(page, "repo_push_apply")).toHaveLength(0);
});

test("publishing an unpublished branch is one click from the commit area", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await page.getByRole("button", { name: "发布分支", exact: true }).click();

  await expect.poll(async () => (await calls(page, "repo_publish_branch")).length).toBe(1);
  expect((await calls(page, "repo_publish_branch"))[0].args).toMatchObject({ remote: "origin" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(/已发布/)).toBeVisible();
});

test("the advanced pull form still supports an explicit remote, source and strategy", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/app.html?published");
  await runCommand(page, "git.pullAdvanced");

  const pull = page.getByRole("group", { name: "Pull 拉取", exact: true });
  await expect(pull).toBeVisible();
  await pull.getByLabel("远端", { exact: true }).selectOption("origin");
  await pull.getByLabel("来源分支", { exact: true }).fill("main");
  await pull.getByRole("button", { name: "先预览", exact: true }).click();
  await expect(pull.getByText("将 origin/main 拉入 feature/publish", { exact: true })).toBeVisible();
  await pull.getByLabel("整合策略", { exact: true }).selectOption("rebase");
  await pull.getByRole("button", { name: "确认整合", exact: true }).click();
  await expect(pull.getByText("Rebase 成功", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_pull_prepare")).toHaveLength(1);
  await pull.getByRole("button", { name: "完成", exact: true }).click();
});

test("a safe pull runs prepare and integration in one action without a preview step", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/app.html?published");
  await runCommand(page, "git.pullAdvanced");

  const pull = page.getByRole("group", { name: "Pull 拉取", exact: true });
  await expect(pull).toBeVisible();
  await pull.getByLabel("远端", { exact: true }).selectOption("origin");
  await pull.getByLabel("来源分支", { exact: true }).fill("main");
  await pull.getByRole("button", { name: "拉取", exact: true }).click();

  await expect(pull.getByText("Rebase 成功", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_pull_prepare")).toHaveLength(1);
  expect(await calls(page, "repo_pull_apply")).toHaveLength(1);
});

test("a safe push runs prepare and push in one action without a preview step", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published");
  await runCommand(page, "git.pushAdvanced");

  const push = page.getByRole("group", { name: "Push 推送", exact: true });
  await expect(push).toBeVisible();
  await push.getByRole("button", { name: "推送", exact: true }).click();

  await expect(push.getByText("远端推送已成功", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_push_prepare")).toHaveLength(1);
  expect(await calls(page, "repo_push_apply")).toHaveLength(1);
});

test("an unsafe fast-forward pull stops at the plan so the strategy can be changed", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/app.html?published");
  await runCommand(page, "git.pullAdvanced");

  const pull = page.getByRole("group", { name: "Pull 拉取", exact: true });
  await expect(pull).toBeVisible();
  await pull.getByLabel("整合策略", { exact: true }).selectOption("ff_only");
  await pull.getByRole("button", { name: "拉取", exact: true }).click();

  await expect(pull.getByText("分支已分叉，请选择普通合并或 Rebase", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_pull_apply")).toHaveLength(0);
  await pull.getByLabel("整合策略", { exact: true }).selectOption("merge");
  await pull.getByRole("button", { name: "确认整合", exact: true }).click();
  await expect(pull.getByText("Rebase 成功", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_pull_apply")).toHaveLength(1);
});

test("a forced push shows the remote version inside the panel before overwriting", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published");
  await runCommand(page, "git.pushForce");

  const push = page.getByRole("group", { name: "Push 强推（版本检查）", exact: true });
  await expect(push).toBeVisible();
  await expect(push.getByText(/远端版本：remote12/)).toBeVisible();
  expect(await calls(page, "repo_push_apply")).toHaveLength(0);
  await push.getByRole("button", { name: "确认版本检查强推", exact: true }).click();

  await expect.poll(async () => (await calls(page, "repo_push_apply")).length).toBe(1);
  expect((await calls(page, "repo_push_prepare"))[0].args).toMatchObject({ mode: "force" });
  expect((await calls(page, "repo_push_apply"))[0].args).toMatchObject({
    plan: { mode: "force", remote_oid: "remote123456" },
  });
  // 强推确认在面板内完成，不再弹系统原生窗口。
  expect(await calls(page, "plugin:dialog|message")).toHaveLength(0);
  await expect(push.getByText("远端推送已成功", { exact: true })).toBeVisible();
});

test("a sync conflict stops before pushing and offers conflict resolution", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published&sync-conflict");
  const sync = page.getByRole("button", { name: "同步当前分支", exact: true });
  await sync.click();

  await expect.poll(async () => (await calls(page, "repo_sync")).length).toBe(1);
  await expect(page.getByText(/同步失败/)).toBeVisible();
  await expect(page.getByRole("button", { name: "解决冲突", exact: true })).toBeVisible();
  await expect(sync).toBeEnabled();
  expect(await calls(page, "repo_push_apply")).toHaveLength(0);
  expect(await calls(page, "repo_push")).toHaveLength(0);
});

test("a rejected push offers fetch-then-retry instead of forcing", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published&sync-error");
  const sync = page.getByRole("button", { name: "同步当前分支", exact: true });
  await sync.click();

  await expect.poll(async () => (await calls(page, "repo_sync")).length).toBe(1);
  await expect(page.getByText(/同步失败/)).toBeVisible();
  await expect(page.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  await expect(sync).toBeEnabled();
  expect(await calls(page, "repo_push_prepare")).toHaveLength(0);
});

test("failed pull and push requests release the status action", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published&behind&pull-error");
  const pull = page.getByRole("button", { name: "拉取 2 个提交", exact: true });
  await pull.click();
  await expect(page.getByText(/拉取失败/)).toBeVisible();
  await expect(pull).toBeEnabled();

  await page.goto("/tests/fixtures/app.html?published&ahead&push-error");
  const push = page.getByRole("button", { name: "推送 2 个提交", exact: true });
  await push.click();
  await expect(page.getByText(/推送失败/)).toBeVisible();
  await expect(push).toBeEnabled();
});

test("a sync in one workspace neither spins nor disables another workspace", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published&scripts&two-workspaces&sync-delay&sync-error");
  const syncA = page.getByRole("button", { name: "同步当前分支", exact: true });
  await syncA.click();
  await expect.poll(async () => (await calls(page, "repo_sync")).length).toBe(1);
  await expect(syncA).toBeDisabled();
  await expect(syncA.locator("svg")).toHaveClass(/animate-spin/);

  // A 的请求还挂着时切到 B：B 的底栏立即可用且不转圈。
  await page.locator('[data-ws-path="/fixture/other"]').click();
  await expect(page.locator('[data-ws-path="/fixture/other"]')).toHaveClass(/bg-vsc-active-inactive/);
  const syncB = page.getByRole("button", { name: "同步当前分支", exact: true });
  await expect(syncB).toBeEnabled();
  await expect(syncB.locator("svg")).not.toHaveClass(/animate-spin/);

  // 在 A 完成前切回 A：A 自己的进行中状态仍在；释放后恢复正常。
  await page.locator('[data-ws-path="/fixture/repo"]').click();
  await expect(page.locator('[data-ws-path="/fixture/repo"]')).toHaveClass(/bg-vsc-active-inactive/);
  const backToA = page.getByRole("button", { name: "同步当前分支", exact: true });
  await expect(backToA).toBeDisabled();
  await expect(backToA.locator("svg")).toHaveClass(/animate-spin/);
  await page.evaluate(() =>
    (
      window as unknown as { __fixture: { releaseSyncFailure: () => void } }
    ).__fixture.releaseSyncFailure(),
  );
  await expect(backToA).toBeEnabled();
  await expect(backToA.locator("svg")).not.toHaveClass(/animate-spin/);
});

test("a publish in workspace A does not block workspace B and keeps A's own busy state", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/app.html?scripts&two-workspaces&publish-delay");
  const publishA = page.getByRole("button", { name: "发布当前分支", exact: true });
  await publishA.click();
  await expect.poll(async () => (await calls(page, "repo_publish_branch")).length).toBe(1);
  await expect(publishA).toBeDisabled();
  await expect(publishA.locator("svg")).toHaveClass(/animate-spin/);

  // B 不仅不被 A 的 loading 禁用，还能独立发起自己的发布。
  await page.locator('[data-ws-path="/fixture/other"]').click();
  await expect(page.locator('[data-ws-path="/fixture/other"]')).toHaveClass(/bg-vsc-active-inactive/);
  const publishB = page.getByRole("button", { name: "发布当前分支", exact: true });
  await expect(publishB).toBeEnabled();
  await expect(publishB.locator("svg")).not.toHaveClass(/animate-spin/);
  await publishB.click();
  await expect.poll(async () => (await calls(page, "repo_publish_branch")).length).toBe(2);
  expect((await calls(page, "repo_publish_branch")).map((call) => call.args.workspace)).toEqual([
    "/fixture/repo",
    "/fixture/other",
  ]);
  // B 发布成功后自己的 busy 解除，底栏恢复为普通同步入口。
  await expect(page.getByRole("button", { name: "同步当前分支", exact: true })).toBeEnabled();

  // 切回 A：A 之前挂起的发布仍显示进行中，直到它真正结束。
  await page.locator('[data-ws-path="/fixture/repo"]').click();
  await expect(page.locator('[data-ws-path="/fixture/repo"]')).toHaveClass(/bg-vsc-active-inactive/);
  const pendingA = page.getByRole("button", { name: "同步当前分支", exact: true });
  await expect(pendingA).toBeDisabled();
  await expect(pendingA.locator("svg")).toHaveClass(/animate-spin/);

  await page.evaluate(() =>
    (
      window as unknown as { __fixture: { releasePublish: () => void } }
    ).__fixture.releasePublish(),
  );
  await expect(pendingA).toBeEnabled();
  await expect(pendingA.locator("svg")).not.toHaveClass(/animate-spin/);
});

test("several remotes ask which one to publish to and publish nothing on cancel", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/app.html?multiple");
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await page.getByRole("button", { name: "发布分支", exact: true }).click();

  const picker = page.getByRole("dialog", { name: "选择远端", exact: true });
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await calls(page, "repo_publish_branch")).toHaveLength(0);

  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  await picker.getByRole("button", { name: "upstream", exact: true }).click();
  await expect.poll(async () => (await calls(page, "repo_publish_branch")).length).toBe(1);
  expect((await calls(page, "repo_publish_branch"))[0].args).toMatchObject({ remote: "upstream" });
});

test("the main pull entry exposes strategies and runs prepare and apply in two interactions", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await page.getByPlaceholder("搜索操作…").fill("git.pull");
  await page.keyboard.press("Enter");
  const pull = page.getByRole("group", { name: "Pull 拉取", exact: true });
  await expect(pull).toBeVisible();
  await expect(pull.getByLabel("整合策略", { exact: true })).toBeVisible();
  const submit = pull.getByRole("button", { name: "拉取", exact: true });
  await expect(submit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await calls(page, "repo_pull_apply")).length).toBe(1);
  expect(await calls(page, "repo_pull_prepare")).toHaveLength(1);
  await expect(pull.getByText("Rebase 成功", { exact: true })).toBeVisible();
});

test("the main push entry runs prepare and apply in two interactions without a preview page", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await page.getByPlaceholder("搜索操作…").fill("git.push");
  await page.keyboard.press("Enter");
  const push = page.getByRole("group", { name: "Push 推送", exact: true });
  await expect(push).toBeVisible();
  const submit = push.getByRole("button", { name: "推送", exact: true });
  await expect(submit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await calls(page, "repo_push_apply")).length).toBe(1);
  expect(await calls(page, "repo_push_prepare")).toHaveLength(1);
  await expect(push.getByText("远端推送已成功", { exact: true })).toBeVisible();
});

test("force push is an option inside the push entry, not a separate command row", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await page.getByPlaceholder("搜索操作…").fill("强制推送");
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText("推送");
  await options.first().click();
  const layer = page.locator('[data-palette-action="git.push"]');
  await layer.getByText("更多选项", { exact: true }).click();
  await layer.getByLabel("强制推送（force-with-lease）").check();
  await expect(layer.getByRole("button", { name: "查询并预览", exact: true })).toBeVisible();
});
