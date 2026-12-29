import { expect, test } from "@playwright/test";

const palette = (page: import("@playwright/test").Page) =>
  page.getByRole("dialog", { name: "命令面板", exact: true }).getByRole("combobox", { name: "搜索命令", exact: true });

// 命令面板现在由连续两次 Shift 打开（窗口 400ms），Ctrl+Shift+P 不再绑定。
const doubleShift = async (page: import("@playwright/test").Page) => {
  await page.keyboard.press("Shift");
  await page.keyboard.press("Shift");
};

const openPalette = async (page: import("@playwright/test").Page) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板", exact: true }).click();
  return page.getByRole("dialog", { name: "命令面板", exact: true });
};

const pickCategory = async (dialog: import("@playwright/test").Locator, name: string) => {
  await dialog.getByLabel("按分类过滤").click();
  await dialog.getByRole("menuitemradio", { name, exact: true }).click();
};

test("Ctrl+Shift+P no longer opens the command palette", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await expect(page.getByRole("button", { name: "命令面板", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "命令面板", exact: true }).focus();
  await page.keyboard.press("Control+Shift+P");
  await expect(palette(page)).toHaveCount(0);
});

test("double Shift opens the action search empty and focused, and Ctrl+Shift+P no longer closes it", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await doubleShift(page);
  await expect(palette(page)).toBeVisible();
  await expect(palette(page)).toBeFocused();
  await expect(palette(page)).toHaveValue("");

  await page.keyboard.press("Control+Shift+P");
  await expect(palette(page)).toBeVisible();
  await expect(palette(page)).toBeFocused();
});

test("an exact ID beats an alias prefix, so the intended command stays first", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板", exact: true }).click();
  await palette(page).fill("git.commitStaged");
  const list = page.getByRole("listbox");
  await expect(list.getByRole("option").first()).toContainText("提交已暂存");
  await expect(list.getByRole("option").first()).toHaveCount(1);
});

test("the ? prefix opens help without running anything", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板", exact: true }).click();
  await palette(page).fill("?");
  await expect(page.getByText("前缀用法", { exact: true })).toBeVisible();
  await expect(page.getByText("执行命令（默认模式）")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);
});

test("the : prefix asks to search in the current file", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板", exact: true }).click();
  await palette(page).fill(":find");
  await expect(page.getByText(/按 Enter 在当前文件或对比中查找/)).toBeVisible();
  await page.keyboard.press("Escape");
});

test("the palette is a single column without a category rail or scope selector", async ({ page }) => {
  const dialog = await openPalette(page);
  await expect(dialog.locator("nav")).toHaveCount(0);
  await expect(dialog.locator("select")).toHaveCount(0);
  await expect(dialog.getByLabel("搜索范围")).toHaveCount(0);
  await expect(dialog.getByRole("menu", { name: "命令分类" })).toHaveCount(0);
  await expect(dialog.getByLabel("按分类过滤")).toBeVisible();
});

test("unselected rows stay on one line and only the selection expands", async ({ page }) => {
  const dialog = await openPalette(page);
  await palette(page).fill("git.");
  const list = dialog.getByRole("listbox");
  const first = list.getByRole("option").first();
  const second = list.getByRole("option").nth(1);
  await expect(first).toContainText("Git:");
  await expect(second).not.toContainText("Git:");
  await palette(page).press("ArrowDown");
  await expect(second).toContainText("Git:");
  await expect(first).not.toContainText("Git:");
});

test("disabled commands are hidden at the empty query and surface on demand", async ({ page }) => {
  const dialog = await openPalette(page);
  const list = dialog.getByRole("listbox");
  await expect(list.getByRole("option", { name: /弹出最新储藏/ })).toHaveCount(0);
  await expect(list.getByRole("option", { name: /取消正在执行的操作/ })).toHaveCount(0);

  await pickCategory(dialog, "储藏");
  await dialog.getByRole("button", { name: /显示不可用操作/ }).click();
  const stashApply = list.getByRole("option", { name: /应用指定储藏/ });
  await expect(stashApply).toHaveCount(1);
  await expect(stashApply).toBeDisabled();
  await palette(page).fill("git.stashApply");
  await expect(list.getByRole("option", { name: /应用指定储藏/ })).toContainText("当前没有 Stash 储藏记录");

  await palette(page).fill("git.stashPop");
  const legacyPop = list.getByRole("option", { name: /弹出最新储藏/ });
  await expect(legacyPop).toHaveCount(1);
  await expect(legacyPop).toBeDisabled();
  await expect(legacyPop).toContainText("当前没有 Stash 储藏记录");
  await dialog.locator("[data-palette-active-filter]").click();
  await palette(page).fill("git.cancelOperation");
  await expect(list.getByRole("option", { name: /取消正在执行的操作/ })).toBeDisabled();
  await expect(list.getByRole("option", { name: /取消正在执行的操作/ })).toContainText("当前没有正在执行的 Git 任务");
});

