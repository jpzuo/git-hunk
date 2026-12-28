import { expect, test, type Page } from "@playwright/test";

const fixture = "/tests/fixtures/merge-workspace.html";

const PREFIX = Array.from({ length: 35 }, (_, index) => `const before${index} = ${index};\n`).join("");
const SUFFIX = Array.from({ length: 65 }, (_, index) => `const after${index} = ${index};\n`).join("");
const LOCAL = "const value = 1;\nconst extra = true;\n";
const INCOMING = "const value = 2;\n";
const MIDDLE = "const shared = 1;\n";
const INSERTED_LOCAL = "const insertedLocal = 1;\n";
const INSERTED_INCOMING = "const insertedRemote = 2;\n";

const editor = (page: Page) => page.locator(".cm-editor");
const editorContent = (page: Page) => page.locator(".cm-content");
const lens = (page: Page, index: number) => page.locator(`[data-conflict-lens="${index}"]`);
const lensButton = (page: Page, index: number, name: string) =>
  lens(page, index).getByRole("button", { name, exact: true });
const applyButton = (page: Page) => page.getByRole("button", { name: "应用更改", exact: true });
const saveCloseButton = (page: Page) => page.getByRole("button", { name: "保存并关闭", exact: true });
const markersCleared = (page: Page) => page.getByText("冲突标记已清除，尚未应用", { exact: true });
const noTextBlocks = (page: Page) => page.getByText("未解决：没有文本冲突块", { exact: true });
const conflictKindBanner = (page: Page) => page.locator("[data-conflict-kind-banner]");
const unresolved = (page: Page, count: number) =>
  page.getByText(`${count} 个文本冲突块未解决`, { exact: true });
const savedResult = (page: Page) => page.getByLabel("已保存结果");
const rawMarkerLine = (page: Page, text: string) =>
  page
    .locator("[data-conflict-editor] .cm-line.cm-conflict-marker-line")
    .filter({ hasText: text })
    .first();

const pageErrors = new WeakMap<Page, string[]>();

async function openFixture(page: Page, query = "") {
  let errors = pageErrors.get(page);
  if (!errors) {
    errors = [];
    pageErrors.set(page, errors);
    page.on("pageerror", (error) => errors!.push(error.message));
  }
  await page.goto(fixture + query);
  await expect(page.getByRole("region", { name: "解决合并冲突" })).toBeVisible();
  return errors;
}

async function clickLens(page: Page, index: number, name: string) {
  await lensButton(page, index, name).click();
}

