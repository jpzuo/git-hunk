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
const fileEditor = (page: Page) =>
  page.getByRole("textbox", { name: "文件内容编辑器", exact: true });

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
  const fileTab = page.locator('[data-tab-id="preview:file.ts"]');
  await expect(fileTab).toBeVisible();
  await expect(fileEditor(page)).toContainText("const next = 2;");

  await page.getByRole("button", { name: "脚本", exact: true }).click();
  await emit(page, "script://output", {
    run_id: "run-stop",
    workspace: repo,
    stream: "stdout",
    chunk: "running-now\n",
  });
  await expect(page.locator('[data-run-id="run-stop"]')).toBeVisible();
  await expect(fileTab).toHaveCount(0);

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

  // 返回资源管理器时应恢复离开前的活动标签和文件内容，而不是只恢复标签按钮。
  await page.getByRole("button", { name: "文件目录", exact: true }).click();
  await expect(fileTab).toBeVisible();
  await expect(fileTab).toHaveClass(/bg-vsc-active-inactive/);
  await expect(fileEditor(page)).toBeVisible();
  await expect(fileEditor(page)).toContainText("const next = 2;");

  // 普通点击其他文件仍可切换标签并显示其内容。
  const secondTab = page.locator('[data-tab-id="preview:second.txt"]');
  await page.locator("aside").getByText("second.txt", { exact: true }).click();
  await expect(secondTab).toHaveClass(/bg-vsc-active-inactive/);
  await expect(fileTab).not.toHaveClass(/bg-vsc-active-inactive/);
  await expect(fileEditor(page)).toBeVisible();

  // 反复切换：恢复最后一次在文件目录视图激活的标签，脚本视图不显示文件内容。
  await page.getByRole("button", { name: "脚本", exact: true }).click();
  await expect(page.locator("[data-tab-id]")).toHaveCount(0);
  await expect(fileEditor(page)).toHaveCount(0);
  await page.getByRole("button", { name: "文件目录", exact: true }).click();
  await expect(secondTab).toHaveClass(/bg-vsc-active-inactive/);
  await expect(fileEditor(page)).toBeVisible();

  // 标签点击切回原文件仍正常。
  await fileTab.click();
  await expect(fileTab).toHaveClass(/bg-vsc-active-inactive/);
  await expect(fileEditor(page)).toContainText("const next = 2;");

  // 通过命令面板进入文件目录也走同一恢复逻辑。
  await page.getByRole("button", { name: "脚本", exact: true }).click();
  await expect(page.locator("[data-tab-id]")).toHaveCount(0);
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "命令面板", exact: true });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox", { name: "搜索命令", exact: true }).fill("git.viewFiles");
  await palette.getByRole("listbox").getByRole("option").first().click();
  await expect(palette).toHaveCount(0);
  await expect(fileTab).toHaveClass(/bg-vsc-active-inactive/);
  await expect(fileEditor(page)).toContainText("const next = 2;");
});

test("没有可恢复的文件标签时返回资源管理器不崩溃", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/fixtures/app.html?scripts&documents");
  await expect(page.locator('[data-panel="explorer"]')).toBeVisible();

  // 从未打开文件标签：脚本与文件目录之间往返不恢复任何标签或内容。
  await page.getByRole("button", { name: "脚本", exact: true }).click();
  await page.getByRole("button", { name: "文件目录", exact: true }).click();
  await expect(page.locator('[data-panel="explorer"]')).toBeVisible();
  await expect(page.locator("[data-tab-id]")).toHaveCount(0);
  await expect(fileEditor(page)).toHaveCount(0);

  // 关闭最后一个标签后再往返，已关闭的标签不会被恢复。
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(fileEditor(page)).toBeVisible();
  await page.locator('[data-tab-id="preview:file.ts"] button[title="关闭 (Ctrl+W)"]').click();
  await expect(page.locator("[data-tab-id]")).toHaveCount(0);
  await page.getByRole("button", { name: "脚本", exact: true }).click();
  await page.getByRole("button", { name: "文件目录", exact: true }).click();
  await expect(page.locator("[data-tab-id]")).toHaveCount(0);
  await expect(fileEditor(page)).toHaveCount(0);
  await expect(page.locator('[data-panel="explorer"]')).toBeVisible();

  // 仍可正常打开文件。
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(page.locator('[data-tab-id="preview:file.ts"]')).toBeVisible();
  await expect(fileEditor(page)).toBeVisible();
  expect(errors).toEqual([]);
});

