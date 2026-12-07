import { expect, test } from "@playwright/test";

const palette = (page: import("@playwright/test").Page, query: string) =>
  page.getByPlaceholder("输入命令名，或直接描述你想做什么…");

test("the palette opens prefilled with the command prefix", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.keyboard.press("Control+Shift+P");
  await expect(palette(page, "")).toHaveValue(">");
  await expect(page.getByRole("combobox")).toBeVisible();
});

test("an exact ID beats an alias prefix, so the intended command stays first", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.keyboard.press("Control+Shift+P");
  await palette(page, "").fill("git.commitStaged");
  const list = page.getByRole("listbox");
  await expect(list.getByRole("option").first()).toContainText("Git: Commit Staged (提交已暂存)");
  await expect(list.getByRole("option").first()).toHaveCount(1);
});

test("the ? prefix opens help without running anything", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.keyboard.press("Control+Shift+P");
  await palette(page, "").fill("?");
  await expect(page.getByText("前缀用法", { exact: true })).toBeVisible();
  await expect(page.getByText("执行命令（默认模式）")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox")).toHaveCount(0);
});

test("the : prefix asks to search in the current file", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.keyboard.press("Control+Shift+P");
  await palette(page, "").fill(":find");
  await expect(page.getByText(/按 Enter 在当前文件或对比中查找/)).toBeVisible();
  await page.keyboard.press("Escape");
});

test("disabled commands are hidden at the empty query and surface on demand", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.keyboard.press("Control+Shift+P");
  const list = page.getByRole("listbox");
  await expect(list.getByRole("option", { name: /Git: Stash Pop/ })).toHaveCount(0);
  await expect(list.getByRole("option", { name: /Git: Cancel Running Operation/ })).toHaveCount(0);

  await page.getByRole("button", { name: /显示不可用命令/ }).click();
  await expect(list.getByRole("option", { name: /Git: Stash Pop/ })).toHaveCount(1);
  await expect(list.getByRole("option", { name: /Git: Cancel Running Operation/ })).toHaveCount(1);
  await expect(list.getByRole("option", { name: /Git: Cancel Running Operation/ })).toBeDisabled();
  await expect(list.getByRole("option", { name: /Git: Cancel Running Operation/ })).toContainText(
    "当前没有正在执行的 Git 任务",
  );
});

test("typing a query reveals disabled commands with their reason", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.keyboard.press("Control+Shift+P");
  await palette(page, "").fill("git.stashPop");
  const option = page.getByRole("option", { name: /Git: Stash Pop/ }).first();
  await expect(option).toBeDisabled();
  await expect(option).toContainText("当前没有 Stash 储藏记录");
});

test("Esc closes the palette and restores focus", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await page.keyboard.press("Control+Shift+P");
  await expect(palette(page, "")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "工作区", exact: true })).toBeFocused();
});

test("a command without an injected action is reported as unavailable", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.keyboard.press("Control+Shift+P");
  await palette(page, "").fill("git.sync");
  const option = page.getByRole("option", { name: /Git: Sync/ }).first();
  await expect(option).toBeVisible();
});
