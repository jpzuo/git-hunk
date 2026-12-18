import { test, expect, type Page } from "@playwright/test";

async function expectContinuous(page: Page) {
  await expect(page.locator(".merge-alignment-spacer")).toHaveCount(0);
  await expect.poll(async () => page.evaluate(() => {
    const editors = [...document.querySelectorAll(".cm-editor")];
    return editors.length === 3 && editors.every(editor => {
      const viewport = editor.querySelector(".cm-scroller")!.getBoundingClientRect();
      const lines = [...editor.querySelectorAll(".cm-line")].map(line => line.getBoundingClientRect())
        .filter(rect => rect.bottom > viewport.top && rect.top < viewport.bottom);
      return lines.length > 0 && lines.every((rect, index) => !index || Math.abs(rect.top - lines[index - 1].bottom) < 1);
    });
  })).toBe(true);
}
test("three panes stay continuous through resolving, editing, undo, resize and scroll", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/tests/fixtures/merge-workspace.html");
  await expectContinuous(page);
  await expect(page.getByRole("region", { name: "解决合并冲突" }).locator("nav")).toHaveCount(0);
  await expect(page.locator(".cm-activeLine")).toHaveCount(0);
  await expect(page.locator(".cm-editor").nth(1)).not.toContainText("<<<<<<<");
  // Syntax decorations must come back from the real highlighter worker.
  await expect(page.locator(".cm-line .document-syntax-token").first()).toBeVisible();
  await page.getByRole("button", { name: "下一个未处理块" }).click();
  await expectContinuous(page);
  await expect(page.locator('svg g[data-merge-fragment] > path:first-child')).toHaveCount(2);
  // Ribbons use each source pane’s own coordinates; source rows need not align.
  const geometry = await page.evaluate(() => {
    return [...document.querySelectorAll("g[data-merge-fragment]")].map(group => {
      const svg = group.closest("svg")!;
      const connector = svg.parentElement!;
      const ours = connector.getAttribute("aria-label") === "本地差异连接带";
      const side = ours ? "ours" : "theirs";
      const line = [...document.querySelectorAll("[data-merge-pane=" + side + "] .cm-line")].find(line => line.textContent?.startsWith("const value ="))!;
      const path = group.querySelector("path")!.getAttribute("d")!.split(" ").map(Number);
      const y = ours ? path[2] : path[9];
      return Math.abs(svg.getBoundingClientRect().top + y - line.getBoundingClientRect().top);
    });
  });
  expect(geometry.every(error => error < 1)).toBe(true);
  await page.getByRole("button", { name: /冲突 \d+：接受传入/ }).click();
  await expectContinuous(page);
  await expect(page.getByRole("button", { name: /冲突 \d+：接受传入/ })).toHaveCount(0);
  await page.locator(".cm-content").nth(1).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Enter");
  await expectContinuous(page);
  await page.keyboard.press("Control+z");
  await expectContinuous(page);
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nconst appended = 1;\nconst appended2 = 2;");
  await expectContinuous(page);
  await page.keyboard.press("Control+z");
  await expectContinuous(page);
  await page.setViewportSize({ width: 1100, height: 700 });
  await expectContinuous(page);
  for (const [index, top] of [[0, 700], [2, 1200]]) {
    await page.locator(".cm-scroller").nth(index).evaluate((element, top) => { element.scrollTop = top; }, top);
    await expectContinuous(page);
  }
  expect(errors).toEqual([]);
});

for (const scenario of ["eof", "delete", "multiple"]) {
  test(`keeps text continuous and resolves ${scenario} conflicts`, async ({ page }) => {
    await page.goto(`/tests/fixtures/merge-workspace.html?scenario=${scenario}`);
    await expectContinuous(page);
    await page.getByRole("button", { name: "下一个未处理块" }).click();
    await expectContinuous(page);
    const accept = page.getByRole("button", { name: /冲突 \d+：接受传入/ }).first();
    await accept.click();
    await expectContinuous(page);
    if (scenario === "multiple") {
      await page.getByRole("button", { name: "下一个未处理块" }).click();
      await accept.click();
      await expectContinuous(page);
    }
    await expect(accept).toHaveCount(0);
  });
}


