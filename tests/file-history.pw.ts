import { expect, test, type Page } from "@playwright/test";

const calls = (page: Page, command: string) => page.evaluate(command => (window as unknown as {__fixture:{calls:{command:string;args:Record<string,unknown>}[]}}).__fixture.calls.filter(call => call.command === command), command);

test("file history opens in the left panel and selected commit opens a read-only snapshot", async ({page}) => {
  await page.goto("/tests/fixtures/app.html?documents&snapshot");
  await page.locator("aside").getByText("file.ts", {exact:true}).click();
  await expect(page.getByRole("textbox", {name:"文件内容编辑器", exact:true})).toBeVisible();
  await page.locator(".cm-lineNumbers .cm-gutterElement").filter({hasText:/^1$/}).hover();
  await expect(page.getByText(/Fixture Author/)).toBeVisible({timeout:3000});
  await page.getByRole("button", {name:"查看文件历史", exact:true}).click();
  const panel = page.getByLabel("文件修改历史", {exact:true});
  await expect(panel.getByText("fixture file change", {exact:true})).toBeVisible();
  expect((await calls(page,"repo_file_history"))[0].args.path).toBe("file.ts");
  await panel.getByText("fixture file change", {exact:true}).click();
  await expect(page.locator('[data-tab-id^="commit-preview:"]')).toBeVisible();
  await expect(page.getByText(/historical version/)).toBeVisible();
  await page.getByRole("button", {name:"返回左侧面板", exact:true}).click();
  await expect(page.locator("aside").getByText("file.ts", {exact:true})).toBeVisible();
});

test("a file without git history shows pending blame instead of a read error", async ({page}) => {
  await page.goto("/tests/fixtures/app.html?documents&pending-blame");
  await page.locator("aside").getByText("file.ts", {exact:true}).click();
  await expect(page.getByRole("textbox", {name:"文件内容编辑器", exact:true})).toBeVisible();
  await page.locator(".cm-lineNumbers .cm-gutterElement").filter({hasText:/^1$/}).hover();
  const blame = page.locator(".cm-blame-inline");
  await expect(blame).toContainText("未提交");
  await expect(blame).toHaveAttribute("title", /文件修改于/);
  await expect(page.getByText("行归属读取失败")).toHaveCount(0);
  await expect(page.getByRole("button", {name:"查看文件历史", exact:true})).toBeVisible();
});