test("切换工作区后仍恢复各工作区在文件目录最后激活的标签", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?scripts&two-workspaces&documents");
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(fileEditor(page)).toContainText("const next = 2;");
  await page.getByRole("button", { name: "脚本", exact: true }).click();

  // 切到另一工作区（保持脚本视图），它的文件目录没有可恢复的标签。
  await page.locator('[data-ws-path="/fixture/other"]').click();
  await expect(page.locator('[data-ws-path="/fixture/other"]')).toHaveClass(/bg-vsc-active-inactive/);
  await page.getByRole("button", { name: "文件目录", exact: true }).click();
  await expect(page.locator('[data-panel="explorer"]')).toBeVisible();
  await expect(page.locator("[data-tab-id]")).toHaveCount(0);

  // 在另一工作区打开 second.txt 后切回脚本视图。
  await page.locator("aside").getByText("second.txt", { exact: true }).click();
  const secondTab = page.locator('[data-tab-id="preview:second.txt"]');
  await expect(secondTab).toHaveClass(/bg-vsc-active-inactive/);
  await page.getByRole("button", { name: "脚本", exact: true }).click();

  // 切回原工作区后，脚本视图不会抢占文件内容；进入文件目录才恢复该工作区曾打开的文件。
  await page.locator('[data-ws-path="/fixture/repo"]').click();
  await expect(page.locator('[data-ws-path="/fixture/repo"]')).toHaveClass(/bg-vsc-active-inactive/);
  await expect(page.locator("[data-tab-id]")).toHaveCount(0);
  await page.getByRole("button", { name: "文件目录", exact: true }).click();
  await expect(page.locator('[data-tab-id="preview:file.ts"]')).toHaveClass(/bg-vsc-active-inactive/);
  await expect(secondTab).toHaveCount(0);
  await expect(fileEditor(page)).toContainText("const next = 2;");

  // 再切到另一工作区：它是在脚本视图离开的，进入文件目录后同样恢复其 second.txt。
  await page.locator('[data-ws-path="/fixture/other"]').click();
  await expect(page.locator('[data-ws-path="/fixture/other"]')).toHaveClass(/bg-vsc-active-inactive/);
  await page.getByRole("button", { name: "文件目录", exact: true }).click();
  await expect(secondTab).toHaveClass(/bg-vsc-active-inactive/);
  await expect(page.locator('[data-tab-id="preview:file.ts"]')).toHaveCount(0);
  await expect(fileEditor(page)).toBeVisible();
});

test("脚本面板打开配置文件会直接显示新标签而非恢复旧文件", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?scripts&documents");
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(fileEditor(page)).toContainText("const next = 2;");

  await page.getByRole("button", { name: "脚本", exact: true }).click();
  await expect(page.getByText("package.json", { exact: true })).toBeVisible();
  await page.getByText("package.json", { exact: true }).hover();
  await page.getByRole("button", { name: "打开配置文件 (package.json)", exact: true }).click();

  await expect(page.getByRole("button", { name: "文件目录", exact: true })).toHaveClass(/bg-vsc-active-inactive/);
  const configTab = page.locator('[data-tab-id="preview:package.json"]');
  await expect(configTab).toBeVisible();
  await expect(configTab).toHaveClass(/bg-vsc-active-inactive/);
  await expect(page.locator('[data-tab-id="preview:file.ts"]')).not.toHaveClass(/bg-vsc-active-inactive/);
  await expect(fileEditor(page)).toBeVisible();
});
