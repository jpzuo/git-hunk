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

test("an unpublished branch with zero ahead can be published from the commit area", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openChanges(page);
  const publish = page.getByRole("button", { name: "发布分支", exact: true });
  await expect(publish).toBeEnabled();
  await publish.click();
  await expect
    .poll(async () => (await calls(page, "repo_publish_branch")).length)
    .toBe(1);
  expect((await calls(page, "repo_publish_branch"))[0].args).toMatchObject({
    workspace: "/fixture/repo",
    remote: "origin",
  });
  await expect(publish).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("multiple remotes require selection and cancellation does not publish", async ({
  page,
}) => {
  await openChanges(page, "?multiple");
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "选择发布分支的远程仓库" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  expect(await calls(page, "repo_publish_branch")).toHaveLength(0);
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  await page
    .getByRole("button", { name: "upstream /local/upstream.git" })
    .click();
  await expect
    .poll(async () => (await calls(page, "repo_publish_branch")).length)
    .toBe(1);
  expect((await calls(page, "repo_publish_branch"))[0].args.remote).toBe(
    "upstream",
  );
});

test("published branches use the normal push action for subsequent commits", async ({
  page,
}) => {
  await openChanges(page, "?published&ahead");
  await expect(
    page.getByRole("button", { name: "发布分支", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "推送 (2)", exact: true }).click();
  await expect
    .poll(async () => (await calls(page, "repo_push")).length)
    .toBe(1);
  expect(await calls(page, "repo_publish_branch")).toHaveLength(0);
  await expect(
    page.getByRole("button", { name: "推送 (2)", exact: true }),
  ).toHaveCount(0);
});

test("a new feature branch tracking main still offers publication", async ({
  page,
}) => {
  await openChanges(page, "?tracks-main");
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  await expect
    .poll(async () => (await calls(page, "repo_publish_branch")).length)
    .toBe(1);
  expect(await calls(page, "repo_push")).toHaveLength(0);
  await expect(
    page.getByRole("button", { name: "发布分支", exact: true }),
  ).toHaveCount(0);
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
  await expect
    .poll(async () => (await calls(page, "repo_publish_branch")).length)
    .toBe(1);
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

test("failed publication remains retryable, while unborn and detached branches cannot publish", async ({
  page,
}) => {
  await openChanges(page, "?push-error");
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  await expect(
    page.getByText("remote rejected publishing", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "发布分支", exact: true }),
  ).toBeEnabled();
  await openChanges(page, "?unborn");
  await expect(
    page.getByRole("button", { name: "发布分支", exact: true }),
  ).toBeDisabled();
  await openChanges(page, "?detached");
  await expect(
    page.getByRole("button", { name: "发布分支", exact: true }),
  ).toHaveCount(0);
  await openChanges(page, "?no-remote");
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  await expect(
    page.getByText("尚未配置远程仓库，请先添加 remote 后再发布分支", {
      exact: true,
    }),
  ).toBeVisible();
  expect(await calls(page, "repo_publish_branch")).toHaveLength(0);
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
