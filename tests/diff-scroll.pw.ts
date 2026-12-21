import { expect, test, type Locator, type Page } from "@playwright/test";

async function openChangedFile(page: Page, query: string) {
  await page.goto(`/tests/fixtures/app.html?documents&longdiff&${query}`);
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
}

async function scrollMetrics(scroller: Locator) {
  return scroller.evaluate((element) => {
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    return {
      overflowY: style.overflowY,
      scrollbarWidth: style.scrollbarWidth,
      scrollbarGutter: element.offsetWidth - element.clientWidth,
      top: bounds.top,
      left: bounds.left,
      width: bounds.width,
      height: bounds.height,
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop,
    };
  });
}

async function expectOverflowing(scroller: Locator) {
  await expect(scroller).toBeVisible();
  await expect.poll(async () => {
    const metrics = await scrollMetrics(scroller);
    expect(metrics.overflowY).toBe("auto");
    expect(metrics.scrollbarWidth).not.toBe("none");
    return metrics.scrollHeight - metrics.clientHeight;
  }).toBeGreaterThan(500);
}

async function dragNativeScrollbar(page: Page, scroller: Locator, ratio: number) {
  await scroller.evaluate((element) => { element.scrollTop = 0; });
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0);
  const metrics = await scrollMetrics(scroller);
  expect(metrics.scrollbarGutter).toBeGreaterThan(0);
  const maxScroll = metrics.scrollHeight - metrics.clientHeight;
  const thumbHeight = Math.max(24, metrics.clientHeight * metrics.clientHeight / metrics.scrollHeight);
  const x = metrics.left + metrics.width - metrics.scrollbarGutter / 2;
  const startY = metrics.top + Math.min(metrics.clientHeight / 2, thumbHeight / 2 + 24);
  const endY = metrics.top + metrics.clientHeight * ratio;
  await page.mouse.move(x, startY);
  await page.mouse.down();
  await page.mouse.move(x, endY, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(maxScroll * 0.25);
  return scroller.evaluate((element) => element.scrollTop);
}

test("an editable workdir diff scrolls by wheel and minimap and restores its position after remount", async ({ page }) => {
  await openChangedFile(page, "changed");
  const scroller = page.locator('[data-diff-scroller="merge"][data-diff-mode="editable"]');
  await expectOverflowing(scroller);
  const minimap = page.getByRole("scrollbar", { name: "差异概览尺" });

  const beforeWheel = await scroller.evaluate((element) => element.scrollTop);
  const bounds = await scroller.boundingBox();
  await page.mouse.move(bounds!.x + bounds!.width * 0.25, bounds!.y + 160);
  await page.mouse.wheel(0, 320);
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(beforeWheel + 100);
  // The minimap viewport must follow the real MergeView scroll container.
  await expect.poll(async () => Number(await minimap.getAttribute("aria-valuenow"))).toBeGreaterThan(0);
  const afterLeftWheel = await scroller.evaluate((element) => element.scrollTop);
  await page.mouse.move(bounds!.x + bounds!.width * 0.75, bounds!.y + 160);
  await page.mouse.wheel(0, 260);
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(afterLeftWheel + 100);

  // The minimap remains a second way to drive the same scroll container.
  await scroller.evaluate((element) => { element.scrollTop = 0; });
  await expect.poll(async () => await minimap.getAttribute("aria-valuenow")).toBe("0");
  const box = await minimap.boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + 12);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height * 0.65, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(1000);

  // Leaving the diff unmounts MergeView; returning must restore the real shared scroller position.
  await scroller.evaluate((element) => { element.scrollTop = 1200; });
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(1200);
  await page.getByRole("button", { name: "文件目录", exact: true }).click();
  await page.locator("aside").getByText("README.md", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "文件内容编辑器", exact: true })).toBeVisible();
  await page.locator('[data-tab-id="workdir:unstaged:file.ts"]').click();
  const remounted = page.locator('[data-diff-scroller="merge"]');
  await expectOverflowing(remounted);
  await expect.poll(() => remounted.evaluate((element) => element.scrollTop)).toBe(1200);
});

test("a staged read-only diff scrolls inside its bounded viewport", async ({ page }) => {
  await openChangedFile(page, "staged");
  const scroller = page.locator('[data-diff-scroller="merge"][data-diff-mode="readonly"]');
  await expectOverflowing(scroller);

  const before = await scroller.evaluate((element) => element.scrollTop);
  const box = await scroller.boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + 160);
  await page.mouse.wheel(0, 360);
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(before + 100);
  await expect(page.locator('.cm-merge-a .cm-line').first()).toBeVisible();
  await expect(page.locator('.cm-content[contenteditable="true"]')).toHaveCount(0);
});

test("staged and unstaged diff tabs keep independent bounded scrollers", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?documents&longdiff&changed&staged");
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  const group = (title: string) =>
    page.locator("aside section").filter({ has: page.locator("header span", { hasText: new RegExp(`^${title}$`) }) });

  await group("已暂存的更改").getByText("file.ts", { exact: true }).click();
  const readOnly = page.locator('[data-diff-scroller="merge"][data-diff-mode="readonly"]');
  await expectOverflowing(readOnly);
  const readOnlyBox = await readOnly.boundingBox();
  await page.mouse.move(readOnlyBox!.x + readOnlyBox!.width / 2, readOnlyBox!.y + 160);
  await page.mouse.wheel(0, 360);
  await expect.poll(() => readOnly.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);

  await group("更改").getByText("file.ts", { exact: true }).click();
  const editable = page.locator('[data-diff-scroller="merge"][data-diff-mode="editable"]');
  await expectOverflowing(editable);
  await editable.evaluate((element) => { element.scrollTop = 1400; });
  await expect.poll(() => editable.evaluate((element) => element.scrollTop)).toBe(1400);

  // Switching between the two mounted panes keeps each pane's own scroll offset.
  await page.locator('[data-tab-id="workdir:staged:file.ts"]').click();
  await expectOverflowing(readOnly);
  await expect.poll(() => readOnly.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
  await page.locator('[data-tab-id="workdir:unstaged:file.ts"]').click();
  await expectOverflowing(editable);
  await expect.poll(() => editable.evaluate((element) => element.scrollTop)).toBe(1400);
});

// Headless Chromium uses overlay scrollbars on some platforms, which have no
// hit-testable track. Run this file with --headed to exercise the real thumb.
test("native scrollbar thumbs scroll editable and read-only diffs", async ({ page }) => {
  await openChangedFile(page, "changed");
  const editable = page.locator('[data-diff-scroller="merge"]');
  await expectOverflowing(editable);
  test.skip((await scrollMetrics(editable)).scrollbarGutter <= 0, "This platform uses overlay scrollbars");
  await dragNativeScrollbar(page, editable, 0.7);

  await openChangedFile(page, "staged");
  const readOnly = page.locator('[data-diff-scroller="merge"][data-diff-mode="readonly"]');
  await expectOverflowing(readOnly);
  await dragNativeScrollbar(page, readOnly, 0.7);
});