test("keeps merge drafts after closing, reopening and reloading the page", async ({ page }) => {
  await page.goto("/tests/fixtures/merge-workspace.html");
  await page.getByRole("button", { name: "下一个未处理块" }).click();
  await page.getByRole("button", { name: /冲突 \d+：接受传入/ }).click();
  const result = page.locator(".cm-editor").nth(1);
  await expect(result).toContainText("const value = 2;");
  await page.getByLabel("更多合并操作", { exact: true }).filter({ has: page.locator("svg") }).click();
  await page.getByRole("menuitem", { name: "关闭合并编辑器", exact: true }).click();
  await page.getByRole("button", { name: "重新打开冲突编辑器" }).click();
  await expect(page.getByText("所有冲突已解决", { exact: false })).toBeVisible();
  await page.reload();
  await expect(page.getByText("所有冲突已解决", { exact: false })).toBeVisible();
  // 应用更改写入合并结果，并使用当前的暂存选项。
  await expect(page.getByRole("button", { name: "应用更改", exact: true })).toBeEnabled();
});


test("long Vue conflicts split ribbons at shared context and disappear when resolved", async ({ page }) => {
  await page.goto("/tests/fixtures/merge-workspace.html?scenario=long-vue");
  const ribbon = page.locator('g[data-merge-fragment]');
  await expect(ribbon.first()).toBeVisible();
  const common = page.locator('.cm-line').filter({ hasText: /data-shared=/ });
  await expect(common.first()).toBeVisible();
  expect(await common.evaluateAll(lines => lines.every(line => !/merge-(conflict|modified|inserted|deleted)/.test(line.className)))).toBe(true);
  await expect(page.getByRole("button", { name: "冲突 1：接受本地", exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "冲突 1：接受传入", exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "冲突 1：接受传入", exact: true }).click();
  await expect(page.locator('g[data-merge-change="0"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "冲突 1：接受本地", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "撤销合并编辑", exact: true }).click();
  await expect(page.locator('g[data-merge-change="0"]').first()).toBeVisible();
  await page.getByLabel("更多合并操作", { exact: true }).filter({ has: page.locator("svg") }).click();
  await page.getByRole("menuitem", { name: "使用整个本地版本", exact: true }).click();
  await expect(ribbon).toHaveCount(0);
  await expect(page.locator('.cm-line.merge-conflict, .cm-line.merge-modified, .cm-line.merge-inserted, .cm-line.merge-deleted')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /冲突 \d+：/ })).toHaveCount(0);
});

for (const state of ["partial", "resolved"]) {
  test("opens " + state + " Vue results without decorations on handled changes", async ({ page }) => {
    await page.goto("/tests/fixtures/merge-workspace.html?scenario=long-vue&state=" + state);
    await expect(page.locator('.cm-editor')).toHaveCount(3);
    await expect(page.locator('g[data-merge-change="0"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "冲突 1：接受本地", exact: true })).toHaveCount(0);
    if (state === "resolved") await expect(page.locator('g[data-merge-fragment]')).toHaveCount(0);
    else await expect(page.getByRole("button", { name: "冲突 3：接受传入", exact: true })).toBeVisible();
  });
}

test("wrap preserves text and horizontal scrolling stays local to each pane", async ({ page }) => {
  await page.goto("/tests/fixtures/merge-workspace.html?scenario=long-vue");
  const wrap = page.getByRole("button", { name: "自动换行", exact: true });
  await expect(wrap).toHaveAttribute("aria-pressed", "true");
  const sharedLine = page.locator('.cm-editor').nth(1).locator('.cm-line').filter({ hasText: 'data-shared="0"' });
  const text = await sharedLine.first().textContent();
  await wrap.click();
  const scrollers = page.locator('.cm-scroller');
  const previous = await scrollers.evaluateAll(elements => elements.map(element => element.scrollLeft));
  await scrollers.nth(0).evaluate(element => { element.scrollLeft = 200; });
  await expect.poll(() => scrollers.nth(0).evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  expect(await scrollers.nth(1).evaluate(element => element.scrollLeft)).toBe(previous[1]);
  expect(await scrollers.nth(2).evaluate(element => element.scrollLeft)).toBe(previous[2]);
  await wrap.click();
  expect(await sharedLine.first().textContent()).toBe(text);
  await page.setViewportSize({ width: 1100, height: 720 });
  await expect(page.getByRole("button", { name: "冲突 1：接受本地", exact: true })).toBeVisible();
});

test("a spanning conflict keeps its block controls visible while scrolling", async ({ page }) => {
  await page.goto("/tests/fixtures/merge-workspace.html?scenario=cross-screen");
  await expect(page.getByRole("button", { name: "冲突 1：接受传入", exact: true })).toBeVisible();
  await page.locator('.cm-scroller').nth(1).evaluate(element => { element.scrollTop = 600; });
  await expect(page.getByRole("button", { name: "冲突 1：接受传入", exact: true })).toBeVisible();
});

test("keeps results across hidden tabs and file switches and retains drafts after save failure", async ({ page }) => {
  await page.goto("/tests/fixtures/merge-workspace.html?files=2&save=fail");
  await page.getByRole("button", { name: /冲突 \d+：接受传入/ }).click();
  await page.getByRole("button", { name: "切换其他标签", exact: true }).click();
  await page.getByRole("button", { name: "切换其他标签", exact: true }).click();
  await expect(page.locator('.cm-editor').nth(1)).toContainText("const value = 2;");
  await page.getByRole("button", { name: "切换冲突文件", exact: true }).click();
  await page.getByRole("button", { name: "切换冲突文件", exact: true }).click();
  await expect(page.locator('.cm-editor').nth(1)).toContainText("const value = 2;");
  await page.getByRole("button", { name: "应用更改", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("模拟保存失败");
  await expect(page.locator('.cm-editor').nth(1)).toContainText("const value = 2;");
  await page.reload();
  await expect(page.getByText("所有冲突已解决", { exact: false })).toBeVisible();
});


test("merge panes hide scrollbars and use seamless ribbons without marker text", async ({ page }) => {
  await page.goto("/tests/fixtures/merge-workspace.html?scenario=recursive-base");
  const result = page.locator('[data-merge-pane="result"]');
  await expect(result.locator('.cm-content')).not.toContainText("Temporary merge branch");
  await expect(result.locator('.cm-content')).not.toContainText("=======");
  await expect(result.locator('.cm-content')).not.toContainText(">>>>>>>");
  await expect(result.locator('.cm-content')).not.toContainText("<<<<<<<");
  await expect(page.getByRole("button", { name: /冲突 \d+：接受传入/ })).toBeVisible();
  expect(await page.locator('.cm-scroller').evaluateAll(elements => elements.every(element => getComputedStyle(element).scrollbarWidth === "none"))).toBe(true);
  await expect(page.locator('g[data-merge-fragment] path[stroke]')).toHaveCount(0);
  await page.getByRole("button", { name: /冲突 \d+：接受传入/ }).click();
  await expect(result.locator('.cm-content')).toContainText("remote");
  await expect(result.locator('.cm-content')).not.toContainText("Temporary merge branch");
});


test("single-sided changes inside a wide marker do not become conflicts", async ({ page }) => {
  await page.goto("/tests/fixtures/merge-workspace.html?scenario=mixed-changes");
  await expect(page.getByText("1 个冲突未解决", { exact: true })).toBeVisible();
  const result = page.locator('[data-merge-pane="result"]');
  await expect(result.locator('.cm-content')).toContainText("@param customErrorHandler");
  await expect(result.locator('.cm-content')).toContainText("headers: customErrorHandler");
  const additions = result.locator('.cm-line').filter({ hasText: /@param customErrorHandler|signature extended|headers: customErrorHandler/ });
  expect(await additions.evaluateAll(lines => lines.every(line => !line.classList.contains("merge-conflict")))).toBe(true);
  await expect(page.getByRole("button", { name: /冲突 \d+：接受本地/ })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /冲突 \d+：接受传入/ })).toHaveCount(1);
});

test("incoming-only edits merge without conflict controls", async ({ page }) => {
  await page.goto("/tests/fixtures/merge-workspace.html?scenario=incoming-only");
  await expect(page.getByText("所有冲突已解决", { exact: true })).toBeVisible();
  await expect(page.locator('[data-merge-pane="result"] .cm-content')).toContainText("headers: customErrorHandler");
  await expect(page.getByRole("button", { name: /冲突 \d+：/ })).toHaveCount(0);
  await expect(page.locator('g[data-merge-fragment]')).toHaveCount(0);
});


test("unequal conflict lengths never add padding and preserve real blank lines", async ({ page }) => {
  await page.goto("/tests/fixtures/merge-workspace.html?scenario=no-padding");
  await expectContinuous(page);
  const result = page.locator('[data-merge-pane="result"] .cm-content');
  await expect(result).toContainText("const base = 0;");
  const before = await result.textContent();
  const heights = await page.locator('.cm-content').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().height));
  expect(heights[0]).toBeGreaterThan(heights[1] + 1000);
  await expect(page.locator('[data-merge-pane="result"] .cm-line').filter({ hasText: /^$/ })).toHaveCount(3);
  await page.getByRole("button", { name: "自动换行", exact: true }).click();
  await expectContinuous(page);
  await page.setViewportSize({ width: 1100, height: 700 });
  await expectContinuous(page);
  expect(await result.textContent()).toBe(before);
  await page.getByRole("button", { name: /冲突 \d+：接受传入/ }).click();
  await expectContinuous(page);
  await expect(result).toContainText("const remote = 1;");
  await page.getByRole("button", { name: "撤销合并编辑", exact: true }).click();
  await expectContinuous(page);
  await expect(result).toContainText("const base = 0;");
});


for (const scenario of ["empty-result", "empty-result-eof"]) {
  test(scenario + " shows a zero-height boundary without adding document lines", async ({ page }) => {
    await page.goto("/tests/fixtures/merge-workspace.html?scenario=" + scenario);
    const result = page.locator('[data-merge-pane="result"]');
    const boundary = result.locator('[data-merge-empty]');
    await expect(boundary).toHaveCount(1);
    const style = await boundary.evaluate(element => {
      const before = getComputedStyle(element, "::before");
      return { height: before.height, position: before.position, color: before.backgroundColor, left: before.left, right: before.right, opacity: before.opacity, lineHeight: element.getBoundingClientRect().height };
    });
    expect(style.height).toBe("2px");
    expect(style.position).toBe("absolute");
    expect(style.left).toBe("0px");
    expect(style.right).toBe("0px");
    expect(style.color).not.toBe("rgba(0, 0, 0, 0)");
    expect(style.lineHeight).toBe(22);
    const gutter = result.locator(".cm-lineNumbers .merge-empty-gutter");
    await expect(gutter).toHaveCount(1);
    const gutterStyle = await gutter.evaluate(element => {
      const before = getComputedStyle(element, "::before");
      return { color: before.backgroundColor, opacity: before.opacity, left: before.left, right: before.right };
    });
    expect(gutterStyle).toEqual({ color: style.color, opacity: style.opacity, left: "0px", right: "0px" });
    const gradients = await page.locator("g[data-merge-fragment] linearGradient").evaluateAll(elements => elements.map(element =>
      [...element.querySelectorAll("stop")].map(stop => ({ color: stop.getAttribute("stop-color"), opacity: stop.getAttribute("stop-opacity") }))));
    expect(gradients).toHaveLength(2);
    expect(gradients.every(stops => stops.some(stop => stop.opacity === style.opacity))).toBe(true);
    await expect(page.locator('.merge-alignment-spacer')).toHaveCount(0);
    await page.getByRole("button", { name: /冲突 \d+：接受传入/ }).click();
    await expect(boundary).toHaveCount(0);
    await expect(result).toContainText("insertedRemote");
    await page.getByRole("button", { name: "撤销合并编辑", exact: true }).click();
    await expect(boundary).toHaveCount(1);
  });
}

test("ribbon endpoints track the code on each scrolling frame", async ({ page }) => {
  await page.goto("/tests/fixtures/merge-workspace.html?scenario=empty-result");
  await expect(page.locator('g[data-merge-fragment]')).toHaveCount(2);
  const samples = await page.evaluate(async () => {
    const errors: number[] = [];
    const scroller = document.querySelector('[data-merge-pane="result"] .cm-scroller')!;
    for (let frame = 0; frame < 12; frame++) {
      scroller.scrollTop += frame < 6 ? 11 : -11;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      for (const group of document.querySelectorAll('g[data-merge-fragment]')) {
        const id = group.getAttribute("data-merge-fragment")!;
        const svg = group.closest("svg")!;
        const ours = svg.parentElement!.getAttribute("aria-label") === "本地差异连接带";
        const source = document.querySelector('[data-merge-pane="' + (ours ? "ours" : "theirs") + '"] [data-merge-highlight="' + id + '"]')!;
        const target = document.querySelector('[data-merge-pane="result"] [data-merge-empty="' + id + '"]')!;
        const coords = group.querySelector("path")!.getAttribute("d")!.split(" ").map(Number);
        const svgTop = svg.getBoundingClientRect().top;
        errors.push(Math.abs(svgTop + (ours ? coords[2] : coords[9]) - source.getBoundingClientRect().top));
        errors.push(Math.abs(svgTop + (ours ? coords[9] : coords[2]) - target.getBoundingClientRect().top));
      }
    }
    return errors;
  });
  expect(samples.length).toBeGreaterThan(0);
  expect(Math.max(...samples)).toBeLessThanOrEqual(1);
});


test("small scrolls across an empty result do not skip a long incoming conflict", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/tests/fixtures/merge-workspace.html?scenario=empty-result-long-incoming");
  await expect(page.locator('[data-merge-pane="result"] [data-merge-empty]')).toHaveCount(1);
  for (let mode = 0; mode < 2; mode++) {
    const samples = await page.evaluate(async () => {
      const result = document.querySelector('[data-merge-pane="result"] .cm-scroller')!;
      const incoming = document.querySelector('[data-merge-pane="theirs"] .cm-scroller')!;
      const boundary = result.querySelector('[data-merge-empty]')!;
      const boundaryY = result.scrollTop + boundary.getBoundingClientRect().top - result.getBoundingClientRect().top;
      const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      result.scrollTop = boundaryY - 18;
      for (let frame = 0; frame < 4; frame++) await nextFrame();
      const samples: { jump: number; sourceError: number; visibleLines: number; ribbons: number }[] = [];
      let previous = incoming.scrollTop;
      for (let step = 0; step < 18; step++) {
        const requested = result.scrollTop + (step < 9 ? 4 : -4);
        result.scrollTop = requested;
        await nextFrame();
        const box = incoming.getBoundingClientRect();
        const visibleLines = [...incoming.querySelectorAll('[data-merge-highlight]')].filter(line => {
          const rect = line.getBoundingClientRect();
          return rect.bottom > box.top && rect.top < box.bottom;
        }).length;
        const ribbons = document.querySelectorAll('[aria-label="传入差异连接带"] g[data-merge-fragment]').length;
        samples.push({ jump: Math.abs(incoming.scrollTop - previous), sourceError: Math.abs(result.scrollTop - requested), visibleLines, ribbons });
        previous = incoming.scrollTop;
      }
      return samples;
    });
    expect(samples).toHaveLength(18);
    expect(Math.max(...samples.map(sample => sample.jump))).toBeLessThan(80);
    expect(Math.max(...samples.map(sample => sample.sourceError))).toBeLessThanOrEqual(1);
    expect(samples.every(sample => sample.visibleLines > 0 && sample.ribbons > 0)).toBe(true);
    await expect(page.getByText("1 个冲突未解决", { exact: true })).toBeVisible();
    await expectContinuous(page);
    if (!mode) await page.getByRole("button", { name: "自动换行", exact: true }).click();
  }
  expect(errors).toEqual([]);
});

test("wrapped Vue changes keep their connections when one endpoint leaves the screen", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width: 1100, height: 450 });
  await page.goto("/tests/fixtures/merge-workspace.html?scenario=wrapped-edges");
  await expect(page.getByRole("button", { name: /冲突 \d+：接受传入/ }).first()).toBeVisible();
  const checks = await page.evaluate(async () => {
    let expectedConnections = 0, clippedConnections = 0, lastFrame = 0;
    const endpointErrors: number[] = [];
    const check = () => {
      const frames = new Set<number>();
      for (const side of ["ours", "theirs"]) {
        const source = document.querySelector('[data-merge-pane="' + side + '"]')!;
        const target = document.querySelector('[data-merge-pane="result"]')!;
        const connector = document.querySelector('[aria-label="' + (side === "ours" ? "本地差异连接带" : "传入差异连接带") + '"]')!;
        const svg = connector.querySelector("svg")!;
        const sourceBox = source.getBoundingClientRect(), targetBox = target.getBoundingClientRect();
        const visibleIds = (pane: Element, box: DOMRect) => [...pane.querySelectorAll('[data-merge-highlight], [data-merge-empty]')]
          .filter(element => { const rect = element.getBoundingClientRect(); return rect.bottom > box.top && rect.top < box.bottom; })
          .map(element => element.getAttribute("data-merge-highlight") ?? element.getAttribute("data-merge-empty"));
        // Result highlights can belong only to the opposite source side.
        const sourceIds = new Set((source.getAttribute("data-merge-fragments") ?? "").split(" "));
        const ids = new Set([...visibleIds(source, sourceBox), ...visibleIds(target, targetBox)].filter(id => id !== null && sourceIds.has(id)));
        for (const id of ids) {
          const group = connector.querySelector('g[data-merge-fragment="' + id + '"]');
          if (!group) throw new Error("Visible change lost connector: " + side + " / " + id);
          expectedConnections++;
        }
        for (const group of connector.querySelectorAll('g[data-merge-fragment]')) {
          frames.add(Number(group.getAttribute("data-merge-frame")));
          const a = group.getAttribute("data-source-visibility"), b = group.getAttribute("data-result-visibility");
          if ((a === "visible" && (b === "above" || b === "below")) || (b === "visible" && (a === "above" || a === "below"))) clippedConnections++;
          const id = group.getAttribute("data-merge-fragment")!;
          const path = group.querySelector("path")!.getAttribute("d")!.split(" ").map(Number);
          const svgTop = svg.getBoundingClientRect().top;
          for (const [pane, box, y] of [[source, sourceBox, side === "ours" ? path[2] : path[9]], [target, targetBox, side === "ours" ? path[9] : path[2]]] as const) {
            const first = pane.querySelector('[data-merge-highlight="' + id + '"]');
            if (!first) continue;
            const rect = first.getBoundingClientRect();
            if (rect.top >= box.top && rect.top < box.bottom) endpointErrors.push(Math.abs(svgTop + y - rect.top));
          }
        }
      }
      if (frames.size > 1) throw new Error("Mixed measurement frames: " + [...frames].join(","));
      const frame = [...frames][0];
      if (frame !== undefined) { if (frame < lastFrame) throw new Error("Old geometry overwrote new frame"); lastFrame = frame; }
    };
    for (const pane of ["result", "ours", "theirs"]) {
      const scroller = document.querySelector('[data-merge-pane="' + pane + '"] .cm-scroller')!;
      for (let step = 0; step < 64; step++) {
        scroller.scrollTop += step < 32 ? 13 : -13;
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        check();
      }
    }
    // Check the stopped state too, without requiring another scroll to refresh it.
    for (let frame = 0; frame < 3; frame++) { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); check(); }
    return { expectedConnections, clippedConnections, endpointErrors };
  });
  expect(checks.expectedConnections).toBeGreaterThan(0);
  expect(checks.clippedConnections).toBeGreaterThan(0);
  expect(checks.endpointErrors.length).toBeGreaterThan(0);
  expect(Math.max(...checks.endpointErrors)).toBeLessThanOrEqual(1);
  await expectContinuous(page);
  await page.getByRole("button", { name: "切换其他标签", exact: true }).click();
  await page.getByRole("button", { name: "切换其他标签", exact: true }).click();
  await expect(page.locator('g[data-merge-fragment]').first()).toBeVisible();
  await page.getByRole("button", { name: "自动换行", exact: true }).click();
  await page.setViewportSize({ width: 1400, height: 700 });
  await expectContinuous(page);
  expect(errors).toEqual([]);
});