async function useMenu(page: Page, name: string) {
  await page.locator('summary[aria-label="更多合并操作"]').click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

async function expectSavedResult(page: Page, expected: string) {
  await expect.poll(async () => (await savedResult(page).textContent()) ?? "", { timeout: 15_000 }).toBe(
    expected,
  );
}

async function undoWithKeyboard(page: Page) {
  await editorContent(page).focus();
  // CodeMirror binds undo to Mod-z: Cmd on macOS, Ctrl on the other platforms.
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
}

async function appendToLine(page: Page, lineText: string, addition: string) {
  await page.locator(".cm-line").filter({ hasText: lineText }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(addition);
}

async function expectActiveBlock(page: Page, index: number) {
  await expect(page.locator("[data-conflict-active]")).toHaveAttribute(
    "data-conflict-active",
    String(index),
  );
}

async function expectSyntaxHighlighted(page: Page) {
  await expect(
    page.locator("[data-conflict-editor] .cm-line .document-syntax-token").first(),
  ).toBeVisible();
}

/**
 * The inline editor is the only conflict editing surface now. Legacy file
 * chrome, the conflict nav strip, the sticky action toolbar, and the old
 * marker-label widgets must stay gone.
 */
async function expectNoLegacyChrome(page: Page) {
  for (const selector of [
    "[data-conflict-file-list]",
    "[data-conflict-file]",
    'select[aria-label="切换冲突文件"]',
    "[data-conflict-nav]",
    "[data-conflict-jump]",
    "[data-conflict-toolbar]",
    "[data-conflict-label]",
    "[data-conflict-block]",
  ]) {
    await expect(page.locator(selector)).toHaveCount(0);
  }
  for (const name of ["上一个未解决冲突", "下一个未解决冲突"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
}

test("one inline editor exposes CodeLens actions, raw markers, syntax tokens, native undo/redo and exact apply", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=multiple");
  await expect(editor(page)).toHaveCount(1);
  await expectNoLegacyChrome(page);

  const header = page.getByRole("toolbar", { name: "合并工具栏" });
  await expect(header).toBeVisible();
  await expect(header).toContainText("demo.ts");
  await expect(page.locator('summary[aria-label="更多合并操作"]')).toBeVisible();
  for (const name of ["撤销合并编辑", "重做合并编辑", "自动换行"]) {
    await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  }

  // Each unresolved block gets a CodeLens block widget with four real buttons.
  await expect(lens(page, 0)).toBeVisible();
  await expect(lens(page, 0)).toHaveClass(/cm-conflict-lens/);
  await expect(lens(page, 1)).toBeVisible();
  for (const name of ["接受当前更改", "接受传入更改", "接受双方更改", "比较更改"]) {
    await expect(lensButton(page, 0, name)).toBeVisible();
  }

  // Raw conflict markers remain in the document, with the new line classes.
  await expect(rawMarkerLine(page, "<<<<<<< HEAD")).toBeVisible();
  await expect(rawMarkerLine(page, "=======")).toBeVisible();
  await expect(rawMarkerLine(page, ">>>>>>> branch")).toBeVisible();
  await expect(page.locator("[data-conflict-editor] .cm-conflict-marker-line").first()).toBeVisible();
  for (const className of [
    "cm-conflict-ours-line",
    "cm-conflict-theirs-line",
    "cm-conflict-changed-ours",
    "cm-conflict-changed-theirs",
  ]) {
    await expect(page.locator(`[data-conflict-editor] .${className}`).first()).toBeVisible();
  }

  // The conflict editor now uses the same Shiki worker tokens as normal previews.
  await expectSyntaxHighlighted(page);

  await expect(unresolved(page, 2)).toBeVisible();
  await expect(applyButton(page)).toBeDisabled();
  await expect(saveCloseButton(page)).toBeDisabled();
  await expectActiveBlock(page, 0);

  await clickLens(page, 0, "接受传入更改");
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(1);
  await expect(lens(page, 1)).toHaveCount(0);
  await expect(lens(page, 0)).toBeVisible();
  await expect(rawMarkerLine(page, "<<<<<<< HEAD")).toBeVisible();
  await expect(applyButton(page)).toBeDisabled();
  await expectActiveBlock(page, 0);

  // Undo is CodeMirror's native history and brings the whole block back.
  await undoWithKeyboard(page);
  await expect(unresolved(page, 2)).toBeVisible();
  await expect(lens(page, 0)).toBeVisible();
  await expect(lens(page, 1)).toBeVisible();
  await expect(rawMarkerLine(page, "<<<<<<< HEAD")).toBeVisible();
  await expect(applyButton(page)).toBeDisabled();
  await expectActiveBlock(page, 0);

  await page.getByRole("button", { name: "重做合并编辑", exact: true }).click();
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(1);
  await expect(lens(page, 1)).toHaveCount(0);
  await expect(applyButton(page)).toBeDisabled();

  await clickLens(page, 0, "接受当前更改");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await expect(page.locator(".cm-conflict-marker-line")).toHaveCount(0);
  await expect(applyButton(page)).toBeEnabled();
  await expect(editor(page)).toHaveCount(1);

  await applyButton(page).click();
  await expectSavedResult(page, PREFIX + INCOMING + MIDDLE + LOCAL + SUFFIX);
  await expect(page.getByLabel("已保存暂存选项")).toHaveText("true");
  await expect(page.getByLabel("应用后暂存")).toBeChecked();
  expect(errors).toEqual([]);
});

test("direct keyboard editing inside a conflict block works in place and native undo restores it", async ({ page }) => {
  const errors = await openFixture(page);
  await expect(editor(page)).toHaveCount(1);
  await expect(lens(page, 0)).toBeVisible();
  await expect(unresolved(page, 1)).toBeVisible();

  await appendToLine(page, "const extra = true;", " // inline edit");
  await expect(page.locator(".cm-line").filter({ hasText: "// inline edit" })).toBeVisible();
  await expect(editor(page)).toHaveCount(1);
  await expect(lens(page, 0)).toBeVisible();
  await expect(rawMarkerLine(page, "<<<<<<< HEAD")).toBeVisible();
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(applyButton(page)).toBeDisabled();

  await undoWithKeyboard(page);
  await expect(page.locator(".cm-line").filter({ hasText: "// inline edit" })).toHaveCount(0);
  await expect(lens(page, 0)).toBeVisible();
  await expect(rawMarkerLine(page, "<<<<<<< HEAD")).toBeVisible();
  await expect(applyButton(page)).toBeDisabled();

  await clickLens(page, 0, "接受传入更改");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await applyButton(page).click();
  await expectSavedResult(page, PREFIX + INCOMING + SUFFIX);
  await expect(editor(page)).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("both sides, the compare drawer, whole-file local, and the read-only base drawer", async ({ page }) => {
  const errors = await openFixture(page);
  await expect(lens(page, 0)).toBeVisible();

  await clickLens(page, 0, "比较更改");
  let compare = page.locator("[data-conflict-compare]");
  await expect(compare).toBeVisible();
  await expect(compare).toContainText("本地版本");
  await expect(compare).toContainText("传入版本");
  await expect(compare).toContainText("const value = 1;");
  await expect(compare).toContainText("const value = 2;");
  await expect(compare.locator('[contenteditable="true"]')).toHaveCount(0);
  await page.getByRole("button", { name: "关闭对照", exact: true }).click();
  await expect(compare).toBeHidden();

  await clickLens(page, 0, "接受双方更改");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await expect(page.locator(".cm-conflict-marker-line")).toHaveCount(0);
  await applyButton(page).click();
  await expectSavedResult(page, PREFIX + LOCAL + INCOMING + SUFFIX);
  await expect(applyButton(page)).toBeEnabled();

  // Successful apply removes the draft, so a reload starts from the fixture again.
  await page.reload();
  await expect(page.getByRole("region", { name: "解决合并冲突" })).toBeVisible();
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(lens(page, 0)).toBeVisible();

  await useMenu(page, "查看共同基准版本");
  compare = page.locator("[data-conflict-compare]");
  await expect(compare).toBeVisible();
  await expect(compare).toContainText("共同基准版本");
  await expect(compare).toContainText("const value = 0;");
  await expect(compare.locator('[contenteditable="true"]')).toHaveCount(0);
  await page.getByRole("button", { name: "关闭对照", exact: true }).click();
  await expect(compare).toBeHidden();

  await useMenu(page, "使用整个本地版本");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await expect(page.locator(".cm-conflict-marker-line")).toHaveCount(0);
  await applyButton(page).click();
  await expectSavedResult(page, PREFIX + LOCAL + SUFFIX);
  await expect(page.getByLabel("已保存暂存选项")).toHaveText("true");
  expect(errors).toEqual([]);
});

test("F7 and Shift+F7 cycle conflicts, the second lens resolves only its block, and selection advances", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=multiple");
  await expect(lens(page, 0)).toBeVisible();
  await expect(lens(page, 1)).toBeVisible();
  await expectActiveBlock(page, 0);

  await editorContent(page).focus();
  await page.keyboard.press("F7");
  await expectActiveBlock(page, 1);
  await expect(lens(page, 1)).toBeVisible();
  await page.keyboard.press("Shift+F7");
  await expectActiveBlock(page, 0);
  await page.keyboard.press("F7");
  await expectActiveBlock(page, 1);

  // The lens targets its own block, not merely the active one.
  await clickLens(page, 1, "接受传入更改");
  await expect(unresolved(page, 1)).toBeVisible();
  await expectActiveBlock(page, 0);
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(1);
  await expect(editorContent(page)).toContainText("const extra = true;");

  await clickLens(page, 0, "接受当前更改");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await applyButton(page).click();
  await expectSavedResult(page, PREFIX + LOCAL + MIDDLE + INCOMING + SUFFIX);
  expect(errors).toEqual([]);
});

test("deletion conflicts keep their raw markers and accepting the incoming deletion leaves an empty result", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=delete");
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(lens(page, 0)).toBeVisible();
  await expect(rawMarkerLine(page, "<<<<<<< HEAD")).toBeVisible();
  await expect(rawMarkerLine(page, "=======")).toBeVisible();
  await expect(rawMarkerLine(page, ">>>>>>> branch")).toBeVisible();
  await expect(page.locator("[data-conflict-editor] .cm-conflict-ours-line").first()).toBeVisible();

  await clickLens(page, 0, "接受传入更改");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await expect(page.locator(".cm-conflict-marker-line")).toHaveCount(0);
  await applyButton(page).click();
  await expectSavedResult(page, PREFIX + SUFFIX);
  await expect(page.getByLabel("已保存暂存选项")).toHaveText("true");
  expect(errors).toEqual([]);
});

test("accepting the local deletion removes the file, and add/add disables the base preview", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=file-deleted");
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(lens(page, 0)).toBeVisible();
  await useMenu(page, "使用整个本地版本");
  await expect(markersCleared(page)).toBeVisible();
  await expect(conflictKindBanner(page)).toContainText("本地版本删除了此文件");
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await expect(page.locator(".cm-conflict-marker-line")).toHaveCount(0);
  await expect(applyButton(page)).toBeEnabled();
  await applyButton(page).click();
  await expectSavedResult(page, "<deleted>");
  await expect(page.getByLabel("已保存暂存选项")).toHaveText("true");

  await openFixture(page, "?scenario=add-add");
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(lens(page, 0)).toBeVisible();
  await page.locator('summary[aria-label="更多合并操作"]').click();
  const baseItem = page.getByRole("menuitem", { name: "查看共同基准版本", exact: true });
  await expect(baseItem).toBeVisible();
  await expect(baseItem).toBeDisabled();
  await page.getByRole("menuitem", { name: "使用整个传入版本", exact: true }).click();
  await expect(markersCleared(page)).toBeVisible();
  await expect(conflictKindBanner(page)).toContainText("双方都新增了此文件");
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await applyButton(page).click();
  await expectSavedResult(page, "export const answer = 42;\n");
  expect(errors).toEqual([]);
});

test("recursive base content stays inside one outer conflict, and incomplete markers have no lens until fixed", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=recursive-base");
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(page.locator(".cm-conflict-lens")).toHaveCount(1);
  await expect(lens(page, 0)).toBeVisible();
  await expect(lens(page, 1)).toHaveCount(0);
  await expect(rawMarkerLine(page, "<<<<<<< HEAD")).toBeVisible();
  await expect(page.locator("[data-conflict-editor] .cm-conflict-base-line").first()).toBeVisible();

  await clickLens(page, 0, "比较更改");
  const compare = page.locator("[data-conflict-compare]");
  await expect(compare).toBeVisible();
  await expect(compare).toContainText("本地版本");
  await expect(compare).toContainText("传入版本");
  await expect(compare).toContainText("共同基准版本");
  await page.getByRole("button", { name: "关闭对照", exact: true }).click();
  await expect(compare).toBeHidden();

  await clickLens(page, 0, "接受传入更改");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await applyButton(page).click();
  await expectSavedResult(page, "{\nremote\n}\n");

  await openFixture(page, "?scenario=incomplete");
  await expect(editor(page)).toHaveCount(1);
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  const incompleteAlert = page.getByRole("alert").filter({ hasText: /不完整|无法识别/ });
  await expect(incompleteAlert.first()).toBeVisible();
  await expect(incompleteAlert.first()).toContainText(/不完整|无法识别/);
  await expect(applyButton(page)).toBeDisabled();
  await expect(saveCloseButton(page)).toBeDisabled();

  // Whole-file acceptance is the escape hatch for an unparseable block.
  await useMenu(page, "使用整个本地版本");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await expect(page.locator(".cm-conflict-marker-line")).toHaveCount(0);
  await expect(applyButton(page)).toBeEnabled();
  await applyButton(page).click();
  await expectSavedResult(page, PREFIX + LOCAL + SUFFIX);
  expect(errors).toEqual([]);
});

test("there is no extra file list or nav chrome, and the fixture's own file switch keeps per-file drafts", async ({ page }) => {
  const errors = await openFixture(page, "?files=2");
  await expect(editor(page)).toHaveCount(1);
  await expectNoLegacyChrome(page);

  const header = page.getByRole("toolbar", { name: "合并工具栏" });
  await expect(header).toContainText("demo.ts");
  await expect(lens(page, 0)).toBeVisible();
  await clickLens(page, 0, "接受传入更改");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator(".cm-conflict-lens")).toHaveCount(0);

  // The fixture owns file selection now (the conflict workspace has no rail).
  const fixtureToggle = page.getByRole("button", { name: "切换冲突文件", exact: true });
  await expect(fixtureToggle).toBeVisible();
  await fixtureToggle.click();
  await expect(header).toContainText("another/demo.ts");
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(lens(page, 0)).toBeVisible();
  await expect(editor(page)).toHaveCount(1);
  await fixtureToggle.click();
  await expect(header).toContainText("demo.ts");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator(".cm-conflict-lens")).toHaveCount(0);

  // Even on a small viewport the workspace must not grow a second file picker.
  await page.setViewportSize({ width: 520, height: 900 });
  await expectNoLegacyChrome(page);
  await fixtureToggle.click();
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(lens(page, 0)).toBeVisible();
  await fixtureToggle.click();
  await expect(markersCleared(page)).toBeVisible();
  await expect(editor(page)).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("an apply that leaves the file conflicted keeps the current file selected", async ({ page }) => {
  const errors = await openFixture(page, "?files=2&keep=1");
  const header = page.getByRole("toolbar", { name: "合并工具栏" });
  await expect(header).toContainText("demo.ts");
  await clickLens(page, 0, "接受传入更改");
  await expect(markersCleared(page)).toBeVisible();
  await applyButton(page).click();
  await expectSavedResult(page, PREFIX + INCOMING + SUFFIX);
  await expect(header).not.toContainText("another/demo.ts");
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("hidden tabs, a failed apply, and reload all preserve the resolved draft", async ({ page }) => {
  const errors = await openFixture(page, "?files=2&save=fail");
  await expect(lens(page, 0)).toBeVisible();
  await clickLens(page, 0, "接受传入更改");
  await expect(markersCleared(page)).toBeVisible();

  const hide = page.getByRole("button", { name: "切换其他标签", exact: true });
  await hide.click();
  await expect(editor(page)).toBeHidden();
  await hide.click();
  await expect(editor(page)).toBeVisible();
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator(".cm-conflict-lens")).toHaveCount(0);

  await applyButton(page).click();
  const failure = page.getByRole("alert").filter({ hasText: "模拟保存失败" });
  await expect(failure).toBeVisible();
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator(".cm-conflict-lens")).toHaveCount(0);
  await expect(page.locator(".cm-conflict-marker-line")).toHaveCount(0);
  await expect(applyButton(page)).toBeEnabled();
  await expect(editor(page)).toHaveCount(1);

  await page.reload();
  await expect(page.getByRole("region", { name: "解决合并冲突" })).toBeVisible();
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator(".cm-conflict-lens")).toHaveCount(0);
  await expect(page.locator(".cm-conflict-marker-line")).toHaveCount(0);
  await expect(applyButton(page)).toBeEnabled();

  // Same draft, now without the injected save failure: applying it writes the resolved file.
  await page.goto(fixture + "?files=2");
  await expect(markersCleared(page)).toBeVisible();
  await expect(lens(page, 0)).toHaveCount(0);
  await applyButton(page).click();
  await expectSavedResult(page, PREFIX + INCOMING + SUFFIX);
  await expect(page.getByLabel("已保存暂存选项")).toHaveText("true");
  expect(errors).toEqual([]);
});

