import { expect, test, type Page } from "@playwright/test";
async function calls(page: Page, command: string) {
  return page.evaluate(command => (window as unknown as { __search: { calls: { command: string; args: Record<string, unknown> }[] } }).__search.calls.filter(call => call.command === command), command);
}
test("full content search streams, virtualizes and pages results while keeping tasks isolated", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/tests/fixtures/content-search.html");
  const input = page.getByPlaceholder("搜索文件内容（Enter 立即搜索）…");
  await input.fill("needle");
  await expect(page.getByTitle("立即停止当前后台搜索")).toBeVisible();
  await expect(page.getByText("needle line 1", { exact: true })).toBeVisible();
  expect(await calls(page, "repo_search_content_start")).toHaveLength(1);
  await page.evaluate(() => (window as unknown as { __search: { finish: (id: string) => void } }).__search.finish("1"));
  await expect(page.getByTestId("content-search-progress")).toContainText("300 个文件中找到 10598 个结果");
  await expect(page.getByTitle("立即停止当前后台搜索")).toHaveCount(0);
  const results = page.getByTestId("content-search-results");
  await results.evaluate(element => { element.scrollTop = 128 * 24; });
  const row = page.getByTitle("src/file-0.ts:129:1", { exact: true });
  await expect(row).toBeVisible();
  await row.click();
  await results.press("ArrowDown");
  await expect.poll(() => page.evaluate(() => (window as unknown as { __search: { selections: { line: number }[] } }).__search.selections.at(-1)?.line)).toBe(130);
  for (const top of [1000, 3000, 6000, 9500]) {
    await results.evaluate((element, row) => { element.scrollTop = row * 24; }, top);
    await expect(page.getByTitle(`src/file-0.ts:${top}:1`, { exact: true })).toBeVisible();
  }
  expect(await page.locator("[data-search-row]").count()).toBeLessThan(100);
  expect((await calls(page, "repo_search_content_matches")).every(call => Number(call.args.limit) <= 128)).toBe(true);
  expect((await calls(page, "repo_search_content_matches")).length).toBeLessThan(25);
  await input.fill("second");
  await expect.poll(async () => (await calls(page, "repo_search_content_start")).length).toBe(2);
  await page.evaluate(() => (window as unknown as { __search: { stale: (id: string) => void } }).__search.stale("1"));
  await expect(page.getByTestId("content-search-progress")).toContainText("200 个结果");
  await expect(page.getByText("second line 1", { exact: true })).toBeVisible();
  await page.getByTitle("立即停止当前后台搜索").click();
  await expect.poll(async () => (await calls(page, "repo_cancel_content_search")).length).toBe(1);
  await expect(page.getByTitle("立即停止当前后台搜索")).toHaveCount(0);
  await expect(page.getByTestId("content-search-progress")).toContainText("200 个结果");
  await expect(page.getByText("second line 1", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "切换工作区" }).click();
  await expect.poll(async () => (await calls(page, "repo_search_content_start")).length).toBe(3);
  expect((await calls(page, "repo_release_content_search")).some(call => call.args.searchId === "2" && call.args.workspace === "/search")).toBe(true);
  await page.getByRole("button", { name: "清空搜索与结果" }).click();
  await expect(input).toHaveValue("");
  expect((await calls(page, "repo_release_content_search")).some(call => call.args.searchId === "3")).toBe(true);
  expect(errors).toEqual([]);
});


test("many single-hit files stay loaded and clearing permits the same query again", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1600 });
  await page.goto("/tests/fixtures/content-search.html?single=1");
  const input = page.getByPlaceholder("搜索文件内容（Enter 立即搜索）…");
  await input.fill("needle");
  await expect(page.getByTitle("立即停止当前后台搜索")).toBeVisible();
  await page.evaluate(() => (window as unknown as { __search: { finish: (id: string) => void } }).__search.finish("1"));
  await expect(page.locator('[data-search-row="file"]')).not.toHaveCount(1);
  await expect.poll(() => page.locator('[title="加载结果…"]').count()).toBe(0);
  expect(await page.locator('[data-search-row="match"]').count()).toBeGreaterThan(24);
  const reads = (await calls(page, "repo_search_content_matches")).length;
  await page.evaluate(async () => { for (let frame = 0; frame < 10; frame++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
  expect((await calls(page, "repo_search_content_matches")).length).toBe(reads);
  await input.fill("");
  await expect(page.getByTestId("content-search-progress")).toHaveCount(0);
  await input.fill("needle");
  await expect.poll(async () => (await calls(page, "repo_search_content_start")).length).toBe(2);
  await expect(page.getByText("needle line 1", { exact: true })).toBeVisible();
});
