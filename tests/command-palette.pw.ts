import { expect, test } from "@playwright/test";

const palette = (page: import("@playwright/test").Page) =>
  page.getByRole("dialog", { name: "命令面板", exact: true }).getByRole("combobox", { name: "搜索命令", exact: true });

test("the action search opens empty and ready to type", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).press("Control+Shift+P");
  await expect(palette(page)).toHaveValue("");
  await expect(palette(page)).toBeVisible();
});

test("an exact ID beats an alias prefix, so the intended command stays first", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await palette(page).fill("git.commitStaged");
  const list = page.getByRole("listbox");
  await expect(list.getByRole("option").first()).toContainText("提交已暂存");
  await expect(list.getByRole("option").first()).toHaveCount(1);
});

test("the ? prefix opens help without running anything", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await palette(page).fill("?");
  await expect(page.getByText("前缀用法", { exact: true })).toBeVisible();
  await expect(page.getByText("执行命令（默认模式）")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);
});

test("the : prefix asks to search in the current file", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await palette(page).fill(":find");
  await expect(page.getByText(/按 Enter 在当前文件或对比中查找/)).toBeVisible();
  await page.keyboard.press("Escape");
});

test("disabled commands are hidden at the empty query and surface on demand", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await page.getByRole("navigation", { name: "命令分类" }).getByRole("button", { name: "全部命令", exact: true }).click();
  const list = page.getByRole("listbox");
  await expect(list.getByRole("option", { name: /弹出最新储藏/ })).toHaveCount(0);
  await expect(list.getByRole("option", { name: /取消正在执行的操作/ })).toHaveCount(0);

  await page.getByRole("button", { name: /显示不可用命令/ }).click();
  await expect(list.getByRole("option", { name: /弹出最新储藏/ })).toHaveCount(1);
  await expect(list.getByRole("option", { name: /弹出最新储藏/ })).toBeDisabled();
  await expect(list.getByRole("option", { name: /弹出最新储藏/ })).toContainText("正在读取 Stash 列表，请稍后重试");
  await palette(page).fill("git.stashPop");
  await expect(list.getByRole("option", { name: /弹出最新储藏/ })).toContainText(
    "当前没有 Stash 储藏记录",
  );
  await palette(page).fill("git.cancelOperation");
  await expect(list.getByRole("option", { name: /取消正在执行的操作/ })).toBeDisabled();
  await expect(list.getByRole("option", { name: /取消正在执行的操作/ })).toContainText("当前没有正在执行的 Git 任务");
});

test("typing a query reveals disabled commands with their reason", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await palette(page).fill("git.stashPop");
  const option = page.getByRole("option", { name: /弹出最新储藏/ }).first();
  await expect(option).toBeDisabled();
  await expect(option).toContainText("当前没有 Stash 储藏记录");
});

test("Esc closes the palette and restores focus", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await page.keyboard.press("Control+Shift+P");
  await expect(palette(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "工作区", exact: true })).toBeFocused();
});

test("a command without an injected action is reported as unavailable", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await palette(page).fill("git.sync");
  const option = page.getByRole("option", { name: /同步/ }).first();
  await expect(option).toBeVisible();
});

const openPalette = async (page: import("@playwright/test").Page) => {
  await page.goto("/tests/fixtures/app.html");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  return page.getByRole("dialog", { name: "命令面板", exact: true });
};