test("auto-stage false and save-and-close apply the chosen side and close the tab", async ({ page }) => {
  const errors = await openFixture(page);
  const stage = page.getByLabel("应用后暂存");
  await expect(stage).toBeChecked();
  await expect(lens(page, 0)).toBeVisible();
  await clickLens(page, 0, "接受传入更改");
  await expect(markersCleared(page)).toBeVisible();
  await stage.uncheck();
  await expect(stage).not.toBeChecked();

  await saveCloseButton(page).click();
  await expect(page.getByRole("button", { name: "重新打开冲突编辑器", exact: true })).toBeVisible();
  await expect(editor(page)).toHaveCount(0);
  await expect(page.getByLabel("已保存暂存选项")).toHaveText("false");
  await expectSavedResult(page, PREFIX + INCOMING + SUFFIX);
  expect(errors).toEqual([]);
});

test("binary conflicts offer whole-side buttons and accepting incoming saves its bytes", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=binary");
  await expect(editor(page)).toHaveCount(0);
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await expect(page.getByText("二进制文件无法逐行合并", { exact: true })).toBeVisible();
  await expect(page.getByText("二进制文件：请选择要保留的版本", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "接受本地版本", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "接受传入版本", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "接受传入版本", exact: true }).click();
  await expect(page.getByLabel("已保存字节")).toHaveText("cmVtb3RlLWJ5dGVz");
  await expect(page.getByLabel("已保存暂存选项")).toHaveText("true");
  await expectSavedResult(page, "<deleted>");
  expect(errors).toEqual([]);
});

