import { expect, test } from "@playwright/test";

test("提交加载数量只在提交历史面板显示，状态栏不显示文件计数", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");
  const footer = page.locator("footer");

  await expect(footer).not.toContainText("个提交已加载");
  await expect(footer).not.toContainText("已暂存");
  await expect(footer).not.toContainText("未跟踪");

  await page.getByRole("button", { name: "提交历史", exact: true }).click();
  await expect(footer).toContainText("个提交已加载");

  await page.getByRole("button", { name: "文件目录", exact: true }).click();
  await expect(footer).not.toContainText("个提交已加载");

  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await expect(footer).not.toContainText("个提交已加载");
  await expect(footer).not.toContainText("已暂存");
  await expect(footer).not.toContainText("未跟踪");
});

test("同步状态始终展示绿色上箭头与红色下箭头，且不显示推送文案", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?published");
  const sync = page.locator("[data-sync-button]");
  await expect(sync).toBeVisible();
  await expect(sync).toContainText("↑0");
  await expect(sync).toContainText("↓0");
  expect(await sync.innerText()).not.toContain("推送");
  expect(await sync.innerText()).not.toContain("拉取");
  expect(await sync.getAttribute("title")).not.toMatch(/推送|拉取/);
  expect(await sync.getAttribute("aria-label")).not.toMatch(/推送|拉取/);

  const arrowColors = await sync
    .locator("[data-sync-arrow] > [aria-hidden='true']")
    .evaluateAll((elements) => elements.map((element) => getComputedStyle(element).color));
  expect(arrowColors).toHaveLength(2);
  const channels = arrowColors.map((color) => color.match(/\d+/g)!.slice(0, 3).map(Number));
  // 上箭头（待推送）：绿色分量占优；下箭头（待拉取）：红色分量占优。
  expect(channels[0][1]).toBeGreaterThan(channels[0][0]);
  expect(channels[1][0]).toBeGreaterThan(channels[1][1]);

  await page.goto("/tests/fixtures/app.html?published&ahead");
  const aheadSync = page.locator("[data-sync-button]");
  await expect(aheadSync).toBeVisible();
  await expect(aheadSync).toHaveAttribute("aria-label", "同步当前分支，↑2 ↓0");
  await expect(aheadSync).toContainText("↑2");
  await expect(aheadSync).toContainText("↓0");
  expect(await aheadSync.innerText()).not.toContain("推送");
});
