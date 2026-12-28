import { expect, test, type Page } from "@playwright/test";

const calls = (page: Page, command: string) =>
  page.evaluate(
    (name) =>
      (window as unknown as { __fixture: { calls: { command: string; args: Record<string, unknown> }[] } }).__fixture.calls
        .filter((call) => call.command === name),
    command,
  );

test("双击标签栏空白创建临时文件，Ctrl+S 选择位置保存后继续作为普通文件编辑", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/fixtures/app.html?explorer");
  const tabBar = page.locator("[data-editor-tab-bar]");
  await expect(tabBar).toBeVisible();
  await expect(tabBar).toContainText("双击标签栏空白处新建临时文件");

  await tabBar.dblclick();
  const temporaryTab = page.locator('[data-tab-id^="preview:untitled:"]');
  await expect(temporaryTab).toHaveCount(1);
  await expect(temporaryTab).toContainText("未命名 1");
  await expect(temporaryTab).toContainText("临时");

  const editor = page.getByRole("textbox", { name: "文件内容编辑器", exact: true });
  await expect(editor).toBeVisible();
  await editor.fill("hello temp\n");

  // Ctrl+S 不直接写虚拟路径，而是弹出保存位置选择器。
  await editor.press("Control+s");
  const dialog = page.getByRole("dialog", { name: "另存为" });
  await expect(dialog).toBeVisible();
  expect(await calls(page, "repo_save_text_document_as")).toHaveLength(0);
  expect(await calls(page, "repo_save_text_document")).toHaveLength(0);

  // 进入 src 文件夹并修改文件名，目标路径预览随之更新。
  await dialog.getByRole("button", { name: "src", exact: true }).click();
  await dialog.getByLabel("文件名").fill("notes.ts");
  await expect(dialog.locator("[data-save-target]")).toHaveText("src/notes.ts");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();

  await expect.poll(async () => (await calls(page, "repo_save_text_document_as")).length).toBe(1);
  expect((await calls(page, "repo_save_text_document_as"))[0].args).toMatchObject({
    workspace: "/fixture/repo",
    path: "src/notes.ts",
    content: "hello temp\n",
    overwrite: false,
  });
  await expect(dialog).toHaveCount(0);

  // 临时标签迁移为真实文件标签，未保存标记消失，编辑内容保留。
  await expect(temporaryTab).toHaveCount(0);
  const savedTab = page.locator('[data-tab-id="preview:src/notes.ts"]');
  await expect(savedTab).toBeVisible();
  await expect(savedTab).toContainText("notes.ts");
  await expect(savedTab).not.toContainText("临时");
  await expect(savedTab.locator('[aria-label="未保存修改"]')).toHaveCount(0);
  await expect(editor).toContainText("hello temp");
  await expect(page.getByRole("complementary").getByText("工作区中不存在此文件", { exact: true })).toHaveCount(0);

  // 再次编辑并保存：已迁移的文档走普通保存，不再弹另存框。
  await editor.fill("hello after save\n");
  await editor.press("Control+s");
  await expect.poll(async () => (await calls(page, "repo_save_text_document")).length).toBe(1);
  expect((await calls(page, "repo_save_text_document"))[0].args).toMatchObject({
    workspace: "/fixture/repo",
    path: "src/notes.ts",
    content: "hello after save\n",
    expectedVersion: "version:hello temp\n",
  });
  await expect(dialog).toHaveCount(0);
  await expect(savedTab.locator('[aria-label="未保存修改"]')).toHaveCount(0);

  // 保存后的新文件可在资源管理器中看到。
  await expect(page.locator('[data-panel="explorer"]').getByText("notes.ts", { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("另存到已有文件时必须再次确认覆盖", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?explorer");
  await page.locator("[data-editor-tab-bar]").dblclick();
  const editor = page.getByRole("textbox", { name: "文件内容编辑器", exact: true });
  await expect(editor).toBeVisible();
  await editor.fill("overwrite existing\n");
  await editor.press("Control+s");

  const dialog = page.getByRole("dialog", { name: "另存为" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("文件名").fill("file.ts");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();

  await expect.poll(async () => (await calls(page, "repo_save_text_document_as")).length).toBe(1);
  expect((await calls(page, "repo_save_text_document_as"))[0].args).toMatchObject({
    path: "file.ts",
    overwrite: false,
  });
  await expect(dialog.getByRole("alert")).toContainText("目标文件已存在");
  await expect(dialog.getByRole("button", { name: "覆盖保存", exact: true })).toBeVisible();
  await expect(page.locator('[data-tab-id^="preview:untitled:"]')).toHaveCount(1);

  await dialog.getByRole("button", { name: "覆盖保存", exact: true }).click();
  await expect.poll(async () => (await calls(page, "repo_save_text_document_as")).length).toBe(2);
  expect((await calls(page, "repo_save_text_document_as"))[1].args).toMatchObject({
    path: "file.ts",
    overwrite: true,
    content: "overwrite existing\n",
  });
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-tab-id="preview:file.ts"]')).toBeVisible();
  await expect(page.locator('[data-tab-id^="preview:untitled:"]')).toHaveCount(0);
  await expect(editor).toContainText("overwrite existing");
});

test("关闭未保存的临时文件并选择保存后，另存完成会继续关闭原标签", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?explorer");
  await page.locator("[data-editor-tab-bar]").dblclick();
  const editor = page.getByRole("textbox", { name: "文件内容编辑器", exact: true });
  await expect(editor).toBeVisible();
  await editor.fill("close after save\n");
  await editor.press("Control+w");

  const question = page.getByRole("dialog", { name: "保存对以下文件的修改？" });
  await expect(question).toBeVisible();
  await expect(question).toContainText("未命名 1");
  await question.getByRole("button", { name: "保存", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "另存为" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("文件名").fill("closed-after-save.txt");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();

  await expect.poll(async () => (await calls(page, "repo_save_text_document_as")).length).toBe(1);
  expect((await calls(page, "repo_save_text_document_as"))[0].args).toMatchObject({
    path: "closed-after-save.txt",
    content: "close after save\n",
  });
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-tab-id^="preview:"]')).toHaveCount(0);
});
