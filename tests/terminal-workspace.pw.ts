import { expect, test, type Page } from "@playwright/test";

type Fixture = {
  emit: (event: string, payload: unknown) => void;
  calls: { command: string; args: Record<string, unknown> }[];
};

const emit = (page: Page, event: string, payload: unknown) =>
  page.evaluate(
    ([name, body]) =>
      (window as unknown as { __fixture: Fixture }).__fixture.emit(
        name as string,
        body,
      ),
    [event, payload] as const,
  );

const calls = (page: Page, command: string) =>
  page.evaluate(
    (name) =>
      (window as unknown as { __fixture: Fixture }).__fixture.calls.filter(
        (call) => call.command === name,
      ),
    command,
  );

const repo = "/fixture/repo";
const other = "/fixture/other";

test("脚本角标和控制台实例跟随当前工作区", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?scripts&two-workspaces");
  await expect(page.locator('[data-ws-path="/fixture/repo"]')).toBeVisible();
  await emit(page, "script://output", {
    run_id: "run-a",
    workspace: repo,
    stream: "stdout",
    chunk: "a-only\n",
  });
  await emit(page, "script://output", {
    run_id: "run-b",
    workspace: other,
    stream: "stdout",
    chunk: "b-only\n",
  });

  const navScripts = page.getByRole("button", { name: "脚本", exact: true });
  await expect(navScripts.locator("span > span")).toHaveText("1");
  await navScripts.click();
  await expect(page.locator("[data-run-id]")).toHaveCount(1);
  await expect(page.locator('[data-run-id="run-a"]')).toBeVisible();
  await expect(page.getByText("a-only", { exact: true })).toBeVisible();

  await page.locator(`[data-ws-path="${other}"]`).click();
  await expect(page.locator('[data-ws-path="/fixture/other"]')).toHaveClass(/bg-vsc-active-inactive/);
  // 每个工作区保留自己的导航状态：B 未访问过脚本面板，不继承 A 的脚本视图。
  await expect(page.getByRole("button", { name: "文件目录", exact: true })).toHaveClass(/bg-vsc-active-inactive/);
  await expect(page.locator("[data-run-id]")).toHaveCount(0);
  await expect(navScripts.locator("span > span")).toHaveText("1");
  // 在 B 进入脚本面板后只显示 B 自己的运行实例。
  await navScripts.click();
  await expect(page.locator("[data-run-id]")).toHaveCount(1);
  await expect(page.locator('[data-run-id="run-b"]')).toBeVisible();
  await expect(page.getByText("b-only", { exact: true })).toBeVisible();
  await expect(navScripts.locator("span > span")).toHaveText("1");
});

test("脚本视图隐藏文件标签栏，停止运行后关闭标签且忽略迟到退出", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?scripts&two-workspaces&documents");
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(page.locator('[data-tab-id="preview:file.ts"]')).toBeVisible();

  await page.getByRole("button", { name: "脚本", exact: true }).click();
  await emit(page, "script://output", {
    run_id: "run-stop",
    workspace: repo,
    stream: "stdout",
    chunk: "running-now\n",
  });
  await expect(page.locator('[data-run-id="run-stop"]')).toBeVisible();
  await expect(page.locator('[data-tab-id="preview:file.ts"]')).toHaveCount(0);

  await page.getByRole("button", { name: "停止进程", exact: true }).click();
  await expect.poll(async () => (await calls(page, "repo_stop_script")).length).toBe(1);
  expect((await calls(page, "repo_stop_script"))[0].args).toEqual({ runId: "run-stop" });
  await expect(page.locator('[data-run-id="run-stop"]')).toHaveCount(0);

  await emit(page, "script://exit", {
    run_id: "run-stop",
    workspace: repo,
    exit_code: 0,
    success: false,
    stopped_by_user: true,
  });
  await page.waitForTimeout(20);
  await expect(page.locator('[data-run-id="run-stop"]')).toHaveCount(0);

  await page.getByRole("button", { name: "文件目录", exact: true }).click();
  await expect(page.locator('[data-tab-id="preview:file.ts"]')).toBeVisible();
});
