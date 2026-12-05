import { test, expect, type Page } from "@playwright/test";

async function openChanges(page: Page, query = "") {
  await page.goto(`/tests/fixtures/app.html${query}`);
  await page.getByRole("button", { name: "工作区", exact: true }).click();
}
async function calls(page: Page, command: string) {
  return page.evaluate(
    (command) =>
      (
        window as unknown as {
          __fixture: {
            calls: { command: string; args: Record<string, unknown> }[];
          };
        }
      ).__fixture.calls.filter((call) => call.command === command),
    command,
  );
}

async function confirmPush(page: Page) {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "查询并预览", exact: true }).click();
  await dialog.getByRole("button", { name: "确认推送", exact: true }).click();
  await expect(dialog.getByText("远端推送已成功", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "完成", exact: true }).click();
}

test("an unpublished branch with zero ahead can be published from the commit area", async ({ page }) => {
  await openChanges(page);
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  await confirmPush(page);
  expect((await calls(page, "repo_push_apply"))[0].args).toMatchObject({ workspace: "/fixture/repo", plan: { remote: "origin", set_upstream: true } });
  await expect(page.getByRole("button", { name: "发布分支", exact: true })).toHaveCount(0);
});

test("multiple remotes require selection and cancellation does not publish", async ({ page }) => {
  await openChanges(page, "?multiple");
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发布分支", exact: true });
  await expect(dialog.getByRole("button", { name: "查询并预览", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  expect(await calls(page, "repo_push_apply")).toHaveLength(0);
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  await dialog.getByLabel("远端", { exact: true }).selectOption("upstream");
  await confirmPush(page);
  expect((await calls(page, "repo_push_apply"))[0].args).toMatchObject({ plan: { remote: "upstream" } });
});

test("published branches use the normal push action for subsequent commits", async ({ page }) => {
  await openChanges(page, "?published&ahead");
  await page.getByRole("button", { name: "推送 (2)", exact: true }).click();
  await confirmPush(page);
  expect((await calls(page, "repo_push_apply"))[0].args).toMatchObject({ plan: { mode: "normal", set_upstream: false } });
  await expect(page.getByRole("button", { name: "推送 (2)", exact: true })).toHaveCount(0);
});

test("a deliberately different-name upstream does not require republication", async ({ page }) => {
  await openChanges(page, "?tracks-main");
  await expect(page.getByRole("button", { name: "发布分支", exact: true })).toHaveCount(0);
  await page.keyboard.press("Control+Shift+P");
  await page.getByPlaceholder("输入命令名，或直接描述你想做什么…").fill("git.push");
  await page.getByRole("button", { name: "Git: Push (推送)", exact: false }).click();
  const dialog = page.getByRole("dialog", { name: "Push 推送", exact: true });
  await expect(dialog.getByLabel("目标分支", { exact: true })).toHaveValue("main");
  await expect(dialog.getByLabel("推送成功后设置上游")).not.toBeChecked();
});

test("staging and committing an unpublished branch exposes publication next", async ({
  page,
}) => {
  await openChanges(page, "?changed");
  await page
    .getByRole("button", { name: "暂存所有更改", exact: true })
    .first()
    .click();
  await page
    .getByPlaceholder("消息 (Ctrl+Enter 提交)")
    .fill("publish workflow");
  await page.getByRole("button", { name: "提交 (1)", exact: true }).click();
  await expect
    .poll(async () => (await calls(page, "repo_commit")).length)
    .toBe(1);
  await expect(
    page.getByRole("button", { name: "发布分支", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  await confirmPush(page);
  expect(await calls(page, "repo_push_apply")).toHaveLength(1);
});

test("failed commits keep their message and do not initiate a push", async ({
  page,
}) => {
  await openChanges(page, "?staged&commit-error");
  const input = page.getByPlaceholder("消息 (Ctrl+Enter 提交)");
  await input.fill("keep this draft");
  await page.getByRole("button", { name: "提交 (1)", exact: true }).click();
  await expect(
    page.getByText("blocked-by-hook", { exact: true }),
  ).toBeVisible();
  await expect(input).toHaveValue("keep this draft");
  expect(await calls(page, "repo_publish_branch")).toHaveLength(0);
  expect(await calls(page, "repo_push")).toHaveLength(0);
});

test("the command palette commits the visible message and clears it after success", async ({
  page,
}) => {
  await openChanges(page, "?staged");
  const input = page.getByPlaceholder("消息 (Ctrl+Enter 提交)");
  await input.fill("commit from palette");
  await page.keyboard.press("Control+Shift+P");
  await page
    .getByPlaceholder("输入命令名，或直接描述你想做什么…")
    .fill("Git: Commit Staged");
  await page
    .getByText("Git: Commit Staged (提交已暂存)", { exact: true })
    .click();
  await expect
    .poll(async () => (await calls(page, "repo_commit")).length)
    .toBe(1);
  expect((await calls(page, "repo_commit"))[0].args.message).toContain(
    "commit from palette",
  );
  await expect(input).toHaveValue("");
});

for (const { id, title, command, options } of [
  { id: "git.fetch", title: "Git: Fetch (提取默认远端，不修剪)",
    command: "repo_fetch", options: { remote: null, all: false, prune: false } },
  { id: "git.fetchPrune", title: "Git: Fetch (Prune) (提取默认远端并修剪)",
    command: "repo_fetch", options: { remote: null, all: false, prune: true } },
  { id: "git.fetchAll", title: "Git: Fetch From All Remotes (从所有远端提取，不修剪)",
    command: "repo_fetch", options: { remote: null, all: true, prune: false } },
  { id: "git.stash", title: "Git: Stash (储藏已跟踪文件)",
    command: "repo_stash_save", options: { includeUntracked: false, keepIndex: false } },
  { id: "git.stashIncludeUntracked", title: "Git: Stash (Include Untracked) (储藏包含未跟踪文件)",
    command: "repo_stash_save", options: { includeUntracked: true, keepIndex: false } },
  { id: "git.stashKeepIndex", title: "Git: Stash (Keep Index) (储藏已跟踪文件并保留暂存区)",
    command: "repo_stash_save", options: { includeUntracked: false, keepIndex: true } },
]) {
  test(`the palette executes ${id} with its displayed scope`, async ({ page }) => {
    await openChanges(page, "?changed&multiple");
    await page.keyboard.press("Control+Shift+P");
    await page.getByPlaceholder("输入命令名，或直接描述你想做什么…").fill(id);
    await page.getByText(title, { exact: true }).click();
    await expect.poll(async () => (await calls(page, command)).length).toBe(1);
    expect((await calls(page, command))[0].args).toMatchObject({
      workspace: "/fixture/repo", ...options,
    });
  });
}

test("an old commit ID finds one primary command without staging other changes", async ({ page }) => {
  await openChanges(page, "?staged&changed");
  await page.getByPlaceholder("消息 (Ctrl+Enter 提交)").fill("only staged");
  await page.keyboard.press("Control+Shift+P");
  await page.getByPlaceholder("输入命令名，或直接描述你想做什么…").fill("git.commitStaged");
  const primary = page.getByText("Git: Commit Staged (提交已暂存)", { exact: true });
  await expect(primary).toHaveCount(1);
  await primary.click();
  await expect.poll(async () => (await calls(page, "repo_commit")).length).toBe(1);
  expect(await calls(page, "repo_stage_paths")).toHaveLength(0);
});

test("failed publication remains retryable, while unborn and detached branches cannot publish", async ({ page }) => {
  await openChanges(page, "?push-error");
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发布分支", exact: true });
  await dialog.getByRole("button", { name: "查询并预览", exact: true }).click();
  await dialog.getByRole("button", { name: "确认推送", exact: true }).click();
  await expect(dialog.getByText("推送被拒绝", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "修改参数并重新预览", exact: true })).toBeEnabled();
  await openChanges(page, "?unborn");
  await expect(page.getByRole("button", { name: "发布分支", exact: true })).toBeDisabled();
  await openChanges(page, "?detached");
  await expect(page.getByRole("button", { name: "发布分支", exact: true })).toHaveCount(0);
  await openChanges(page, "?no-remote");
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "查询并预览", exact: true })).toBeDisabled();
  expect(await calls(page, "repo_push_apply")).toHaveLength(0);
});

test("declining a destructive command from the palette leaves Git unchanged", async ({
  page,
}) => {
  await openChanges(page, "?changed&decline");
  await page.keyboard.press("Control+Shift+P");
  await page
    .getByPlaceholder("输入命令名，或直接描述你想做什么…")
    .fill("Discard All Changes");
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => (await calls(page, "plugin:dialog|message")).length)
    .toBe(1);
  expect(await calls(page, "repo_discard_all_changes")).toHaveLength(0);
});


test("the palette explains an empty index and blocks commit by keyboard", async ({ page }) => {
  await openChanges(page);
  await page.keyboard.press("Control+Shift+P");
  await page.getByPlaceholder("输入命令名，或直接描述你想做什么…").fill("git.commitStaged");
  const command = page.getByRole("button", { name: /Git: Commit Staged \(提交已暂存\)/ });
  await expect(command).toBeDisabled();
  await expect(command).toContainText("暂存区为空");
  // Enter 执行的是**当前高亮项**，而 "git.commitStaged" 同时是 `git.commit` 的精确别名与
  // `git.commitStagedAmend` 的前缀，两者得分相同，排序后高亮项未必是这里断言的那条。
  // 因此不要断言面板仍停留在原条目上；真正要守住的是「空暂存区不会因键盘操作产生提交」。
  await page.keyboard.press("Enter");
  expect(await calls(page, "repo_commit")).toHaveLength(0);
  expect(await calls(page, "repo_amend")).toHaveLength(0);
});

test("the palette explains missing Stash records and running tasks", async ({ page }) => {
  await openChanges(page);
  await page.keyboard.press("Control+Shift+P");
  const input = page.getByPlaceholder("输入命令名，或直接描述你想做什么…");
  await input.fill("git.stashPop");
  const pop = page.getByRole("button", { name: /Git: Stash Pop/ });
  await expect(pop).toBeDisabled();
  await expect(pop).toContainText("当前没有 Stash 储藏记录");
  await input.fill("git.cancelOperation");
  const cancel = page.getByRole("button", { name: /Git: Cancel Running Operation/ });
  await expect(cancel).toBeDisabled();
  await expect(cancel).toContainText("当前没有正在执行的 Git 任务");
});

test("the palette blocks continue until merge conflicts are staged", async ({ page }) => {
  await openChanges(page, "?changed");
  await page.evaluate(() => {
    const state = (window as unknown as { __fixture: { status: { operation: string | null; unstaged: { status: string }[] } } }).__fixture.status;
    state.operation = "merge";
    state.unstaged[0].status = "conflicted";
  });
  await page.keyboard.press("Control+Shift+P");
  await page.getByPlaceholder("输入命令名，或直接描述你想做什么…").fill("git.continueOperation");
  const command = page.getByRole("button", { name: /Git: Continue Operation/ });
  await expect(command).toBeDisabled();
  await expect(command).toContainText("请先解决并暂存所有冲突文件");
  await page.keyboard.press("Enter");
  expect(await calls(page, "repo_continue_operation")).toHaveLength(0);
});