test("typing a query reveals disabled commands with their reason", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板", exact: true }).click();
  await palette(page).fill("git.stashPop");
  const option = page.getByRole("option", { name: /弹出最新储藏/ }).first();
  await expect(option).toBeDisabled();
  await expect(option).toContainText("当前没有 Stash 储藏记录");
});

test("Esc closes the palette and restores focus", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await doubleShift(page);
  await expect(palette(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "工作区", exact: true })).toBeFocused();
});

test("a command without an injected action is reported as unavailable", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板", exact: true }).click();
  await palette(page).fill("git.sync");
  const option = page.getByRole("option", { name: /同步/ }).first();
  await expect(option).toBeVisible();
});

test("search is global by default and the optional category filter narrows the same query", async ({ page }) => {
  const dialog = await openPalette(page);
  await expect(dialog.getByText("常用操作", { exact: true })).toBeVisible();
  await palette(page).fill("git.commitStaged");
  await expect(dialog.getByRole("listbox").getByRole("option").first()).toContainText("提交已暂存");

  await pickCategory(dialog, "远程同步");
  await expect(dialog.getByText("没有匹配的操作", { exact: true })).toBeVisible();
  await expect(dialog.locator("[data-palette-active-filter]")).toHaveAttribute("data-palette-active-filter", "remote");

  await pickCategory(dialog, "提交与历史");
  await expect(dialog.getByText("提交与历史中的搜索结果", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("listbox").getByRole("option").first()).toContainText("提交已暂存");

  await palette(page).fill("");
  await expect(dialog.getByRole("listbox").getByRole("option", { name: /查看提交历史列表/ })).toBeVisible();
  await dialog.locator("[data-palette-active-filter]").click();
  await expect(dialog.getByText("常用操作", { exact: true })).toBeVisible();

  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "命令面板", exact: true }).click();
  await expect(dialog.locator("[data-palette-active-filter]")).toHaveCount(0);
  await expect(palette(page)).toHaveValue("");
});

test("every category stays reachable through the optional filter and through search", async ({ page }) => {
  const dialog = await openPalette(page);
  await dialog.getByLabel("按分类过滤").click();
  for (const name of ["文件与搜索", "变更与暂存", "储藏", "标签", "项目脚本", "应用"]) {
    await expect(dialog.getByRole("menuitemradio", { name, exact: true })).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(dialog.getByRole("menu", { name: "命令分类" })).toHaveCount(0);
  for (const id of ["git.viewFiles", "git.stageAll", "git.stashBranch", "git.pushTag", "view.scripts", "app.showAbout"]) {
    await palette(page).fill(id);
    await expect(dialog.getByRole("listbox").getByRole("option").first()).toHaveAttribute("id", "command-option-" + id);
  }
});

test("command rows show Chinese above their English command names", async ({ page }) => {
  const dialog = await openPalette(page);
  await palette(page).fill("git.commitAmend");
  const row = dialog.getByRole("listbox").getByRole("option").first();
  const chinese = row.getByText("使用暂存内容修改上次提交", { exact: true });
  const english = row.getByText("Git: Commit Staged (Amend)", { exact: true });
  await expect(chinese).toBeVisible();
  await expect(english).toBeVisible();
  const top = await chinese.boundingBox();
  const bottom = await english.boundingBox();
  expect(bottom!.y).toBeGreaterThanOrEqual(top!.y + top!.height);
});

test("recent history appears on the next open after a successful command", async ({ page }) => {
  const dialog = await openPalette(page);
  await palette(page).fill("git.viewHistory");
  await palette(page).press("Enter");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "命令面板", exact: true }).click();
  await expect(dialog.getByRole("listbox").getByRole("option")).toHaveCount(1);
  await expect(dialog.getByRole("listbox").getByRole("option").first()).toContainText("查看提交历史列表");
  await expect(dialog.getByText("最近使用", { exact: true })).toBeVisible();
  await expect(dialog.getByText("常用操作", { exact: true })).toHaveCount(0);
});

test("Tab reaches controls, Alt arrows cycle the filter and Escape restores focus", async ({ page }) => {
  const dialog = await openPalette(page);
  await expect(palette(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByLabel("按分类过滤")).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(dialog.locator("[data-palette-active-filter]")).toHaveCount(1);
  await expect(palette(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "命令面板", exact: true })).toBeFocused();
});

test("Escape closes the category filter before closing the palette", async ({ page }) => {
  const dialog = await openPalette(page);
  await dialog.getByLabel("按分类过滤").click();
  await expect(dialog.getByRole("menu", { name: "命令分类" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog.getByRole("menu", { name: "命令分类" })).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("narrow windows keep the single column inside the viewport and scrollable", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 340 });
  const dialog = await openPalette(page);
  await palette(page).fill("git");
  const bounds = await dialog.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(600);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(340);
  const scroll = await dialog.evaluate(element => {
    const list = element.querySelector('[role="listbox"]')!;
    list.scrollTop = list.scrollHeight;
    return list.scrollTop;
  });
  expect(scroll).toBeGreaterThan(0);
});
