import { test, expect, type Page } from "@playwright/test";

async function expectAligned(page: Page) {
  await expect.poll(async () => page.evaluate(() => {
    const panes = [...document.querySelectorAll(".cm-editor")].map(editor => ({
      height: editor.querySelector(".cm-content")!.getBoundingClientRect().height,
      top: editor.querySelector(".cm-scroller")!.scrollTop,
      lines: Object.fromEntries([...editor.querySelectorAll(".cm-line")]
        .filter(line => /^const (before|after)\d+ =/.test(line.textContent ?? ""))
        .map(line => [line.textContent, line.getBoundingClientRect().top])),
    }));
    if (panes.length !== 3) return false;
    const common = Object.keys(panes[0].lines).filter(text => panes.every(pane => text in pane.lines));
    return common.length > 3 && panes.every(pane =>
      Math.abs(pane.height - panes[0].height) < 1 && Math.abs(pane.top - panes[0].top) < 1 &&
      common.every(text => Math.abs(pane.lines[text] - panes[0].lines[text]) < 1));
  })).toBe(true);
}

test("three panes and connectors stay aligned through resolving, editing, undo, resize and scroll", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/tests/fixtures/merge-workspace.html");
  await expectAligned(page);
  // Syntax decorations must come back from the real highlighter worker.
  await expect(page.locator('.cm-line span[style*="color:"]').first()).toBeVisible();
  await page.getByRole("button", { name: "↓ 下一个" }).click();
  await expectAligned(page);
  await expect(page.locator('svg path[fill-opacity="0.2"]')).toHaveCount(2);
  // Both ribbons start at the conflict's actual editor position.
  const geometry = await page.evaluate(() => {
    const line = [...document.querySelectorAll(".cm-editor:nth-child(n) .cm-line")].find(line => line.textContent === "<<<<<<< HEAD")!;
    return [...document.querySelectorAll('svg path[fill-opacity="0.2"]')].map(path => {
      const y = Number(path.getAttribute("d")!.split(" ")[2]);
      return Math.abs(path.parentElement!.getBoundingClientRect().top + y - line.getBoundingClientRect().top);
    });
  });
  expect(geometry.every(error => error < 1)).toBe(true);
  await page.getByRole("button", { name: "冲突 1：接受传入", exact: true }).click();
  await expectAligned(page);
  await expect(page.getByRole("button", { name: "冲突 1：接受传入", exact: true })).toHaveCount(0);
  await page.locator(".cm-content").nth(1).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Enter");
  await expectAligned(page);
  await page.keyboard.press("Control+z");
  await expectAligned(page);
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nconst appended = 1;\nconst appended2 = 2;");
  await expectAligned(page);
  await page.keyboard.press("Control+z");
  await expectAligned(page);
  await page.setViewportSize({ width: 1100, height: 700 });
  await expectAligned(page);
  for (const [index, top] of [[0, 700], [2, 1200]]) {
    await page.locator(".cm-scroller").nth(index).evaluate((element, top) => { element.scrollTop = top; }, top);
    await expectAligned(page);
  }
  expect(errors).toEqual([]);
});

for (const scenario of ["eof", "delete", "multiple"]) {
  test(`aligns and resolves ${scenario} conflicts`, async ({ page }) => {
    await page.goto(`/tests/fixtures/merge-workspace.html?scenario=${scenario}`);
    await expectAligned(page);
    await page.getByRole("button", { name: "↓ 下一个" }).click();
    await expectAligned(page);
    const accept = page.getByRole("button", { name: "冲突 1：接受传入", exact: true });
    await accept.click();
    await expectAligned(page);
    if (scenario === "multiple") {
      await page.getByRole("button", { name: "↓ 下一个" }).click();
      await accept.click();
      await expectAligned(page);
    }
    await expect(accept).toHaveCount(0);
  });
}


test("keeps merge drafts after closing, reopening and reloading the page", async ({ page }) => {
  await page.goto("/tests/fixtures/merge-workspace.html");
  await page.getByRole("button", { name: "↓ 下一个" }).click();
  await page.getByRole("button", { name: "冲突 1：接受传入", exact: true }).click();
  const result = page.locator(".cm-editor").nth(1);
  await expect(result).toContainText("const value = 2;");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "重新打开冲突编辑器" }).click();
  await expect(page.getByText("所有冲突已解决", { exact: false })).toBeVisible();
  await page.reload();
  await expect(page.getByText("所有冲突已解决", { exact: false })).toBeVisible();
  // 默认开启「解决后自动暂存」，主按钮文案随之变为「接受并暂存」。
  await expect(page.getByRole("button", { name: "接受并暂存", exact: true })).toBeEnabled();
});
