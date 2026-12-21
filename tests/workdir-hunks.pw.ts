import { expect, test, type Locator, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const calls = (page: Page, command: string) => page.evaluate(expected =>
  (window as unknown as { __fixture: { calls: { command: string; args: Record<string, unknown> }[] } })
    .__fixture.calls.filter(call => call.command === expected), command);

async function openDiff(page: Page, query: string) {
  await page.goto(`/tests/fixtures/app.html?documents&${query}`);
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await page.locator("aside").getByText("file.ts", { exact: true }).click();
  await expect(page.locator("[data-workdir-hunk]").first()).toBeVisible();
}

async function line(page: Page, side: "a" | "b", text: string): Promise<Locator> {
  return page.locator(`.cm-merge-${side} .cm-line`).filter({ hasText: text }).first();
}

async function box(locator: Locator) {
  const value = await locator.boundingBox();
  if (!value) throw new Error("Expected a visible element");
  return value;
}

test("hunk actions live between the two versions and move with their hunk", async ({ page }) => {
  await openDiff(page, "longdiff&changed");
  const scroller = page.locator('[data-diff-scroller="merge"]');
  const rail = page.locator("[data-workdir-hunk-rail]");
  const first = page.locator('[data-workdir-hunk="0"]');
  const stageFirst = button(page, "暂存变更块 1");
  await expect(stageFirst).toBeVisible();
  await expect(button(page, "丢弃变更块 1")).toBeVisible();
  await expect(page.locator('[aria-label="Git 变更块操作"]')).toHaveCount(0);
  await expect(page.locator(".cm-line [data-workdir-hunk]")).toHaveCount(0);

  const [railBox, groupBox, leftBox, rightBox] = await Promise.all([
    box(rail), box(first),
    box(page.locator(".cm-merge-a .cm-changedLine").first()),
    box(page.locator(".cm-merge-b .cm-changedLine").first()),
  ]);
  expect(groupBox.x).toBeCloseTo(railBox.x, 0);
  expect(groupBox.width).toBe(36);
  expect(groupBox.x).toBeGreaterThanOrEqual(leftBox.x + leftBox.width - 1);
  expect(groupBox.x + groupBox.width).toBeLessThanOrEqual(rightBox.x + 1);
  expect(groupBox.y).toBeLessThan(rightBox.y + rightBox.height);
  expect(groupBox.y + groupBox.height).toBeGreaterThan(rightBox.y);
  // The far-away second hunk does not get a control parked at the bottom.
  await expect(button(page, "暂存变更块 2")).toHaveCount(0);

  await (await line(page, "b", "export const updated4 = 4;")).click();
  await expect(first).toHaveAttribute("data-workdir-hunk-selected", "true");

  await scroller.evaluate(element => { element.scrollTop = 3600; });
  await expect(button(page, "暂存变更块 2")).toBeVisible();
  await expect(stageFirst).toHaveCount(0);
  const [scrolledRail, second, leftLater, rightLater] = await Promise.all([
    box(rail), box(page.locator('[data-workdir-hunk="1"]')),
    box(await line(page, "a", "export const value210 = 210;")),
    box(await line(page, "b", "export const updated210 = 210;")),
  ]);
  expect(scrolledRail.x).toBeCloseTo(railBox.x, 0);
  expect(second.x).toBeCloseTo(scrolledRail.x, 0);
  expect(second.x).toBeGreaterThanOrEqual(leftLater.x + leftLater.width - 1);
  expect(second.x + second.width).toBeLessThanOrEqual(rightLater.x + 1);
  expect(second.y).toBeLessThan(rightLater.y + rightLater.height);
  expect(second.y + second.height).toBeGreaterThan(rightLater.y);

  await page.setViewportSize({ width: 1100, height: 800 });
  await button(page, "自动换行").click();
  await expect.poll(async () => {
    const [narrowRail, narrowed, narrowLeft, narrowRight] = await Promise.all([
      box(rail), box(page.locator('[data-workdir-hunk="1"]')),
      box(await line(page, "a", "export const value210 = 210;")),
      box(await line(page, "b", "export const updated210 = 210;")),
    ]);
    return narrowed.x === narrowRail.x
      && narrowed.x >= narrowLeft.x + narrowLeft.width - 1
      && narrowed.x + narrowed.width <= narrowRight.x + 1
      && narrowed.y < narrowRight.y + narrowRight.height
      && narrowed.y + narrowed.height > narrowRight.y;
  }).toBe(true);
});

test("restoring a workdir diff tab keeps the same hunk control position", async ({ page }) => {
  await openDiff(page, "longdiff&changed");
  const scroller = page.locator('[data-diff-scroller="merge"]');
  await scroller.evaluate(element => { element.scrollTop = 3600; });
  await expect(button(page, "暂存变更块 2")).toBeVisible();
  await page.getByRole("button", { name: "文件目录", exact: true }).click();
  await page.locator("aside").getByText("README.md", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "文件内容编辑器", exact: true })).toBeVisible();
  await page.locator('[data-tab-id="workdir:unstaged:file.ts"]').click();
  const remounted = page.locator('[data-diff-scroller="merge"]');
  await expect.poll(() => remounted.evaluate(element => element.scrollTop)).toBe(3600);
  await expect(button(page, "暂存变更块 2")).toBeVisible();
  const [railBox, groupBox, rightBox] = await Promise.all([
    box(page.locator("[data-workdir-hunk-rail]")),
    box(page.locator('[data-workdir-hunk="1"]')),
    box(await line(page, "b", "export const updated210 = 210;")),
  ]);
  expect(groupBox.x).toBeCloseTo(railBox.x, 0);
  expect(groupBox.y).toBeLessThan(rightBox.y + rightBox.height);
  expect(groupBox.y + groupBox.height).toBeGreaterThan(rightBox.y);
});

