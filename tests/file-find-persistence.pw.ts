import { expect, test, type Page } from "@playwright/test";

const editor = (page: Page) =>
  page.getByRole("textbox", { name: "文件内容编辑器", exact: true });
const findInput = (page: Page) => page.getByPlaceholder("查找");
const findCounter = (page: Page) =>
  findInput(page).locator('xpath=../../span[contains(@class,"tabular-nums")]');
const findOption = (page: Page, title: string) => page.getByTitle(title);

test("file find stays open with the same query, options and fresh matches across files", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));

  await page.goto("/tests/fixtures/app.html?documents&imports&changed");
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(editor(page)).toContainText('import { helper } from "./lib";');

  await editor(page).press("Control+f");
  const search = findInput(page);
  await expect(search).toBeVisible();
  await expect(search).toBeFocused();
  await search.fill("helper");
  await expect(findCounter(page)).toHaveText("1 / 3");

  for (const title of ["区分大小写 (Aa)", "全词匹配 (ab)", "使用正则表达式 (.*)"]) {
    const option = findOption(page, title);
    await option.click();
    await expect(option).toHaveAttribute("aria-pressed", "true");
  }
  // The active match index is file-level state: moving to the next match here
  // must not leak into the next file.
  await expect(findCounter(page)).toHaveText("1 / 3");
  await search.press("Enter");
  await expect(findCounter(page)).toHaveText("2 / 3");

  // Remounting the file page for another file keeps the widget open and typed query.
  await page.locator("aside").getByText("lib.ts", { exact: true }).click();
  await expect(editor(page)).toContainText("export const helper = 1;");
  await expect(search).toBeVisible();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("helper");
  await expect(findCounter(page)).toHaveText("1 / 1");
  for (const title of ["区分大小写 (Aa)", "全词匹配 (ab)", "使用正则表达式 (.*)"]) {
    await expect(findOption(page, title)).toHaveAttribute("aria-pressed", "true");
  }

  // Switching back recomputes the match count for the original file.
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(editor(page)).toContainText('import { helper } from "./lib";');
  await expect(search).toHaveValue("helper");
  await expect(findCounter(page)).toHaveText("1 / 3");

  // Esc closes the shared session: the next file opens without the widget.
  await search.press("Escape");
  await expect(search).toHaveCount(0);
  await page.locator("aside").getByText("second.txt", { exact: true }).click();
  await expect(editor(page)).toContainText("const next = 2;");
  await expect(search).toHaveCount(0);

  // Reopening keeps the last query and options even when the new file has no match.
  await editor(page).press("Control+f");
  await expect(search).toBeVisible();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("helper");
  await expect(findCounter(page)).toHaveText("无结果");
  for (const title of ["区分大小写 (Aa)", "全词匹配 (ab)", "使用正则表达式 (.*)"]) {
    await expect(findOption(page, title)).toHaveAttribute("aria-pressed", "true");
  }
  expect(errors).toEqual([]);
});

test("workdir diff tabs share one find widget and only the active editor owns it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));

  await page.goto("/tests/fixtures/app.html?documents&longdiff&changed&staged");
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  const group = (title: string) =>
    page.locator("aside section").filter({
      has: page.locator("header span", { hasText: new RegExp(`^${title}$`) }),
    });

  await group("更改").getByText("file.ts", { exact: true }).click();
  const editable = page.locator('[data-diff-scroller="merge"][data-diff-mode="editable"]');
  await expect(editable).toBeVisible();
  await page.getByRole("textbox", { name: "工作区内容编辑器", exact: true }).press("Control+f");

  const search = findInput(page);
  await expect(search).toBeVisible();
  await expect(search).toBeFocused();
  await search.fill("updated");
  await expect(findCounter(page)).toHaveText("1 / 2");

  // Both diff tabs stay mounted; the read-only tab opened from the same workspace
  // picks up the session, while the now-hidden editable tab unmounts its widget.
  await group("已暂存的更改").getByText("file.ts", { exact: true }).click();
  await expect(page.locator('[data-diff-scroller="merge"][data-diff-mode="readonly"]')).toBeVisible();
  await expect(search).toHaveCount(1);
  await expect(search).toBeVisible();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("updated");
  await expect(findCounter(page)).toHaveText("1 / 2");

  await page.locator('[data-tab-id="workdir:unstaged:file.ts"]').click();
  await expect(editable).toBeVisible();
  await expect(search).toHaveCount(1);
  await expect(search).toBeVisible();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("updated");
  await expect(findCounter(page)).toHaveText("1 / 2");
  expect(errors).toEqual([]);
});