test("wrapping toggles line wrapping without duplicating the single editor", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=wrapped-edges");
  await expect(editor(page)).toHaveCount(1);
  const wrap = page.getByRole("button", { name: "自动换行", exact: true });
  const whiteSpace = () => editorContent(page).evaluate((element) => getComputedStyle(element).whiteSpace);
  await expect(wrap).toHaveAttribute("aria-pressed", "true");
  const wrappedWhiteSpace = await whiteSpace();
  expect(wrappedWhiteSpace).not.toBe("pre");
  await wrap.click();
  await expect(wrap).toHaveAttribute("aria-pressed", "false");
  await expect.poll(whiteSpace).toBe("pre");
  await wrap.click();
  await expect(wrap).toHaveAttribute("aria-pressed", "true");
  await expect.poll(whiteSpace).toBe(wrappedWhiteSpace);
  await expect(editor(page)).toHaveCount(1);
  await expect(lens(page, 0)).toBeVisible();
  expect(errors).toEqual([]);
});

test("a long file opens with the first conflict revealed and F7 moves to the next block", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=long-vue");
  await expect(editor(page)).toHaveCount(1);
  await expect(lens(page, 0)).toBeVisible();
  await expect(lens(page, 0)).toBeInViewport();
  await expect(rawMarkerLine(page, "<<<<<<< HEAD")).toBeInViewport();
  await expectActiveBlock(page, 0);

  await editorContent(page).focus();
  await page.keyboard.press("F7");
  await expectActiveBlock(page, 1);
  await expect(lens(page, 1)).toBeInViewport();
  await page.keyboard.press("Shift+F7");
  await expectActiveBlock(page, 0);
  await expect(lens(page, 0)).toBeInViewport();

  // Resolving the first block selects and reveals the next conflict.
  await clickLens(page, 0, "接受传入更改");
  await expect(unresolved(page, 1)).toBeVisible();
  await expectActiveBlock(page, 0);
  await expect(lens(page, 0)).toBeInViewport();
  await expect(lens(page, 0)).toHaveClass(/cm-conflict-lens/);
  await expect(editor(page)).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("cross-screen conflicts open on the unresolved block and resolved files apply without any lens", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=cross-screen&state=partial");
  await expect(editor(page)).toHaveCount(1);
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(lens(page, 0)).toBeVisible();
  await expect(lens(page, 0)).toBeInViewport();
  await expect(rawMarkerLine(page, "<<<<<<< HEAD")).toBeInViewport();

  await clickLens(page, 0, "接受传入更改");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await applyButton(page).click();
  await expect.poll(async () => (await savedResult(page).textContent()) ?? "").toContain(
    'data-change="first" data-version="local"',
  );
  const saved = (await savedResult(page).textContent()) ?? "";
  expect(saved).toContain('data-change="second" data-version="remote"');
  expect(saved).toContain("Shared context between conflicts");
  expect(saved).not.toContain("<<<<<<<");

  await openFixture(page, "?scenario=cross-screen&state=resolved");
  await expect(editor(page)).toHaveCount(1);
  await expect(noTextBlocks(page)).toBeVisible();
  await expect(conflictKindBanner(page)).toContainText("双方都修改了此文件");
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await expect(applyButton(page)).toBeEnabled();
  expect(errors).toEqual([]);
});