test("showing and hiding hunk controls never adds rows or moves the code", async ({ page }) => {
  await openDiff(page, "longdiff&changed");
  const right = page.getByRole("textbox", { name: "工作区内容编辑器", exact: true });
  const scroller = page.locator('[data-diff-scroller="merge"]');
  const baselineLine = await line(page, "a", "export const value30 = 30;");
  const workingLine = await line(page, "b", "export const value30 = 30;");
  const [baselineBox, workingBox] = await Promise.all([box(baselineLine), box(workingLine)]);
  expect(workingBox.y).toBeCloseTo(baselineBox.y, 0);
  expect(workingBox.height).toBe(20);

  const before = await scroller.evaluate(element => ({
    scrollHeight: element.scrollHeight,
    lines: element.querySelectorAll(".cm-content .cm-line").length,
  }));
  await right.press("Control+Home");
  await page.keyboard.type("x");
  await expect(page.getByText("未保存 · 保存后更新变更块操作", { exact: true })).toBeVisible();
  await expect(page.locator("[data-workdir-hunk]")).toHaveCount(0);
  const after = await scroller.evaluate(element => ({
    scrollHeight: element.scrollHeight,
    lines: element.querySelectorAll(".cm-content .cm-line").length,
  }));
  expect(after).toEqual(before);
  expect((await box(workingLine)).y).toBeCloseTo(workingBox.y, 0);
  await expect(page.locator(".cm-line [data-workdir-hunk], .cm-line [data-workdir-hunk-rail]")).toHaveCount(0);

  await right.press("Control+z");
  await expect(button(page, "暂存变更块 1")).toBeVisible();
  expect((await box(workingLine)).y).toBeCloseTo(workingBox.y, 0);
  expect(await scroller.evaluate(element => element.scrollHeight)).toBe(before.scrollHeight);
});

test("insertions, replacements and deletions keep their controls at the measured boundary", async ({ page }) => {
  await openDiff(page, "changed&hunkrail");
  const groups = page.locator("[data-workdir-hunk]");
  await expect(groups).toHaveCount(4);
  for (let index = 0; index < 4; index++) {
    await expect(button(page, `暂存变更块 ${index + 1}`)).toBeVisible();
    await expect(button(page, `丢弃变更块 ${index + 1}`)).toBeVisible();
  }
  const railX = (await box(page.locator("[data-workdir-hunk-rail]"))).x;
  const boxes = await groups.evaluateAll(elements => elements.map(element => {
    const rect = element.getBoundingClientRect();
    return { index: Number(element.getAttribute("data-workdir-hunk")), x: rect.x, y: rect.y, height: rect.height };
  }));
  expect(boxes.map(item => item.index)).toEqual([0, 1, 2, 3]);
  for (const item of boxes) expect(item.x).toBeCloseTo(railX, 0);

  const center = (value: { y: number; height: number }) => value.y + value.height / 2;
  const centeredOn = async (group: typeof boxes[number], side: "a" | "b", first: string, last: string) => {
    const firstBox = await box(await line(page, side, first));
    const lastBox = await box(await line(page, side, last));
    expect(Math.abs(center(group) - (firstBox.y + lastBox.y + lastBox.height) / 2)).toBeLessThanOrEqual(2);
  };
  await centeredOn(boxes[0], "b", "export const insertedTop1 = 1;", "export const insertedTop3 = 3;");
  await centeredOn(boxes[1], "b", 'export const row8 = "edited";', 'export const row8 = "edited";');
  await centeredOn(boxes[2], "a", "export const row14 = 14;", "export const row15 = 15;");
  await centeredOn(boxes[3], "a", "export const row23 = 23;", "export const row24 = 24;");
  // A deleted-only hunk owns the whole blank aligned to the deleted lines.
  expect((await box(page.locator('[data-workdir-hunk-span="2"]'))).height).toBeCloseTo(40, 0);
  expect((await box(page.locator('[data-workdir-hunk-span="3"]'))).height).toBeCloseTo(40, 0);
});