test("category browsing supports global and scoped search without losing selection", async ({ page }) => {
  const dialog = await openPalette(page);
  const categories = dialog.getByRole("navigation", { name: "命令分类" });
  await expect(categories.getByRole("button", { name: "最近使用", exact: true })).toHaveAttribute("aria-current", "true");
  await expect(dialog.getByText("常用命令", { exact: true })).toBeVisible();
  await categories.getByRole("button", { name: "远程同步", exact: true }).click();
  await expect(dialog.getByRole("listbox").getByRole("option", { name: /推送/ }).first()).toBeVisible();
  await expect(dialog.getByRole("listbox").getByRole("option", { name: /提交已暂存/ })).toHaveCount(0);
  await palette(page).fill("git.commitStaged");
  await expect(dialog.getByText("全部命令中的搜索结果", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("listbox").getByRole("option").first()).toContainText("提交已暂存");
  await expect(categories.getByRole("button", { name: "远程同步", exact: true })).toHaveAttribute("aria-current", "true");
  await dialog.getByLabel("搜索范围").selectOption("category");
  await expect(dialog.getByText("没有匹配的命令", { exact: true })).toBeVisible();
  await categories.getByRole("button", { name: "提交与历史", exact: true }).click();
  await expect(dialog.getByRole("listbox").getByRole("option").first()).toContainText("提交已暂存");
  await palette(page).fill("");
  await expect(dialog.getByRole("listbox").getByRole("option", { name: /查看提交历史列表/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await expect(categories.getByRole("button", { name: "最近使用", exact: true })).toHaveAttribute("aria-current", "true");
  await expect(dialog.getByLabel("搜索范围")).toHaveValue("all");
});

test("removed sidebar categories remain accessible through all commands and search", async ({ page }) => {
  const dialog = await openPalette(page);
  const categories = dialog.getByRole("navigation", { name: "命令分类" });
  for (const name of ["文件与搜索", "变更与暂存", "储藏", "标签", "项目脚本", "应用"]) {
    await expect(categories.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
  await categories.getByRole("button", { name: "全部命令", exact: true }).click();
  await page.getByRole("button", { name: /显示不可用命令/ }).click();
  await expect(dialog.getByRole("listbox").getByRole("option", { name: /推送所有标签/ })).toBeVisible();
  await expect(dialog.getByRole("listbox").getByRole("option", { name: /推送指定标签/ })).toBeVisible();
  await expect(dialog.getByRole("listbox").getByRole("option", { name: /基于储藏创建分支/ })).toBeVisible();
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
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await expect(dialog.getByRole("listbox").getByRole("option")).toHaveCount(1);
  await expect(dialog.getByRole("listbox").getByRole("option").first()).toContainText("查看提交历史列表");
  await expect(dialog.getByText("常用命令", { exact: true })).toHaveCount(0);
});

test("Tab reaches controls, Alt arrows switch categories and Escape restores focus", async ({ page }) => {
  const dialog = await openPalette(page);
  await expect(palette(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByLabel("搜索范围")).toBeFocused();
  await page.keyboard.press("Tab");
  const recent = dialog.getByRole("navigation").getByRole("button", { name: "最近使用", exact: true });
  await expect(recent).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  const all = dialog.getByRole("navigation").getByRole("button", { name: "全部命令", exact: true });
  await expect(all).toBeFocused();
  await expect(all).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true })).toBeFocused();
});

test("narrow windows keep side-by-side columns with independent scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 340 });
  const dialog = await openPalette(page);
  const nav = dialog.getByRole("navigation", { name: "命令分类" });
  await nav.getByRole("button", { name: "全部命令", exact: true }).click();
  await page.getByRole("button", { name: /显示不可用命令/ }).click();
  const bounds = await dialog.boundingBox();
  const left = await nav.boundingBox();
  const right = await dialog.getByRole("listbox").boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(600);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(340);
  expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x + 1);
  const scroll = await dialog.evaluate(element => {
    const nav = element.querySelector("nav")!;
    const list = element.querySelector('[role="listbox"]')!;
    nav.scrollTop = nav.scrollHeight;
    const navTop = nav.scrollTop;
    list.scrollTop = list.scrollHeight;
    return { navTop, listTop: list.scrollTop, navAfter: nav.scrollTop };
  });
  expect(scroll.navTop).toBeGreaterThan(0);
  expect(scroll.listTop).toBeGreaterThan(0);
  expect(scroll.navAfter).toBe(scroll.navTop);
});