test("marker-free incoming-only files open without a conflict lens and remain directly editable", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=incoming-only");
  await expect(editor(page)).toHaveCount(1);
  await expectNoLegacyChrome(page);
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await expect(page.locator(".cm-conflict-marker-line")).toHaveCount(0);
  await expect(noTextBlocks(page)).toBeVisible();
  await expect(markersCleared(page)).toHaveCount(0);
  await expect(conflictKindBanner(page)).toContainText("双方都修改了此文件");
  await expect(page.getByText("所有冲突已解决", { exact: true })).toHaveCount(0);
  await expect(applyButton(page)).toBeEnabled();
  await expect(editorContent(page)).toContainText("signature extended");
  await expect(editorContent(page)).not.toContainText("<<<<<<<");
  await expectSyntaxHighlighted(page);

  await appendToLine(page, "return remote", " // manual");
  await expect(page.locator(".cm-line").filter({ hasText: "return remote // manual" })).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await expect(editor(page)).toHaveCount(1);
  await expect(applyButton(page)).toBeEnabled();
  await applyButton(page).click();
  const incoming =
    "header\ndoc\n@param customErrorHandler\nsignature extended\nbody\nheaders: customErrorHandler\nsignal\nreturn remote\nend\n";
  await expectSavedResult(page, incoming.replace("return remote", "return remote // manual"));
  expect(errors).toEqual([]);
});

