import { expect, test, type Page } from "@playwright/test";

const editor = (page: Page) => page.getByRole("textbox", { name: "文件内容编辑器", exact: true });
const calls = (page: Page, command: string) =>
  page.evaluate(
    (command) =>
      (window as unknown as { __fixture: { calls: { command: string; args: Record<string, unknown> }[] } }).__fixture.calls
        .filter((call) => call.command === command),
    command,
  );

async function openImportSource(page: Page, extra = "") {
  await page.goto(`/tests/fixtures/app.html?documents&changed&imports${extra}`);
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(editor(page).locator(".cm-import-link").filter({ hasText: "./lib" }).first()).toBeVisible();
}

async function linkBox(page: Page, text: string, root = editor(page)) {
  const link = root.locator(".cm-import-link").filter({ hasText: text }).first();
  await expect(link).toBeVisible();
  const box = await link.boundingBox();
  expect(box, `import link ${text} should have a layout box`).not.toBeNull();
  return box!;
}

async function ctrlClick(page: Page, root = editor(page), text = "./lib") {
  const box = await linkBox(page, text, root);
  await page.keyboard.down("Control");
  try {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  } finally {
    await page.keyboard.up("Control");
  }
}

test("ordinary clicks and comments do not navigate; Ctrl+click opens the target tab", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openImportSource(page);

  await expect(editor(page).locator(".cm-import-link").filter({ hasText: "./ghost" })).toHaveCount(0);
  await expect(editor(page).locator(".cm-import-link").filter({ hasText: "./fake" })).toHaveCount(0);

  const box = await linkBox(page, "./lib");
  const link = editor(page).locator(".cm-import-link").filter({ hasText: "./lib" }).first();
  await page.keyboard.down("Control");
  try {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(link).toHaveCSS("cursor", "pointer");
    await expect(link).toHaveCSS("text-decoration-line", "underline");
  } finally {
    await page.keyboard.up("Control");
  }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down("Control");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 24, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Control");
  expect(await calls(page, "repo_resolve_import")).toHaveLength(0);
  await expect(page.locator('[data-tab-id="preview:lib.ts"]')).toHaveCount(0);

  await ctrlClick(page);
  await expect(page.locator('[data-tab-id="preview:lib.ts"]')).toHaveCount(1);
  await expect(editor(page)).toContainText("export const helper = 1;");
  await expect(page.locator('[data-tab-id="preview:file.ts"]')).toHaveCount(1);
  expect(await calls(page, "repo_resolve_import")).toHaveLength(1);
  expect(await calls(page, "system_open_file")).toHaveLength(0);
  expect(errors).toEqual([]);
});

test("unsaved source and an existing dirty target survive import navigation", async ({ page }) => {
  await openImportSource(page);

  await page.locator("aside").getByText("lib.ts", { exact: true }).click();
  await expect(editor(page)).toContainText("export const helper = 1;");
  await editor(page).fill("export const helper = 99;\n");
  await expect(page.locator('[data-tab-id="preview:lib.ts"] [aria-label="未保存修改"]')).toBeVisible();

  await page.locator('[data-tab-id="preview:file.ts"]').click();
  await editor(page).fill('import { helper } from "./lib";\nconst draft = 1;\n');
  await expect(page.locator('[data-tab-id="preview:file.ts"] [aria-label="未保存修改"]')).toBeVisible();
  await expect(editor(page).locator(".cm-import-link").filter({ hasText: "./lib" })).toBeVisible();

  await ctrlClick(page);
  await expect(page.locator('[data-tab-id="preview:lib.ts"]')).toHaveCount(1);
  await expect(editor(page)).toContainText("export const helper = 99;");
  await expect(page.locator('[data-tab-id="preview:lib.ts"] [aria-label="未保存修改"]')).toBeVisible();

  await page.locator('[data-tab-id="preview:file.ts"]').click();
  await expect(editor(page)).toContainText("const draft = 1;");
  await expect(page.locator('[data-tab-id="preview:file.ts"] [aria-label="未保存修改"]')).toBeVisible();
  expect(await calls(page, "repo_save_text_document")).toHaveLength(0);
});

test("unresolved local imports and external packages stay in the current tab with feedback", async ({ page }) => {
  await openImportSource(page);

  await ctrlClick(page, editor(page), "./missing");
  await expect(page.getByRole("alert").filter({ hasText: "无法解析导入路径" })).toContainText("未找到对应的本地文件");
  await expect(page.locator('[data-tab-id="preview:missing"]')).toHaveCount(0);
  await expect(editor(page)).toContainText('import missing from "./missing";');

  await ctrlClick(page, editor(page), "react");
  await expect(page.getByRole("status").filter({ hasText: "不是当前工作区内的文件" })).toContainText("react");
  await expect(page.locator('[data-tab-id="preview:react"]')).toHaveCount(0);
  expect(await calls(page, "system_open_file")).toHaveLength(0);
});

test("the editable side of a working-tree diff can open imports; the old side is not linked", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?documents&changed&imports");
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  const right = page.getByRole("textbox", { name: "工作区内容编辑器", exact: true });
  await expect(right.locator(".cm-import-link").filter({ hasText: "./lib" }).first()).toBeVisible();
  await expect(page.locator(".cm-merge-a .cm-import-link")).toHaveCount(0);

  await ctrlClick(page, right);
  await expect(page.locator('[data-tab-id="preview:lib.ts"]')).toHaveCount(1);
  await expect(editor(page)).toContainText("export const helper = 1;");
  await expect(page.locator('[data-tab-id="workdir:unstaged:file.ts"]')).toHaveCount(1);
});
