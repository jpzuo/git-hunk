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

async function paletteCommand(page: Page, id: string) {
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await page.getByPlaceholder("搜索操作…").fill(id);
}

test("commit statistics uses the history scope and inclusive local dates", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "提交历史", exact: true }).click();
  await page.getByTitle("筛选提交历史的分支范围").click();
  await page.getByRole("button", { name: "全部分支" }).click();
  await page.getByPlaceholder(/搜索提交、作者/).fill("fix");
  await page.getByRole("button", { name: "提交统计", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "提交统计" });
  const initialRequest = async () => (await calls(page, "repo_commit_statistics_start")).at(-1)?.args;
  const expectedRecentWeek = await page.evaluate(() => {
    const now = new Date();
    const start = new Date(now);
    start.setDate(start.getDate() - 6);
    const midnight = (value: Date) => {
      value.setHours(0, 0, 0, 0);
      return value.getTime() / 1000;
    };
    const end = new Date(now);
    end.setDate(end.getDate() + 1);
    return { since: midnight(start), until: midnight(end) };
  });
  await expect.poll(initialRequest).toMatchObject(expectedRecentWeek);
  const table = dialog.getByRole("table");
  await expect(table.getByRole("row", { name: /Alice/ })).toContainText("60%");
  await expect(table.locator("tfoot td")).toHaveText(["40", "100%", "100%", "+1,242", "−515", "+727"]);
  await expect(dialog.getByRole("group", {name:"提交次数占比"})).toBeVisible();
  await expect(dialog.getByRole("group", {name:"行数占比类型"})).toBeVisible();
  await expect(dialog.getByRole("group", {name:"新增＋删除行数占比"})).toBeVisible();
  const commitChart=await dialog.getByRole("group",{name:"提交次数占比"}).boundingBox();
  const lineChart=await dialog.getByRole("group",{name:"新增＋删除行数占比"}).boundingBox();
  expect(commitChart&&lineChart&&Math.abs(commitChart.y-lineChart.y)).toBeLessThan(1);
  await expect(dialog.getByText("暂无变更行数",{exact:true})).toHaveCount(0);
  await table.getByRole("row", { name: /Bob/ }).hover();
  await expect(dialog.getByRole("figure",{name:"提交次数占比"})).toContainText("25%");
  const requestCount=(await calls(page,"repo_commit_statistics_start")).length;
  await dialog.getByRole("button",{name:"新增",exact:true}).click();
  await expect(dialog.getByRole("group",{name:"新增行数占比"})).toBeVisible();
  expect((await calls(page,"repo_commit_statistics_start")).length).toBe(requestCount);
  await dialog.getByRole("button", { name: "全部", exact: true }).click();
  const lastRequest = async () => (await calls(page, "repo_commit_statistics_start")).at(-1)?.args;
  await expect.poll(lastRequest).toMatchObject({ branch: "__ALL__", query: "fix", since: null, until: null });
  await dialog.getByLabel("结束日期").fill("2026-03-08");
  await expect(dialog.getByLabel("开始日期")).toHaveValue("");
  await dialog.getByLabel("开始日期").fill("2026-03-09");
  await expect(dialog.getByRole("alert")).toContainText("开始日期不能晚于结束日期");
  await dialog.getByLabel("开始日期").fill("2026-03-08");
  const bounds = await page.evaluate(() => ({
    since: new Date(2026, 2, 8).getTime() / 1000,
    until: new Date(2026, 2, 9).getTime() / 1000,
  }));
  await expect.poll(lastRequest).toMatchObject(bounds);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("commit counts render before delayed line statistics finish", async ({page}) => {
  await page.goto("/tests/fixtures/app.html?slow-statistics");
  await page.getByRole("button",{name:"提交历史",exact:true}).click();
  await page.getByRole("button",{name:"提交统计",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"提交统计"});
  await expect(dialog.getByRole("status")).toContainText("正在扫描提交");
  await expect(dialog.getByRole("group",{name:"提交次数占比"})).toBeVisible();
  await expect(dialog.getByRole("group",{name:"行数占比类型"})).toBeVisible();
  await expect(dialog.getByRole("status").filter({hasText:"统计中"})).toBeVisible();
  await expect(dialog.getByRole("status")).toHaveCount(1);
  await expect(dialog.getByRole("table")).not.toContainText("已统计");
  await expect(dialog.getByRole("table")).not.toContainText(/统计中/);
  await expect(dialog.getByRole("group",{name:"新增＋删除行数占比"})).toHaveCount(0);
  await expect(dialog.getByRole("group",{name:"新增＋删除行数占比"})).toBeVisible({timeout:5000});
});

