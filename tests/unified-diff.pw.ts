import { expect, test, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function openWorkdirFile(page: Page, query: string, section: "更改" | "已暂存的更改") {
  await page.goto(`/tests/fixtures/app.html?documents&${query}`);
  await button(page, "工作区").click();
  const group = page.locator("aside section").filter({
    has: page.locator("header span", { hasText: new RegExp(`^${section}$`) }),
  });
  await group.getByText("file.ts", { exact: true }).click();
  await expect(page.locator('[data-diff-scroller="merge"]:visible')).toBeVisible();
}

async function layout(page: Page) {
  return page.locator('[data-diff-scroller="merge"]:visible').evaluate((scroller) => {
    const rect = (element: Element) => {
      const value = element.getBoundingClientRect();
      return { x: value.x, y: value.y, width: value.width, height: value.height, right: value.right, bottom: value.bottom };
    };
    const a = scroller.querySelector(".cm-merge-a")!;
    const b = scroller.querySelector(".cm-merge-b")!;
    const rail = document.querySelector("[data-workdir-hunk-rail]")!;
    return {
      scroller: rect(scroller),
      a: rect(a),
      b: rect(b),
      rail: rect(rail),
      editable: [
        a.querySelector(".cm-content")?.getAttribute("contenteditable"),
        b.querySelector(".cm-content")?.getAttribute("contenteditable"),
      ],
      oldNumbers: a.querySelectorAll(".cm-lineNumbers .cm-gutterElement").length,
      newNumbers: b.querySelectorAll(".cm-lineNumbers .cm-gutterElement").length,
      markers: rail.querySelectorAll("[data-workdir-hunk-span]").length,
      legacyRows: document.querySelectorAll("[data-code-row]").length,
      legacyHatch: document.querySelectorAll(".bg-diff-hatch").length,
    };
  });
}

function expectSameTwoPaneFormat(value: Awaited<ReturnType<typeof layout>>) {
  expect(Math.abs(value.a.width - value.b.width)).toBeLessThanOrEqual(2);
  expect(value.a.x).toBeLessThan(value.rail.x);
  expect(value.rail.right).toBeLessThanOrEqual(value.b.x + 1);
  expect(value.legacyRows).toBe(0);
  expect(value.legacyHatch).toBe(0);
  expect(value.markers).toBeGreaterThan(0);
}

test("a whole-file deletion uses the same two-pane diff format and centered hunk actions", async ({ page }) => {
  await openWorkdirFile(page, "whole-delete&changed", "更改");
  await expect(page.locator(".cm-merge-a")).toContainText("const removed1 = 1;");
  await expect(page.locator(".cm-merge-b")).not.toContainText("removed1");
  const deleted = await layout(page);
  expectSameTwoPaneFormat(deleted);
  expect(deleted.editable).toEqual(["false", "false"]);
  expect(deleted.oldNumbers).toBeGreaterThan(0);
  // The absent version is not rendered as a fake numbered line.
  expect(deleted.newNumbers).toBe(0);
  await expect(page.getByText("@@ -1,4 +0,0 @@", { exact: true })).toHaveCount(0);
  await expect(page.locator("[data-code-row]")).toHaveCount(0);
  await expect(page.locator(".bg-diff-hatch")).toHaveCount(0);
  await expect(button(page, "暂存变更块 1")).toBeVisible();
  await expect(button(page, "丢弃变更块 1")).toBeVisible();

  const group = await page.locator('[data-workdir-hunk="0"]').boundingBox();
  const marker = await page.locator('[data-workdir-hunk-span="0"]').boundingBox();
  expect(group && marker).toBeTruthy();
  expect(Math.abs((group!.y + group!.height / 2) - (marker!.y + marker!.height / 2))).toBeLessThanOrEqual(2);

  await openWorkdirFile(page, "whole-delete&staged", "已暂存的更改");
  const staged = await layout(page);
  expectSameTwoPaneFormat(staged);
  expect(staged.editable).toEqual(["false", "false"]);
  expect(staged.newNumbers).toBe(0);
  await expect(button(page, "取消暂存变更块 1")).toBeVisible();
  await expect(button(page, "暂存变更块 1")).toHaveCount(0);
  await expect(button(page, "丢弃变更块 1")).toHaveCount(0);
});

test("hunk actions are centered on changed lines instead of leading context", async ({ page }) => {
  await openWorkdirFile(page, "context-hunk&changed", "更改");
  const group = await page.locator('[data-workdir-hunk="0"]').boundingBox();
  const firstAdded = await page.locator(".cm-merge-b .cm-line").filter({ hasText: "const insertedLine1 = 1;" }).boundingBox();
  const lastAdded = await page.locator(".cm-merge-b .cm-line").filter({ hasText: "const insertedLine5 = 5;" }).boundingBox();
  expect(group && firstAdded && lastAdded).toBeTruthy();
  const changedCenter = (firstAdded!.y + lastAdded!.y + lastAdded!.height) / 2;
  expect(Math.abs(group!.y + group!.height / 2 - changedCenter)).toBeLessThanOrEqual(2);
  await expect(button(page, "暂存变更块 1")).toBeVisible();
  await expect(button(page, "丢弃变更块 1")).toBeVisible();
});

test("workdir, staged, commit and stash diffs all use the shared MergeView", async ({ page }) => {
  await openWorkdirFile(page, "longdiff&changed", "更改");
  expect((await layout(page)).editable).toEqual(["false", "true"]);
  await expect(button(page, "暂存变更块 1")).toBeVisible();
  await expect(button(page, "丢弃变更块 1")).toBeVisible();

  await openWorkdirFile(page, "hunkrail-untracked", "更改");
  const added = await layout(page);
  expectSameTwoPaneFormat(added);
  expect(added.oldNumbers).toBe(0);
  await expect(button(page, "暂存变更块 1")).toBeVisible();
  await expect(button(page, "丢弃变更块 1")).toHaveCount(0);

  await openWorkdirFile(page, "longdiff&staged", "已暂存的更改");
  expectSameTwoPaneFormat(await layout(page));
  expect((await layout(page)).editable).toEqual(["false", "false"]);
  await expect(button(page, "取消暂存变更块 1")).toBeVisible();

  await page.goto("/tests/fixtures/app.html?snapshot");
  await button(page, "提交历史").click();
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(page.locator('[data-diff-scroller="merge"]:visible')).toBeVisible();
  const commit = await layout(page);
  expectSameTwoPaneFormat(commit);
  expect(commit.editable).toEqual(["false", "false"]);
  await expect(page.locator("[data-workdir-hunk] button")).toHaveCount(0);

  await page.goto("/tests/fixtures/app.html?stashed");
  await button(page, "Stash").click();
  await expect(page.locator('[data-diff-scroller="merge"]:visible')).toBeVisible();
  const stash = await layout(page);
  expectSameTwoPaneFormat(stash);
  expect(stash.editable).toEqual(["false", "false"]);
  await expect(page.locator("[data-workdir-hunk] button")).toHaveCount(0);
});

test("a stash file list includes its added files and opens their full diff", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?stashed");
  await button(page, "Stash").click();

  const files = page.locator('section[aria-label="储藏的文件修改"]');
  const added = files.locator('[title="added.ts"]');
  await expect(added).toBeVisible();
  await expect(added.locator('[title="added"]')).toHaveText("A");
  await expect(added).toContainText("+2");

  await added.click();
  await expect(page.locator('[data-diff-scroller="merge"]:visible')).toBeVisible();
  await expect(page.getByText("const stashedNew = 1;").first()).toBeVisible();
  await expect(page.getByText("const stashedSecond = 2;").first()).toBeVisible();
});
