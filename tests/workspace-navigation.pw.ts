import { expect, test, type Page } from "@playwright/test";

type Fixture = { emit: (event: string, payload: unknown) => void };
const emit = (page: Page, event: string, payload: unknown) =>
  page.evaluate(
    ([name, body]) => (window as unknown as { __fixture: Fixture }).__fixture.emit(name as string, body),
    [event, payload] as const,
  );

const repo = "/fixture/repo";
const other = "/fixture/other";

test("切换工作区保留各自导航状态，不把脚本面板状态带到其它工作区", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?scripts&two-workspaces&documents");
  const wsRepo = page.locator(`[data-ws-path="${repo}"]`);
  const wsOther = page.locator(`[data-ws-path="${other}"]`);
  await expect(wsRepo).toBeVisible();

  // 工作区 A：打开文件后进入脚本（终端）面板。
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(page.locator('[data-tab-id="preview:file.ts"]')).toBeVisible();
  await page.getByRole("button", { name: "脚本", exact: true }).click();
  await emit(page, "script://output", { run_id: "run-a", workspace: repo, stream: "stdout", chunk: "a-only\n" });
  await emit(page, "script://output", { run_id: "run-b", workspace: other, stream: "stdout", chunk: "b-only\n" });
  await expect(page.locator('[data-run-id="run-a"]')).toBeVisible();

  // 切到 B：B 从未进入过脚本面板，应落在它自己的默认「文件目录」，不能继承 A 的脚本状态。
  await wsOther.click();
  await expect(wsOther).toHaveClass(/bg-vsc-active-inactive/);
  await expect(page.getByRole("button", { name: "文件目录", exact: true })).toHaveClass(/bg-vsc-active-inactive/);
  await expect(page.locator("[data-run-id]")).toHaveCount(0);
  await expect(page.locator('[data-tab-id="preview:file.ts"]')).toHaveCount(0);

  // 在工作区 B 切到提交历史。
  await page.getByRole("button", { name: "提交历史", exact: true }).click();
  await expect(page.getByRole("button", { name: "提交历史", exact: true })).toHaveClass(/bg-vsc-active-inactive/);

  // 回到 A：恢复 A 自己的脚本面板及运行实例，而不是 B 的提交历史。
  await wsRepo.click();
  await expect(wsRepo).toHaveClass(/bg-vsc-active-inactive/);
  await expect(page.getByRole("button", { name: "脚本", exact: true })).toHaveClass(/bg-vsc-active-inactive/);
  await expect(page.locator('[data-run-id="run-a"]')).toBeVisible();
  await expect(page.locator('[data-run-id="run-b"]')).toHaveCount(0);
  await expect(page.getByText("a-only", { exact: true })).toBeVisible();

  // 再回到 B：恢复 B 自己的提交历史，不能又被拉回脚本面板。
  await wsOther.click();
  await expect(wsOther).toHaveClass(/bg-vsc-active-inactive/);
  await expect(page.getByRole("button", { name: "提交历史", exact: true })).toHaveClass(/bg-vsc-active-inactive/);
  await expect(page.locator("[data-run-id]")).toHaveCount(0);
  await expect(page.getByText("a-only", { exact: true })).toHaveCount(0);
});