test("modify/delete conflict shows the missing side and accepts deletion explicitly", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=deleted-by-them");
  await expect(noTextBlocks(page)).toBeVisible();
  await expect(conflictKindBanner(page)).toContainText("传入版本删除了此文件");
  await expect(page.getByText("所有冲突已解决", { exact: true })).toHaveCount(0);
  await expect(applyButton(page)).toBeEnabled();

  await useMenu(page, "使用整个传入版本");
  await expect(page.getByText("应用后将删除该文件", { exact: true })).toBeVisible();
  await expect(noTextBlocks(page)).toBeVisible();
  await applyButton(page).click();
  await expectSavedResult(page, "<deleted>");
  expect(errors).toEqual([]);
});

test("deleted-by-us conflict explains that local deleted the file and keeps incoming text", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=deleted-by-us");
  await expect(noTextBlocks(page)).toBeVisible();
  await expect(conflictKindBanner(page)).toContainText("本地版本删除了此文件");
  await expect(editorContent(page)).toContainText("incoming");
  await expect(page.getByText("所有冲突已解决", { exact: true })).toHaveCount(0);

  await applyButton(page).click();
  await expectSavedResult(page, "header\nincoming\n");
  expect(errors).toEqual([]);
});

test("both-deleted path conflict is shown as unresolved and applies as deletion", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=both-deleted");
  await expect(noTextBlocks(page)).toBeVisible();
  await expect(conflictKindBanner(page)).toContainText("双方都删除了此路径");
  await expect(page.getByText("应用后将删除该文件", { exact: true })).toBeVisible();
  await expect(page.getByText("所有冲突已解决", { exact: true })).toHaveCount(0);

  await applyButton(page).click();
  await expectSavedResult(page, "<deleted>");
  expect(errors).toEqual([]);
});