test("staging waits for its request, then rebuilds controls from the refreshed hunks", async ({ page }) => {
  await openDiff(page, "longdiff&changed&hunkrefresh&hunk-stage-delay");
  const stageFirst = button(page, "暂存变更块 1");
  await stageFirst.click();
  await expect(stageFirst).toBeDisabled();
  const initialCalls = await calls(page, "repo_stage_hunk");
  expect(initialCalls).toHaveLength(1);
  expect(initialCalls[0].args.hunkIndex).toBe(0);
  expect(initialCalls[0].args.expectedVersion).toBe("displayed-version");

  await page.locator('[data-workdir-hunk="0"] button').evaluateAll(buttons => {
    for (const control of buttons) (control as HTMLButtonElement).click();
  });
  expect(await calls(page, "repo_stage_hunk")).toHaveLength(1);

  await page.evaluate(() => (window as unknown as { __fixture: { releaseHunkStage: () => void } }).__fixture.releaseHunkStage());
  await expect(page.getByRole("button", { name: "暂存变更块 1", exact: true })).toHaveCount(0);
  await expect(page.getByText("正在更新变更块…", { exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".cm-merge-b .cm-content")))).toBe(true);
  await page.locator('[data-diff-scroller="merge"]').evaluate(element => { element.scrollTop = 3600; });
  await expect(button(page, "暂存变更块 1")).toBeVisible();
  await expect(button(page, "丢弃变更块 1")).toBeVisible();
  await expect(button(page, "暂存变更块 2")).toHaveCount(0);
  const [refreshedLine, refreshedControls] = await Promise.all([
    box(await line(page, "a", "export const value210 = 210;")),
    box(button(page, "暂存变更块 1")),
  ]);
  expect(refreshedControls.y).toBeLessThan(refreshedLine.y + refreshedLine.height);
  expect(refreshedControls.y + refreshedControls.height).toBeGreaterThan(refreshedLine.y);
  expect(await calls(page, "repo_stage_hunk")).toHaveLength(1);
  // The refreshed hunk is still operated on with the refreshed version token.
  await button(page, "暂存变更块 1").click();
  await expect.poll(async () => (await calls(page, "repo_stage_hunk")).length).toBe(2);
  expect((await calls(page, "repo_stage_hunk"))[1].args.expectedVersion).toBe("refreshed-version");
});

test("discarding a hunk still asks for confirmation before calling Git", async ({ page }) => {
  await openDiff(page, "longdiff&changed&decline");
  const discard = button(page, "丢弃变更块 1");
  await discard.click();
  await expect(discard).toBeEnabled();
  expect(await calls(page, "repo_discard_hunk")).toHaveLength(0);

  await openDiff(page, "longdiff&changed");
  await button(page, "丢弃变更块 1").click();
  await expect.poll(async () => (await calls(page, "repo_discard_hunk")).length).toBe(1);
  const discardCalls = await calls(page, "repo_discard_hunk");
  expect(discardCalls[0].args.hunkIndex).toBe(0);
  expect(discardCalls[0].args.expectedVersion).toBe("displayed-version");
});

test("hunk controls expose explicit labels and the middle marker selects the same hunk", async ({ page }) => {
  await openDiff(page, "hunkrail&changed");
  const stage = button(page, "暂存变更块 1");
  const discard = button(page, "丢弃变更块 1");
  await expect(stage).toHaveAttribute("title", "暂存变更块 1");
  await expect(discard).toHaveAttribute("title", "丢弃变更块 1");
  await page.locator('[data-workdir-hunk-span="2"]').click();
  await expect(page.locator('[data-workdir-hunk="2"]')).toHaveAttribute("data-workdir-hunk-selected", "true");
  await (await line(page, "a", "export const row8 = 8;")).click();
  await expect(page.locator('[data-workdir-hunk="1"]')).toHaveAttribute("data-workdir-hunk-selected", "true");
  await expect(page.locator('[data-workdir-hunk="2"]')).not.toHaveAttribute("data-workdir-hunk-selected", "true");
  await (await line(page, "b", "export const insertedTop1 = 1;")).click();
  await expect(page.locator('[data-workdir-hunk="0"]')).toHaveAttribute("data-workdir-hunk-selected", "true");
  await page.getByRole("button", { name: "命令面板 Ctrl+Shift+P", exact: true }).click();
  await page.getByRole("combobox", { name: "搜索命令", exact: true }).fill("git.stageCurrentHunk");
  const option = page.getByRole("option", { name: /暂存当前变更块/ }).first();
  await expect(option).toBeEnabled();
  await page.keyboard.press("Escape");
});

