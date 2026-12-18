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

const openPalette = async (page: Page) => {
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  return page.getByRole("dialog", { name: "命令面板", exact: true });
};

test("switching a branch completes inside the palette in two interactions", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?branches");
  await openPalette(page);
  await page.getByPlaceholder("搜索操作…").fill("git.checkout");
  await page.keyboard.press("Enter");

  const layer = page.locator('[data-palette-action="git.checkout"]');
  const search = layer.getByLabel("搜索分支");
  await expect(search).toBeFocused();
  await search.fill("topic");
  await search.press("Enter");

  await expect.poll(async () => (await calls(page, "repo_branch_checkout")).length).toBe(1);
  expect((await calls(page, "repo_branch_checkout"))[0].args).toMatchObject({ name: "topic" });
  await expect(page.locator("[data-palette-result='success']")).toContainText("已切换到分支 topic");
  // 没有另开分支弹窗：只剩命令面板这一层。
  await expect(page.getByRole("dialog")).toHaveCount(1);
});

test("undoing the last commit is one interaction without a system dialog and offers a next step", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?changed");
  await openPalette(page);
  await page.getByPlaceholder("搜索操作…").fill("git.undoCommit");
  await page.keyboard.press("Enter");

  await expect.poll(async () => (await calls(page, "repo_undo_commit")).length).toBe(1);
  expect(await calls(page, "plugin:dialog|message")).toHaveLength(0);
  await expect(page.getByRole("button", { name: "查看变更", exact: true })).toBeVisible();
});

test("aborting a git operation is direct and offers a next step", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?changed");
  await page.evaluate(() => {
    (window as unknown as { __fixture: { status: { operation: string | null } } }).__fixture.status.operation = "rebase";
  });
  await openPalette(page);
  await page.getByPlaceholder("搜索操作…").fill("git.abortOperation");
  await page.keyboard.press("Enter");

  await expect.poll(async () => (await calls(page, "repo_abort_operation")).length).toBe(1);
  expect(await calls(page, "plugin:dialog|message")).toHaveLength(0);
  await expect(page.getByRole("button", { name: "查看变更", exact: true })).toBeVisible();
});

test("discarding selected files confirms inside the panel with the real file range", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?changed");
  await openPalette(page);
  await page.getByPlaceholder("搜索操作…").fill("git.discardFiles");
  await page.keyboard.press("Enter");

  const picker = page.locator('[data-palette-action="git.discardFiles"]');
  await picker.getByLabel("选择筛选结果（1）").check();
  await picker.getByRole("button", { name: "丢弃所选文件", exact: true }).click();
  const confirm = page.locator("[data-palette-confirm]");
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("file.ts");
  await expect(confirm.getByRole("button", { name: "取消", exact: true })).toBeFocused();
  await confirm.getByRole("button", { name: "确认执行", exact: true }).click();

  await expect.poll(async () => (await calls(page, "repo_discard_paths")).length).toBe(1);
  expect((await calls(page, "repo_discard_paths"))[0].args).toMatchObject({ paths: ["file.ts"] });
  expect(await calls(page, "plugin:dialog|message")).toHaveLength(0);
  await expect(page.locator("[data-palette-result='success']")).toContainText("已丢弃 1 个文件");
});

test("applying a stash defaults to keeping the record inside the panel", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?stashed");
  await openPalette(page);
  await page.getByPlaceholder("搜索操作…").fill("git.stashApply");
  await expect(page.locator('[id="command-option-git.stashApply"]')).toBeEnabled();
  await page.keyboard.press("Enter");

  const layer = page.locator('[data-palette-action="git.stashApply"]');
  const latest = layer.getByRole("option", { name: /wip latest/ });
  await expect(latest).toBeVisible();
  await latest.click();

  await expect.poll(async () => (await calls(page, "repo_stash_apply")).length).toBe(1);
  expect((await calls(page, "repo_stash_apply"))[0].args).toMatchObject({ index: 0 });
  expect(await calls(page, "repo_stash_pop")).toHaveLength(0);
  await expect(page.locator("[data-palette-result='success']")).toContainText("已应用 stash@{0}");
});

test("dropping a single stash confirms with the record scope before deleting", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?stashed");
  await openPalette(page);
  await page.getByPlaceholder("搜索操作…").fill("git.stashDrop");
  await expect(page.locator('[id="command-option-git.stashDrop"]')).toBeEnabled();
  await page.keyboard.press("Enter");

  const layer = page.locator('[data-palette-action="git.stashDrop"]');
  await layer.getByRole("option", { name: /wip latest/ }).click();
  const confirm = page.locator("[data-palette-confirm]");
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("stash@{0}: wip latest");
  await confirm.getByRole("button", { name: "取消", exact: true }).click();
  expect(await calls(page, "repo_stash_drop")).toHaveLength(0);

  await layer.getByRole("option", { name: /wip latest/ }).click();
  await page.locator("[data-palette-confirm]").getByRole("button", { name: "确认执行", exact: true }).click();
  await expect.poll(async () => (await calls(page, "repo_stash_drop")).length).toBe(1);
  expect((await calls(page, "repo_stash_drop"))[0].args).toMatchObject({ index: 0 });
});

test("the main commit entry offers all changes and stages them before committing", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?changed");
  await openPalette(page);
  await page.getByPlaceholder("搜索操作…").fill("git.commit");
  await page.keyboard.press("Enter");

  const layer = page.locator('[data-palette-action="git.commit"]');
  await expect(layer.getByText("暂存区为空，请先暂存更改，或改选「全部更改」。", { exact: true })).toBeVisible();
  await layer.getByRole("button", { name: "全部更改 (1)", exact: true }).click();
  const input = layer.getByPlaceholder("消息 (Ctrl+Enter 提交)");
  await input.fill("commit all from palette");
  await input.press("Control+Enter");

  await expect.poll(async () => (await calls(page, "repo_commit")).length).toBe(1);
  expect((await calls(page, "repo_stage_paths"))[0].args).toMatchObject({ paths: ["file.ts"] });
  expect((await calls(page, "repo_commit"))[0].args.message).toContain("commit all from palette");
  await expect(page.locator("[data-palette-result='success']")).toContainText("已提交");
});

test("amending a pushed commit asks inside the panel and cancelling writes nothing", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published&staged");
  await openPalette(page);
  await page.getByPlaceholder("搜索操作…").fill("git.commitAmend");
  await page.keyboard.press("Enter");

  const layer = page.locator('[data-palette-action="git.commitAmend"]');
  await expect(layer.getByText(/当前 HEAD 已推送到 origin\/feature\/publish/)).toBeVisible();
  const input = layer.getByPlaceholder("消息 (Ctrl+Enter 提交)");
  await input.fill("rewrite pushed message");
  await input.press("Control+Enter");
  const confirm = page.locator("[data-palette-confirm]");
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("修改已推送到远端的提交");
  await expect(confirm.getByRole("button", { name: "取消", exact: true })).toBeFocused();
  await confirm.getByRole("button", { name: "取消", exact: true }).click();
  expect(await calls(page, "repo_amend")).toHaveLength(0);

  await input.press("Control+Enter");
  await page.locator("[data-palette-confirm]").getByRole("button", { name: "确认执行", exact: true }).click();
  await expect.poll(async () => (await calls(page, "repo_amend")).length).toBe(1);
  expect((await calls(page, "repo_amend"))[0].args.message).toContain("rewrite pushed message");
  expect(await calls(page, "plugin:dialog|message")).toHaveLength(0);
  await expect(page.locator("[data-palette-result='success']")).toContainText("已修改上次提交为 amend1");
});