for (const { scenario, label } of [
  { scenario: "added-by-us", label: "此路径只有本地版本（新增或重命名）" },
  { scenario: "added-by-them", label: "此路径只有传入版本（新增或重命名）" },
]) {
  test(`path-level conflict ${scenario} shows unresolved kind-specific copy`, async ({ page }) => {
    const errors = await openFixture(page, `?scenario=${scenario}`);
    await expect(noTextBlocks(page)).toBeVisible();
    await expect(conflictKindBanner(page)).toContainText(label);
    await expect(page.getByText("所有冲突已解决", { exact: true })).toHaveCount(0);
    await expect(applyButton(page)).toBeEnabled();
    expect(errors).toEqual([]);
  });
}

test("mixed-changes resolves by keeping the complete incoming version, not a partial merge", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=mixed-changes");
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(lens(page, 0)).toBeVisible();
  await expect(editorContent(page)).toContainText("return local");
  await expect(editorContent(page)).toContainText("return remote");

  await clickLens(page, 0, "接受传入更改");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await applyButton(page).click();
  const incoming =
    "header\ndoc\n@param customErrorHandler\nsignature extended\nbody\nheaders: customErrorHandler\nsignal\nreturn remote\nend\n";
  await expectSavedResult(page, incoming);
  const saved = (await savedResult(page).textContent()) ?? "";
  expect(saved).toContain("@param customErrorHandler");
  expect(saved).toContain("signature extended");
  expect(saved).toContain("headers: customErrorHandler");
  expect(saved).toContain("return remote");
  expect(saved).not.toContain("return local");
  expect(saved).not.toContain("<<<<<<<");
  expect(errors).toEqual([]);
});

