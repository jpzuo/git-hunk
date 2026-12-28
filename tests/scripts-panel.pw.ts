import { expect, test, type Page } from "@playwright/test";

const calls = (page: Page, command: string) =>
  page.evaluate(
    (name) =>
      (window as unknown as { __fixture: { calls: { command: string; args: Record<string, unknown> }[] } }).__fixture.calls
        .filter((call) => call.command === name),
    command,
  );

test("脚本列表整行点击不运行，只有运行图标启动；关闭运行标签会先停止服务", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?scripts");
  await page.getByRole("button", { name: "脚本", exact: true }).click();
  const row = page.locator('[data-script-id="node:.:package.json:dev"]');
  await expect(row).toBeVisible();

  // 点击整行（未运行）不得启动任何预设指令。
  await row.click();
  await expect.poll(async () => (await calls(page, "repo_run_script")).length).toBe(0);
  await expect(page.locator("[data-run-id]")).toHaveCount(0);

  // 只有播放图标才运行；运行后出现对应实例标签。
  await row.hover();
  await row.locator('button[aria-label^="运行"]').click();
  await expect.poll(async () => (await calls(page, "repo_run_script")).length).toBe(1);
  const runTab = page.locator('[data-run-id="run-fixture-1"]');
  await expect(runTab).toBeVisible();
  await expect(row).toHaveAttribute("data-running", "true");

  // 运行中点击整行只选中，不重复启动。
  await row.click();
  await expect.poll(async () => (await calls(page, "repo_run_script")).length).toBe(1);

  // 关闭运行实例标签：必须先停后端进程，成功后才移除标签。
  await runTab.locator("button").click();
  await expect.poll(async () => (await calls(page, "repo_stop_script")).length).toBe(1);
  expect((await calls(page, "repo_stop_script"))[0].args).toEqual({ runId: "run-fixture-1" });
  await expect(runTab).toHaveCount(0);
  await expect(row).toHaveAttribute("data-running", "false");
});

test("脚本面板实例栏空白处双击新建终端；点击标签不重复创建，关闭终端会结束会话", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?scripts");
  await page.getByRole("button", { name: "脚本", exact: true }).click();
  const tabsBar = page.locator("[data-run-tabs-bar]");
  await expect(tabsBar).toBeVisible();

  // 空白区域双击只触发一次终端创建。
  await tabsBar.dblclick({ position: { x: 420, y: 17 } });
  await expect.poll(async () => (await calls(page, "terminal_create")).length).toBe(1);
  const terminalTab = page.locator('[data-terminal-id="terminal-fixture-1"]');
  await expect(terminalTab).toBeVisible();
  await expect(terminalTab).toContainText("终端 1");

  // 双击终端标签自身不得创建第二个终端。
  await terminalTab.dblclick();
  await page.waitForTimeout(50);
  await expect.poll(async () => (await calls(page, "terminal_create")).length).toBe(1);

  // 关闭终端标签必须等待后端关闭成功，再移除标签。
  await terminalTab.locator("button").click();
  await expect.poll(async () => (await calls(page, "terminal_close")).length).toBe(1);
  expect((await calls(page, "terminal_close"))[0].args).toEqual({ terminalId: "terminal-fixture-1" });
  await expect(terminalTab).toHaveCount(0);

  // 空实例栏再次双击还可以创建新的终端。
  await tabsBar.dblclick({ position: { x: 420, y: 17 } });
  await expect.poll(async () => (await calls(page, "terminal_create")).length).toBe(2);
  await expect(page.locator('[data-terminal-id="terminal-fixture-2"]')).toBeVisible();
});