test("untracked files only show the stage action in the middle rail", async ({ page }) => {
  await openDiff(page, "hunkrail-untracked");
  const stage = button(page, "暂存变更块 1");
  await expect(stage).toBeVisible();
  await expect(button(page, "丢弃变更块 1")).toHaveCount(0);
  await stage.click();
  await expect.poll(async () => (await calls(page, "repo_stage_hunk")).length).toBe(1);
  const stageCalls = await calls(page, "repo_stage_hunk");
  expect(stageCalls[0].args.hunkIndex).toBe(0);
  expect(stageCalls[0].args.expectedVersion).toBe("untracked-version");
});

test("start deletions and empty baselines anchor controls at the measured union", async ({ page }) => {
  await openDiff(page, "hunkrail-start-delete&changed");
  const startGroup = page.locator('[data-workdir-hunk="0"]');
  await expect(button(page, "暂存变更块 1")).toBeVisible();
  const [startBox, deletedLine, leftBox, rightBox] = await Promise.all([
    box(startGroup),
    box(await line(page, "a", "const startRow1 = 1;")),
    box(page.locator(".cm-merge-a .cm-line").first()),
    box(page.locator(".cm-merge-b .cm-line").first()),
  ]);
  expect(startBox.y).toBeLessThan(deletedLine.y + deletedLine.height);
  expect(startBox.y + startBox.height).toBeGreaterThan(deletedLine.y);
  expect(startBox.x).toBeGreaterThanOrEqual(leftBox.x + leftBox.width - 1);
  expect(startBox.x + startBox.width).toBeLessThanOrEqual(rightBox.x + 1);
  expect((await box(page.locator('[data-workdir-hunk-span="0"]'))).height).toBeCloseTo(40, 0);

  await openDiff(page, "hunkrail-empty&changed");
  await expect(button(page, "暂存变更块 1")).toBeVisible();
  const [emptyGroup, firstAdded] = await Promise.all([
    box(page.locator('[data-workdir-hunk="0"]')),
    box(await line(page, "b", "const firstAdded = 1;")),
  ]);
  expect(emptyGroup.y).toBeLessThan(firstAdded.y + firstAdded.height);
  expect(emptyGroup.y + emptyGroup.height).toBeGreaterThan(firstAdded.y);
});

test("a hunk taller than the viewport keeps its controls centered on the visible change", async ({ page }) => {
  await openDiff(page, "hunkrail-long&changed");
  const scroller = page.locator('[data-diff-scroller="merge"]');
  const rail = page.locator("[data-workdir-hunk-rail]");
  const [railTop, initialGroup, firstChanged] = await Promise.all([
    box(rail), box(page.locator('[data-workdir-hunk="0"]')),
    box(await line(page, "a", "const longRow10 = 10;")),
  ]);
  expect(initialGroup.y + initialGroup.height / 2).toBeGreaterThan(firstChanged.y);
  expect(Math.abs(initialGroup.y + initialGroup.height / 2 - (firstChanged.y + railTop.y + railTop.height) / 2))
    .toBeLessThanOrEqual(2);

  await scroller.evaluate(element => { element.scrollTop = 700; });
  await expect.poll(async () => {
    const [railBox, group, firstVisibleLine, bottomLine] = await Promise.all([
      box(rail), box(page.locator('[data-workdir-hunk="0"]')),
      box(await line(page, "a", "const longRow10 = 10;")),
      box(await line(page, "a", "const longRow60 = 60;")),
    ]);
    return Math.abs(group.y + group.height / 2 - (railBox.y + railBox.height / 2)) <= 2
      && firstVisibleLine.y + firstVisibleLine.height < railBox.y
      && bottomLine.y > railBox.y && bottomLine.y < railBox.y + railBox.height;
  }).toBe(true);
  const groupOnScreen = await box(page.locator('[data-workdir-hunk="0"]'));
  const railBoxOnScreen = await box(rail);
  expect(groupOnScreen.y).toBeGreaterThanOrEqual(railBoxOnScreen.y);
  expect(groupOnScreen.y + groupOnScreen.height).toBeLessThanOrEqual(railBoxOnScreen.y + railBoxOnScreen.height);

  await scroller.evaluate(element => { element.scrollTop = 2800; });
  await expect(button(page, "暂存变更块 1")).toHaveCount(0);
});

test("a failed hunk action keeps the block and restores its buttons", async ({ page }) => {
  await openDiff(page, "longdiff&changed&hunk-error");
  const stage = button(page, "暂存变更块 1");
  await stage.click();
  await expect(page.getByRole("alert")).toContainText("模拟暂存失败");
  await expect(button(page, "暂存变更块 1")).toBeVisible();
  await expect(button(page, "暂存变更块 1")).toBeEnabled();
  expect(await calls(page, "repo_stage_hunk")).toHaveLength(1);
});