for (const scenario of [
  { name: "eof", query: "?scenario=eof", expected: () => PREFIX + INCOMING },
  { name: "empty-result", query: "?scenario=empty-result", expected: () => PREFIX + INSERTED_INCOMING + SUFFIX },
  {
    name: "empty-result-eof",
    query: "?scenario=empty-result-eof",
    expected: () => "head\n" + INSERTED_INCOMING,
  },
  {
    name: "no-padding",
    query: "?scenario=no-padding",
    expected: () => "const before0 = 0;\n\nconst remote = 1;\n\nconst after0 = 0;\n",
  },
]) {
  test(`edge-of-file scenario ${scenario.name} resolves through its CodeLens and applies exactly`, async ({ page }) => {
    const errors = await openFixture(page, scenario.query);
    await expect(editor(page)).toHaveCount(1);
    await expect(unresolved(page, 1)).toBeVisible();
    await expect(lens(page, 0)).toBeVisible();
    await expect(rawMarkerLine(page, "<<<<<<< HEAD")).toBeVisible();

    await clickLens(page, 0, "接受传入更改");
    await expect(markersCleared(page)).toBeVisible();
    await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
    await expect(page.locator(".cm-conflict-marker-line")).toHaveCount(0);
    await applyButton(page).click();
    await expectSavedResult(page, scenario.expected());
    expect(errors).toEqual([]);
  });
}

test("empty-result-long-incoming applies the complete large incoming block", async ({ page }) => {
  const errors = await openFixture(page, "?scenario=empty-result-long-incoming");
  await expect(editor(page)).toHaveCount(1);
  await expect(unresolved(page, 1)).toBeVisible();
  await expect(lens(page, 0)).toBeVisible();
  await expect(page.locator("[data-conflict-editor] .cm-conflict-ours-line").first()).toBeVisible();
  await expect(page.locator("[data-conflict-editor] .cm-conflict-theirs-line").first()).toBeVisible();

  await clickLens(page, 0, "接受传入更改");
  await expect(markersCleared(page)).toBeVisible();
  await expect(page.locator("[data-conflict-lens]")).toHaveCount(0);
  await applyButton(page).click();

  const before =
    "<template>\n" +
    Array.from({ length: 55 }, (_, index) => `  <!-- header ${index} -->\n`).join("");
  const after =
    '  <el-result v-if="error" icon="warning" :title="error" />\n' +
    Array.from({ length: 80 }, (_, index) => `  <!-- shared footer ${index} -->\n`).join("") +
    "</template>\n";
  const incoming =
    "  <nav>\n" +
    Array.from(
      { length: 37 },
      (_, index) =>
        `    <button data-page="${index}" class="flex min-w-0 items-center gap-3 rounded px-3 py-2">Page ${index}</button>\n`,
    ).join("") +
    "  </nav>\n";
  await expectSavedResult(page, before + incoming + after);
  expect(errors).toEqual([]);
});
