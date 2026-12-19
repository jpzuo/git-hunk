import { expect, test, type Page } from "@playwright/test";
const editor = (page: Page) => page.getByRole("textbox", {name: "文件内容编辑器", exact: true});
const calls = (page: Page, command: string) => page.evaluate(command => (window as unknown as {__fixture: {calls: {command: string; args: Record<string, unknown>}[]}}).__fixture.calls.filter(call => call.command === command), command);
async function openFile(page: Page, extra = "", file = "file.ts") {
  await page.goto(`/tests/fixtures/app.html?documents&changed${extra}`);
  await page.locator("aside").getByText(file, {exact: true}).click();
  await expect(editor(page)).toBeVisible();
}
async function replace(page: Page, content: string) { await editor(page).fill(content); await expect(page.locator('[data-tab-id="preview:file.ts"] [aria-label="未保存修改"]')).toBeVisible(); }

test("directory editing, switching, undo, manual save and Markdown draft preview", async ({page}) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await openFile(page);
  await expect(editor(page).locator(".document-syntax-token").getByText("const", {exact: true})).toHaveCSS("color", "rgb(86, 156, 214)");
  await expect(page.getByRole("button", {name: /^保存(文件|全部) \(Ctrl\+/})).toHaveCount(0);
  await replace(page, "const changed = 42;\n");
  await expect(editor(page).locator(".document-syntax-token").getByText("changed", {exact: true})).toHaveCSS("color", "rgb(79, 193, 255)");
  expect(await calls(page, "repo_save_text_document")).toHaveLength(0);
  await page.locator("aside").getByText("second.txt", {exact: true}).click();
  await page.locator('[data-tab-id="preview:file.ts"]').click(); await expect(editor(page)).toContainText("const changed = 42;");
  await editor(page).press("Control+z"); await expect(editor(page)).toContainText("const next = 2;");
  await editor(page).press("Control+Shift+z"); await expect(editor(page)).toContainText("const changed = 42;");
  await editor(page).press("Control+s");
  await expect.poll(async () => (await calls(page, "repo_save_text_document")).length).toBe(1);
  await expect(page.locator('[data-tab-id="preview:file.ts"] [aria-label="未保存修改"]')).toHaveCount(0);
  expect(await calls(page, "repo_stage_file")).toHaveLength(0);
  await page.locator("aside").getByText("README.md", {exact: true}).click();
  await editor(page).fill("# Draft heading\n");
  await page.getByRole("button", {name: "预览 Markdown", exact: true}).click();
  await expect(page.getByRole("heading", {name: "Draft heading", exact: true})).toBeVisible();
  await page.getByRole("button", {name: "查看源码", exact: true}).click(); await expect(editor(page)).toContainText("# Draft heading");
  expect(errors).toEqual([]);
});

test("dirty close supports cancel, save failure and discard; batch cancellation keeps tabs", async ({page}) => {
  await openFile(page, "&save-error"); await replace(page, "draft");
  await editor(page).press("Control+w"); const dialog = page.getByRole("dialog"); await expect(dialog).toContainText("保存对以下文件的修改");
  await dialog.getByRole("button", {name: "取消", exact: true}).click(); await expect(editor(page)).toContainText("draft");
  await editor(page).press("Control+w"); await dialog.getByRole("button", {name: "保存", exact: true}).click();
  await expect(editor(page)).toBeVisible(); await expect(page.getByRole("status")).toContainText("模拟保存失败");
  await page.locator("aside").getByText("second.txt", {exact: true}).click();
  await page.getByRole("button", {name: "全部关闭标签页", exact: true}).click();
  await dialog.getByRole("button", {name: "取消", exact: true}).click(); await expect(page.locator("[data-tab-id]")).toHaveCount(2);
  await page.locator('[data-tab-id="preview:file.ts"]').click(); await editor(page).press("Control+w");
  await dialog.getByRole("button", {name: "不保存", exact: true}).click(); await expect(page.locator('[data-tab-id="preview:file.ts"]')).toHaveCount(0);
});

