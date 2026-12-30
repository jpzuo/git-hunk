import { expect, test, type Page } from "@playwright/test";

/**
 * 「上游分支名与本地分支不同」场景的端到端回归。
 *
 * - 后端解析不出 push ref 时返回 push_branch=null、has_upstream=true；
 * - 状态栏一键推送回退到本地同名分支，并请求把上游设为该分支；
 * - 推送成功后上游改为同名分支，状态栏不再残留领先计数。
 * 对应 fixture 场景：`?upstream-mismatch`。
 */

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

async function fixtureStatus(page: Page) {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __fixture: {
            status: {
              branch: string;
              upstream: string | null;
              ahead: number;
              behind: number;
              needs_publish?: boolean;
            };
          };
        }
      ).__fixture.status,
  );
}

test("上游指向异名分支时，状态栏一键推送回退到本地同名分支、设置上游并归零", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/app.html?upstream-mismatch");
  const footer = page.locator("footer");
  const sync = page.locator("[data-sync-button]");

  // 初始状态：当前分支 feature/publish，上游 origin/feature/legacy，领先 41 个提交。
  await expect(sync).toBeVisible();
  await expect(sync).toHaveAttribute("aria-label", "同步当前分支，↑41 ↓0");
  await expect(sync).toContainText(/↑\s*41/);
  await expect(sync).toContainText(/↓\s*0/);
  await expect(footer).toContainText("feature/publish");
  await expect(footer).toContainText(/↑\s*41\s*↓\s*0/);
  // 已有异名上游，不应出现「发布分支」入口；ahead>0 / behind=0 时该按钮执行一键推送。
  await expect(page.getByRole("button", { name: "发布分支", exact: true })).toHaveCount(0);
  expect(await fixtureStatus(page)).toMatchObject({
    branch: "feature/publish",
    upstream: "origin/feature/legacy",
    ahead: 41,
    behind: 0,
    needs_publish: false,
  });

  await sync.click();

  // preparePush 回退到本地同名分支 feature/publish，并要求把上游设为该分支。
  await expect.poll(async () => (await calls(page, "repo_push_prepare")).length).toBe(1);
  expect((await calls(page, "repo_push_prepare"))[0].args).toMatchObject({
    remote: "origin",
    branch: "feature/publish",
    mode: "normal",
    setUpstream: true,
  });
  await expect.poll(async () => (await calls(page, "repo_push_apply")).length).toBe(1);
  expect((await calls(page, "repo_push_apply"))[0].args).toMatchObject({
    plan: {
      remote: "origin",
      branch: "feature/publish",
      mode: "normal",
      set_upstream: true,
    },
  });
  // 既没有走向「发布分支」旧路径，也没有弹窗打断。
  expect(await calls(page, "repo_publish_branch")).toHaveLength(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // 成功通知包含「已设为上游」并指明目标 origin/feature/publish。
  const notifications = page.getByRole("region", { name: "通知" });
  await expect(notifications).toContainText(
    "已推送 feature/publish → origin/feature/publish（已设为上游）",
  );

  // 刷新后状态栏归零，上游改为 origin/feature/publish。
  await expect(sync).toHaveAttribute("aria-label", "同步当前分支");
  await expect(sync).toContainText(/↑\s*0/);
  await expect(sync).toContainText(/↓\s*0/);
  await expect(footer).toContainText(/↑\s*0\s*↓\s*0/);
  await expect.poll(async () => (await fixtureStatus(page)).ahead).toBe(0);
  expect(await fixtureStatus(page)).toMatchObject({
    upstream: "origin/feature/publish",
    ahead: 0,
    behind: 0,
    needs_publish: false,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("能解析到异名远端分支时仍按解析结果推送，不强制设置上游", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?tracks-main&ahead");
  const footer = page.locator("footer");
  const sync = page.locator("[data-sync-button]");

  // 上游 origin/main 与本地 feature/publish 异名，但 push_branch 已解析为 main。
  await expect(sync).toBeVisible();
  await expect(sync).toHaveAttribute("aria-label", "同步当前分支，↑2 ↓0");
  await expect(footer).toContainText(/↑\s*2\s*↓\s*0/);

  await sync.click();

  await expect.poll(async () => (await calls(page, "repo_push_prepare")).length).toBe(1);
  expect((await calls(page, "repo_push_prepare"))[0].args).toMatchObject({
    remote: "origin",
    branch: "main",
    mode: "normal",
    setUpstream: false,
  });
  await expect.poll(async () => (await calls(page, "repo_push_apply")).length).toBe(1);
  expect((await calls(page, "repo_push_apply"))[0].args).toMatchObject({
    plan: { remote: "origin", branch: "main", mode: "normal", set_upstream: false },
  });

  // 上游本就指向 origin/main，通知不应宣称「已设为上游」，上游也保持不变。
  const notifications = page.getByRole("region", { name: "通知" });
  await expect(notifications).toContainText("已推送 feature/publish → origin/main");
  await expect(notifications).not.toContainText("已设为上游");

  await expect(sync).toHaveAttribute("aria-label", "同步当前分支");
  await expect(footer).toContainText(/↑\s*0\s*↓\s*0/);
  expect(await fixtureStatus(page)).toMatchObject({
    branch: "feature/publish",
    upstream: "origin/main",
    ahead: 0,
    behind: 0,
    needs_publish: false,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