test("changing the statistics range cancels its request and ignores delayed results", async ({page}) => {
  await page.goto("/tests/fixtures/app.html?slow-statistics");
  await page.getByRole("button",{name:"提交历史",exact:true}).click();
  await page.getByRole("button",{name:"提交统计",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"提交统计"});
  await expect.poll(async()=> (await calls(page,"repo_commit_statistics_start")).length).toBe(1);
  await expect(dialog.getByRole("status")).toContainText("正在扫描提交");
  await dialog.getByRole("button",{name:"近 30 天",exact:true}).click();
  await expect(dialog.getByRole("button",{name:"近 30 天",exact:true})).toHaveAttribute("aria-pressed","true");
  await expect.poll(async()=> (await calls(page,"repo_commit_statistics_start")).length).toBe(2);
  await expect.poll(async()=> (await calls(page,"repo_commit_statistics_cancel_request")).length).toBeGreaterThanOrEqual(1);
  const starts=await calls(page,"repo_commit_statistics_start");
  const cancels=await calls(page,"repo_commit_statistics_cancel_request");
  expect(cancels.some(call=>call.args.requestId===starts[0].args.requestId)).toBe(true);
  await expect.poll(async()=>starts.length).toBe(2);
  await expect(dialog.getByRole("group",{name:"提交次数占比"})).toBeVisible();
  await expect(dialog.getByRole("row",{name:/Alice/})).toContainText("24");
});

test("statistics keeps tiny authors as independent donut slices", async ({page}) => {
  await page.goto("/tests/fixtures/app.html?tiny-authors");
  await page.getByRole("button", {name:"提交历史",exact:true}).click();
  await page.getByRole("button", {name:"提交统计",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"提交统计"});
  const table=dialog.getByRole("table");
  await expect(table.getByRole("row",{name:/Tiny/})).toContainText("<0.01%");
  await expect(dialog.getByText(/其他/)).toHaveCount(0);
  await expect(dialog.getByRole("group",{name:"提交次数占比"}).locator("circle")).toHaveCount(3);
  await expect(dialog.getByRole("group",{name:"新增＋删除行数占比"}).locator("circle")).toHaveCount(3);
  await table.getByRole("row",{name:/Tiny/}).hover();
  await expect(dialog.locator("figure").nth(0)).toContainText("Tiny");
  await expect(dialog.locator("figure").nth(1)).toContainText("Tiny");
});

test("an unpublished branch with zero ahead can be published from the commit area", async ({ page }) => {
  await openChanges(page);
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  await expect.poll(async () => (await calls(page, "repo_publish_branch")).length).toBe(1);
  expect((await calls(page, "repo_publish_branch"))[0].args).toMatchObject({
    workspace: "/fixture/repo",
    remote: "origin",
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "发布分支", exact: true })).toHaveCount(0);
});