test("unstaged right side shares draft and history; hunk actions wait for save", async ({page}) => {
  await openFile(page); await replace(page, "const draft = 3;\n");
  await page.getByRole("button", {name: "工作区", exact: true}).click();
  await page.locator("aside").getByText("file.ts", {exact: true}).click();
  const right = page.getByRole("textbox", {name: "工作区内容编辑器", exact: true});
  await expect(right.locator(".document-syntax-token").getByText("const", {exact: true})).toHaveCSS("color", "rgb(86, 156, 214)");
  await expect(page.locator(".cm-merge-a .document-syntax-token").getByText("const", {exact: true})).toHaveCSS("color", "rgb(86, 156, 214)");
  await expect(page.getByRole("button", {name: /^保存(文件|全部) \(Ctrl\+/})).toHaveCount(0);
  await expect(right).toContainText("const draft = 3;"); await expect(page.getByRole("button", {name: "暂存变更块 1", exact: true})).toHaveCount(0);
  await expect(page.getByText("未保存 · 保存后更新变更块操作", {exact: true})).toBeVisible();
  await right.fill("const diffDraft = 4;\n"); await page.locator('[data-tab-id="preview:file.ts"]').click();
  await expect(editor(page)).toContainText("const diffDraft = 4;"); await editor(page).press("Control+z"); await expect(editor(page)).toContainText("const draft = 3;");
  await page.locator('[data-tab-id="workdir:unstaged:file.ts"]').click(); await right.press("Control+s");
  await expect(page.getByRole("button", {name: "暂存变更块 1", exact: true})).toBeEnabled();
  await page.getByRole("button", {name: "暂存变更块 1", exact: true}).click();
  await expect.poll(async () => (await calls(page, "repo_stage_hunk")).length).toBe(1);
  expect((await calls(page, "repo_stage_hunk"))[0].args.expectedVersion).toBe("displayed-version");
});

test("external change and deletion preserve draft and require explicit overwrite or recreation", async ({page}) => {
  await openFile(page); await replace(page, "draft");
  await page.evaluate(() => (window as unknown as {__fixture: {changeDocument: (path: string, value: string | null) => void}}).__fixture.changeDocument("file.ts", "external"));
  await page.getByRole("button", {name: "刷新文件", exact: true}).click(); await expect(page.getByRole("status")).toContainText("磁盘文件已变化");
  await page.getByRole("button", {name: "比较磁盘内容", exact: true}).click();
  await expect(page.getByRole("dialog", {name: "比较磁盘内容"})).toContainText("external");
  await page.getByRole("button", {name: "关闭比较", exact: true}).click(); await expect(editor(page)).toContainText("draft");
  await page.getByRole("button", {name: "覆盖磁盘", exact: true}).click();
  await expect.poll(async () => (await calls(page, "repo_save_text_document")).length).toBe(1);
  expect((await calls(page, "repo_save_text_document"))[0].args.expectedVersion).toBe("version:external");
  await replace(page, "recreated");
  await page.evaluate(() => (window as unknown as {__fixture: {changeDocument: (path: string, value: string | null) => void}}).__fixture.changeDocument("file.ts", null));
  await page.getByRole("button", {name: "刷新文件", exact: true}).click(); await expect(page.getByRole("status")).toContainText("删除");
  await page.getByRole("button", {name: "重新创建文件", exact: true}).click();
  await expect.poll(async () => (await calls(page, "repo_save_text_document")).length).toBe(2);
  expect((await calls(page, "repo_save_text_document"))[1].args.recreate).toBe(true);
});

test("save in flight retains subsequent input as unsaved", async ({page}) => {
  await openFile(page, "&save-delay"); await replace(page, "saved first"); await editor(page).press("Control+s");
  await expect.poll(async () => (await calls(page, "repo_save_text_document")).length).toBe(1);
  await editor(page).fill("typed later"); await page.evaluate(() => (window as unknown as {__fixture: {releaseDocumentSave: () => void}}).__fixture.releaseDocumentSave());
  await expect(page.locator('[data-tab-id="preview:file.ts"] [aria-label="未保存修改"]')).toBeVisible(); await expect(editor(page)).toContainText("typed later");
});

test("save-all and inactive workspace drafts stay isolated; closing a workspace can be cancelled", async ({page}) => {
  await openFile(page, "&two-workspaces"); await replace(page, "repo draft");
  await page.locator('[data-ws-path="/fixture/other"]').click();
  await page.locator("aside").getByText("file.ts", {exact: true}).click(); await replace(page, "other draft");
  await editor(page).press("Control+Shift+s");
  await expect.poll(async () => (await calls(page, "repo_save_text_document")).length).toBe(1);
  expect((await calls(page, "repo_save_text_document"))[0].args.workspace).toBe("/fixture/other");
  await page.locator('[data-ws-path="/fixture/repo"]').click(); await expect(editor(page)).toContainText("repo draft");
  await page.locator('[data-ws-path="/fixture/repo"] button').click();
  await page.getByRole("dialog").getByRole("button", {name: "取消", exact: true}).click();
  await expect(editor(page)).toContainText("repo draft"); expect(await calls(page, "workspace_close")).toHaveLength(0);
});

test("staging asks to save and proceeds only after confirmation", async ({page}) => {
  await openFile(page); await replace(page, "draft to stage");
  await page.getByRole("button", {name: "工作区", exact: true}).click();
  await page.locator("aside").getByText("file.ts", {exact: true}).click();
  await page.getByRole("button", {name: "暂存文件", exact: true}).click();
  await expect(page.getByRole("dialog")).toContainText("请先保存");
  await page.getByRole("dialog").getByRole("button", {name: "取消", exact: true}).click();
  expect(await calls(page, "repo_stage_file")).toHaveLength(0);
  await page.getByRole("button", {name: "暂存文件", exact: true}).click();
  await page.getByRole("dialog").getByRole("button", {name: "保存并继续", exact: true}).click();
  await expect.poll(async () => (await calls(page, "repo_stage_file")).length).toBe(1);
  const save = (await calls(page, "repo_save_text_document"))[0]; expect(String(save.args.content).trimEnd()).toBe("draft to stage");
  await expect(page.getByRole("textbox", {name: "工作区内容编辑器", exact: true})).toHaveCount(0);
});

test("real quit checks all drafts and cancellation never invokes the quit command", async ({page}) => {
  await openFile(page); await replace(page, "quit draft");
  const emitQuit = () => page.evaluate(() => (window as unknown as {__fixture: {emit: (event: string, payload: unknown) => void}}).__fixture.emit("app://quit-requested", null));
  await emitQuit(); await expect(page.getByRole("dialog")).toContainText("退出前保存");
  await page.getByRole("dialog").getByRole("button", {name: "取消", exact: true}).click();
  expect(await calls(page, "app_quit_confirmed")).toHaveLength(0); await expect(editor(page)).toContainText("quit draft");
  await emitQuit(); await page.getByRole("dialog").getByRole("button", {name: "保存", exact: true}).click();
  await expect.poll(async () => (await calls(page, "app_quit_confirmed")).length).toBe(1);
  expect(await calls(page, "repo_save_text_document")).toHaveLength(1);
});

test("update install is cancelled before the backend receives an install request", async ({page}) => {
  await openFile(page); await replace(page, "update draft");
  await page.getByRole("button", {name: "命令面板 Ctrl+Shift+P", exact: true}).click();
  await page.getByPlaceholder("搜索操作，例如：合并分支、拉取、提交…").fill("app.showAbout"); await page.keyboard.press("Enter");
  await page.getByRole("button", {name: "检查更新", exact: true}).click();
  await page.getByRole("dialog").getByRole("button", {name: "下载并安装", exact: true}).click();
  const question = page.getByRole("dialog", {name: "安装更新前保存所有工作区的修改？", exact: true});
  await expect(question).toBeVisible();
  await question.getByRole("button", {name: "取消", exact: true}).click();
  await expect(page.getByRole("dialog").getByRole("button", {name: "下载并安装", exact: true})).toBeEnabled(); expect(await calls(page, "update_install")).toHaveLength(0);
});

test("find highlights survive continued typing and mixed endings survive undo and redo", async ({page}) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await openFile(page, "&mixed-eol");
  await editor(page).fill("replacement\ntext"); await editor(page).press("Control+z");
  await expect(editor(page)).toContainText("one");
  await editor(page).press("Control+Shift+z"); await expect(editor(page)).toContainText("replacement");
  await editor(page).press("Control+z");
  await editor(page).press("Control+End"); await editor(page).press("!");
  await editor(page).press("Control+s");
  await expect.poll(async () => (await calls(page, "repo_save_text_document")).length).toBe(1);
  expect((await calls(page, "repo_save_text_document"))[0].args.content).toBe("\uFEFFone\r\ntwo\nlast!");
  await editor(page).press("Control+f");
  const search = page.getByPlaceholder("查找");
  await search.fill("one"); await expect(page.locator(".document-find-active")).toContainText("one");
  await editor(page).press("Control+End"); await editor(page).press("x");
  await expect(editor(page)).toContainText("last!x"); expect(errors).toEqual([]);
});

test("recently closed saved files retain undo history and cold files are excluded from event refresh", async ({page}) => {
  await openFile(page); await replace(page, "saved recent draft"); await editor(page).press("Control+s");
  await expect(page.locator('[data-tab-id="preview:file.ts"] [aria-label="未保存修改"]')).toHaveCount(0);
  await page.locator('[data-tab-id="preview:file.ts"] button').click();
  await expect(page.locator('[data-tab-id="preview:file.ts"]')).toHaveCount(0);
  const before = (await calls(page, "repo_read_text_document")).length;
  await page.evaluate(() => (window as unknown as {__fixture: {emit: (event: string, payload: unknown) => void}}).__fixture.emit("repo://changed", "/fixture/repo"));
  await expect.poll(async () => (await calls(page, "repo_status")).length).toBeGreaterThan(1);
  expect((await calls(page, "repo_read_text_document")).length).toBe(before);
  await page.locator("aside").getByText("file.ts", {exact: true}).click();
  await expect(editor(page)).toContainText("saved recent draft");
  await editor(page).press("Control+z"); await expect(editor(page)).toContainText("const next = 2;");
  await expect(page.locator('[data-tab-id="preview:file.ts"] [aria-label="未保存修改"]')).toBeVisible();
});
