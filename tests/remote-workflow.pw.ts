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
  await page.getByPlaceholder("搜索操作，例如：合并分支、拉取、提交…").fill(id);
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

  const pull = page.getByRole("dialog", { name: "Pull 拉取", exact: true });
  await expect(pull).toBeVisible();
  await pull.getByLabel("远端", { exact: true }).selectOption("origin");
  await pull.getByLabel("来源分支", { exact: true }).fill("main");
  await pull.getByRole("button", { name: "获取并预览", exact: true }).click();
  await expect(pull.getByText("将 origin/main 拉入 feature/publish", { exact: true })).toBeVisible();
  await pull.getByLabel("整合策略", { exact: true }).selectOption("rebase");
  await pull.getByRole("button", { name: "确认整合", exact: true }).click();
  await expect(pull.getByText("Rebase 成功", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_pull_prepare")).toHaveLength(1);
  await pull.getByRole("button", { name: "完成", exact: true }).click();
});

test("a forced push shows the remote version before overwriting", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published");
  await runCommand(page, "git.pushForce");

  await expect.poll(async () => (await calls(page, "repo_push_apply")).length).toBe(1);
  expect((await calls(page, "repo_push_prepare"))[0].args).toMatchObject({ mode: "force" });
  expect((await calls(page, "repo_push_apply"))[0].args).toMatchObject({
    plan: { mode: "force", remote_oid: "remote123456" },
  });
  const confirm = await calls(page, "plugin:dialog|message");
  expect(confirm).toHaveLength(1);
  expect(String(confirm[0].args.message)).toContain("远端当前版本");
  await expect(page.getByText(/已强制推送/)).toBeVisible();
});

test("a sync conflict stops before pushing and offers conflict resolution", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published&sync-conflict");
  await page.getByRole("button", { name: "同步当前分支", exact: true }).click();

  await expect.poll(async () => (await calls(page, "repo_sync")).length).toBe(1);
  await expect(page.getByText(/同步失败/)).toBeVisible();
  await expect(page.getByRole("button", { name: "解决冲突", exact: true })).toBeVisible();
  expect(await calls(page, "repo_push_apply")).toHaveLength(0);
  expect(await calls(page, "repo_push")).toHaveLength(0);
});

test("a rejected push offers fetch-then-retry instead of forcing", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published&sync-error");
  await page.getByRole("button", { name: "同步当前分支", exact: true }).click();

  await expect.poll(async () => (await calls(page, "repo_sync")).length).toBe(1);
  await expect(page.getByText(/同步失败/)).toBeVisible();
  await expect(page.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  expect(await calls(page, "repo_push_prepare")).toHaveLength(0);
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