test("multiple remotes require choosing one and cancelling publishes nothing", async ({ page }) => {
  await openChanges(page, "?multiple");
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

test("published branches use the normal push action for subsequent commits", async ({ page }) => {
  await openChanges(page, "?published&ahead");
  await page.getByRole("button", { name: "推送 (2)", exact: true }).click();
  await expect.poll(async () => (await calls(page, "repo_push_apply")).length).toBe(1);
  expect((await calls(page, "repo_push_apply"))[0].args).toMatchObject({
    plan: { mode: "normal", set_upstream: false },
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "推送 (2)", exact: true })).toHaveCount(0);
});

test("a deliberately different-name upstream does not require republication", async ({ page }) => {
  await openChanges(page, "?tracks-main");
  await expect(page.getByRole("button", { name: "发布分支", exact: true })).toHaveCount(0);
  // 需要指定远端/目标分支的场景仍走高级表单。
  await paletteCommand(page, "git.pushAdvanced");
  await page.locator('[id="command-option-git.pushAdvanced"]').click();
  const dialog = page.getByRole("group", { name: "Push 推送", exact: true });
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
  await expect.poll(async () => (await calls(page, "repo_publish_branch")).length).toBe(1);
  expect(await calls(page, "repo_push_apply")).toHaveLength(0);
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
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await page
    .getByPlaceholder("搜索操作…")
    .fill("Git: Commit Staged");
  await page
    .getByText("提交已暂存", { exact: true })
    .click();
  const layer = page.locator('[data-palette-action="git.commit"]');
  const layerInput = layer.getByPlaceholder("消息 (Ctrl+Enter 提交)");
  await expect(layerInput).toHaveValue("commit from palette");
  await layerInput.press("Control+Enter");
  await expect
    .poll(async () => (await calls(page, "repo_commit")).length)
    .toBe(1);
  expect((await calls(page, "repo_commit"))[0].args.message).toContain(
    "commit from palette",
  );
  await expect(page.locator("[data-palette-result='success']")).toContainText("已提交");
  await expect(page.getByPlaceholder("消息 (Ctrl+Enter 提交)")).toHaveValue("");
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
  { id: "git.stashIncludeUntracked", title: "储藏工作区（包含未跟踪文件）",
    command: "repo_stash_save", options: { includeUntracked: true, keepIndex: true } },
  { id: "git.stashKeepIndex", title: "Git: Stash (Keep Index) (储藏已跟踪文件并保留暂存区)",
    command: "repo_stash_save", options: { includeUntracked: false, keepIndex: true } },
]) {
  test(`the palette executes ${id} with its displayed scope`, async ({ page }) => {
    await openChanges(page, "?changed&multiple");
    await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
    await page.getByPlaceholder("搜索操作…").fill(id);
    await page.getByText(title.match(/[（(]([^()（）]*[一-龥][^()（）]*)[)）]$/)?.[1] ?? title, { exact: true }).click();
    if (id.startsWith("git.stash")) {
      const layer = page.locator('[data-palette-action="' + id + '"]');
      await layer.locator('button[type="submit"]').click();
    }
    await expect.poll(async () => (await calls(page, command)).length).toBe(1);
    expect((await calls(page, command))[0].args).toMatchObject({
      workspace: "/fixture/repo", ...options,
    });
  });
}

test("source-control workspace stash leaves staged changes untouched and includes untracked files", async ({ page }) => {
  await openChanges(page, "?changed&staged&hunkrail-untracked");
  await page.getByRole("button", { name: "更多提交操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "储藏工作区（包含未跟踪文件）", exact: true }).click();

  await expect.poll(async () => (await calls(page, "repo_stash_save")).length).toBe(1);
  expect((await calls(page, "repo_stash_save"))[0].args).toMatchObject({
    workspace: "/fixture/repo",
    includeUntracked: true,
    keepIndex: true,
  });
  const panel = page.locator("aside");
  await expect(panel.getByText("已暂存的更改", { exact: true })).toBeVisible();
  await expect(panel.getByText("更改", { exact: true })).toHaveCount(0);
  await expect(panel.getByText("file.ts", { exact: true })).toHaveCount(1);
});

test("discard-all lets the user keep untracked files when only discarding changed files", async ({ page }) => {
  await openChanges(page, "?changed&staged&hunkrail-untracked");
  await page.getByRole("button", { name: "放弃所有修改…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "放弃所有修改？", exact: true });
  await expect(dialog).toContainText("保留 1 个未跟踪的新增文件");
  await expect(dialog.getByRole("button", { name: /^只放弃变更的文件/ })).toBeEnabled();
  await expect(dialog.getByRole("button", { name: /^放弃变更 \+ 新增/ })).toBeEnabled();

  await dialog.getByRole("button", { name: /^只放弃变更的文件/ }).click();
  await expect.poll(async () => (await calls(page, "repo_discard_all_unstaged")).length).toBe(1);
  expect(await calls(page, "repo_clean_untracked")).toHaveLength(0);
  await expect(dialog).toHaveCount(0);

  const panel = page.locator("aside");
  await expect(panel.getByText("已暂存的更改", { exact: true })).toBeVisible();
  await expect(panel.getByText("更改", { exact: true })).toBeVisible();
  await expect(panel.getByText("file.ts", { exact: true })).toHaveCount(2);
});

test("discard-all removes untracked files as well when the user chooses changes plus additions", async ({ page }) => {
  await openChanges(page, "?changed&staged&hunkrail-untracked");
  await page.getByRole("button", { name: "放弃所有修改…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "放弃所有修改？", exact: true });
  await expect(dialog).toContainText("永久删除 1 个未跟踪的新增文件");

  await dialog.getByRole("button", { name: /^放弃变更 \+ 新增/ }).click();
  await expect.poll(async () => (await calls(page, "repo_discard_all_unstaged")).length).toBe(1);
  await expect.poll(async () => (await calls(page, "repo_clean_untracked")).length).toBe(1);
  await expect(dialog).toHaveCount(0);

  const panel = page.locator("aside");
  await expect(panel.getByText("已暂存的更改", { exact: true })).toBeVisible();
  await expect(panel.getByText("更改", { exact: true })).toHaveCount(0);
  await expect(panel.getByText("file.ts", { exact: true })).toHaveCount(1);
});

test("discard-all disables the changed-only choice when only untracked files exist", async ({ page }) => {
  await openChanges(page, "?hunkrail-untracked");
  await page.getByRole("button", { name: "放弃所有修改…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "放弃所有修改？", exact: true });
  await expect(dialog.getByRole("button", { name: /^只放弃变更的文件/ })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: /^放弃变更 \+ 新增/ })).toBeEnabled();
});

test("an old commit ID finds one primary command without staging other changes", async ({ page }) => {
  await openChanges(page, "?staged&changed");
  await page.getByPlaceholder("消息 (Ctrl+Enter 提交)").fill("only staged");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await page.getByPlaceholder("搜索操作…").fill("git.commitStaged");
  const primary = page.getByText("提交已暂存", { exact: true });
  await expect(primary).toHaveCount(1);
  await primary.click();
  const layer = page.locator('[data-palette-action="git.commit"]');
  await layer.getByPlaceholder("消息 (Ctrl+Enter 提交)").press("Control+Enter");
  await expect.poll(async () => (await calls(page, "repo_commit")).length).toBe(1);
  expect(await calls(page, "repo_stage_paths")).toHaveLength(0);
});

test("a failed publication stays retryable, while unborn, detached and remote-less branches cannot publish", async ({ page }) => {
  await openChanges(page, "?push-error");
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  // 远端拒绝发布时只提供重试，不自动强推或隐式转成同步。
  await expect(page.getByText(/发布分支失败/)).toBeVisible();
  await expect(page.getByRole("button", { name: "重试", exact: true })).toBeVisible();

  await openChanges(page, "?unborn");
  await expect(page.getByRole("button", { name: "发布分支", exact: true })).toBeDisabled();
  await openChanges(page, "?detached");
  await expect(page.getByRole("button", { name: "发布分支", exact: true })).toHaveCount(0);
  await openChanges(page, "?no-remote");
  await page.getByRole("button", { name: "发布分支", exact: true }).click();
  await expect(page.getByText(/尚未配置远程仓库/)).toBeVisible();
  expect(await calls(page, "repo_push_apply")).toHaveLength(0);
  expect(await calls(page, "repo_publish_branch")).toHaveLength(0);
});

test("declining a destructive command from the palette leaves Git unchanged", async ({
  page,
}) => {
  await openChanges(page, "?changed&decline");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await page
    .getByPlaceholder("搜索操作…")
    .fill("Discard All Changes");
  await page.keyboard.press("Enter");
  const confirm = page.locator("[data-palette-confirm]");
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("file.ts");
  await expect(confirm).toContainText("丢弃");
  // 默认焦点在取消，Esc 只取消确认，不执行也不关闭面板。
  await page.keyboard.press("Escape");
  expect(await calls(page, "repo_discard_all_changes")).toHaveLength(0);
  expect(await calls(page, "plugin:dialog|message")).toHaveLength(0);
  await expect(page.getByRole("dialog", { name: "命令面板", exact: true })).toBeVisible();

  await page.getByRole("option", { name: /放弃所有更改/ }).click();
  await page.locator("[data-palette-confirm]").getByRole("button", { name: "确认执行", exact: true }).click();
  await expect.poll(async () => (await calls(page, "repo_discard_all_changes")).length).toBe(1);
  expect(await calls(page, "plugin:dialog|message")).toHaveLength(0);
});


test("the palette explains an empty index and blocks commit by keyboard", async ({ page }) => {
  await openChanges(page);
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await page.getByPlaceholder("搜索操作…").fill("git.commitStaged");
  const command = page.locator('[id="command-option-git.commit"]');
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
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  const input = page.getByPlaceholder("搜索操作…");
  await input.fill("git.stashPop");
  const pop = page.getByRole("option", { name: /弹出最新储藏/ });
  await expect(pop).toBeDisabled();
  await expect(pop).toContainText("当前没有 Stash 储藏记录");
  await input.fill("git.cancelOperation");
  const cancel = page.getByRole("option", { name: /取消正在执行的操作/ });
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
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await page.getByPlaceholder("搜索操作…").fill("git.continueOperation");
  const command = page.getByRole("option", { name: /继续合并/ });
  await expect(command).toBeDisabled();
  await expect(command).toContainText("请先解决并暂存所有冲突文件");
  await page.keyboard.press("Enter");
  expect(await calls(page, "repo_continue_operation")).toHaveLength(0);
});
