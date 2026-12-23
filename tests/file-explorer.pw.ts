import { expect, test, type Page } from "@playwright/test";

const callsFor = (page: Page, command: string) =>
  page.evaluate(
    (name) =>
      (window as unknown as { __fixture: { calls: { command: string; args: Record<string, unknown> }[] } }).__fixture.calls.filter(
        (call) => call.command === name,
      ),
    command,
  );

test("the explorer exposes VS Code style create, rename and delete actions", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/fixtures/app.html?explorer");
  const panel = page.locator('[data-panel="explorer"]');
  await expect(panel).toBeVisible();

  // 1. 标题栏"新建文件"→ 内联输入框 → Enter 提交
  await panel.getByRole("button", { name: "新建文件…" }).click();
  const input = panel.getByRole("textbox", { name: "新建文件名称" });
  await expect(input).toBeVisible();
  await input.fill("created.ts");
  await input.press("Enter");
  await expect.poll(async () => (await callsFor(page, "repo_fs_create_file")).length).toBe(1);
  expect((await callsFor(page, "repo_fs_create_file"))[0].args).toEqual({ workspace: "/fixture/repo", path: "created.ts" });
  await expect(panel.getByText("created.ts", { exact: true })).toBeVisible();

  // 2. 文件夹右键 → "在此文件夹中新建文件…"落在该目录内
  await panel.getByText("src", { exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "在此文件夹中新建文件…", exact: true }).click();
  const nested = panel.getByRole("textbox", { name: "新建文件名称" });
  await nested.fill("nested.ts");
  await nested.press("Enter");
  await expect.poll(async () => (await callsFor(page, "repo_fs_create_file")).length).toBe(2);
  expect((await callsFor(page, "repo_fs_create_file"))[1].args.path).toBe("src/nested.ts");

  // 3. 空白处右键菜单包含新建与全部折叠
  // 行的容器是唯一可滚动的 division；列表底部的空白区域属于"空白处"。
  const list = panel.locator("div.overflow-y-auto");
  const box = (await list.boundingBox())!;
  await list.click({ button: "right", position: { x: 40, y: box.height - 10 } });
  await expect(page.getByRole("menuitem", { name: "新建文件…" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "全部折叠" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.click(900, 500);

  // 4. F2 重命名
  await panel.getByText("README.md", { exact: true }).click();
  await page.keyboard.press("F2");
  const rename = panel.getByRole("textbox", { name: "重命名" });
  await expect(rename).toBeVisible();
  await rename.fill("GUIDE.md");
  await rename.press("Enter");
  await expect.poll(async () => (await callsFor(page, "repo_fs_rename")).length).toBe(1);
  expect((await callsFor(page, "repo_fs_rename"))[0].args).toEqual({
    workspace: "/fixture/repo",
    path: "README.md",
    newName: "GUIDE.md",
  });

  // 5. Delete 删除（移入回收站，可从回收站恢复，无需确认）
  await panel.getByText("GUIDE.md", { exact: true }).click();
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await callsFor(page, "repo_fs_delete")).length).toBe(1);
  expect((await callsFor(page, "repo_fs_delete"))[0].args).toEqual({
    workspace: "/fixture/repo",
    paths: ["GUIDE.md"],
    permanent: false,
  });
  await expect(panel.getByText("GUIDE.md", { exact: true })).toHaveCount(0);

  expect(errors).toEqual([]);
});

test("a declined permanent delete request keeps the file", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?explorer&decline");
  const panel = page.locator('[data-panel="explorer"]');
  await panel.getByText("file.ts", { exact: true }).click();
  await page.keyboard.press("Shift+Delete");
  await page.waitForTimeout(300);
  expect(await callsFor(page, "repo_fs_delete")).toHaveLength(0);
  await expect(panel.getByText("file.ts", { exact: true })).toBeVisible();
});

test("copy then paste moves through the explorer clipboard", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?explorer");
  const panel = page.locator('[data-panel="explorer"]');
  await panel.getByText("file.ts", { exact: true }).click();
  await page.keyboard.press("Control+c");
  await panel.getByText("src", { exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: /粘贴/ }).click();
  await expect.poll(async () => (await callsFor(page, "repo_fs_copy")).length).toBe(1);
  expect((await callsFor(page, "repo_fs_copy"))[0].args).toEqual({
    workspace: "/fixture/repo",
    sources: ["rel:file.ts"],
    destDir: "src",
    onConflict: "rename",
  });
});

test("copy then paste into the blank explorer area targets the workspace root", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?explorer");
  const panel = page.locator('[data-panel="explorer"]');
  await panel.getByText("src", { exact: true }).click();
  await panel.getByText("main.rs", { exact: true }).click();
  await page.keyboard.press("Control+c");

  const list = panel.locator("div.overflow-y-auto");
  const box = (await list.boundingBox())!;
  await list.click({ position: { x: 40, y: box.height - 10 } });
  await page.keyboard.press("Control+v");

  await expect.poll(async () => (await callsFor(page, "repo_fs_copy")).length).toBe(1);
  expect((await callsFor(page, "repo_fs_copy"))[0].args).toEqual({
    workspace: "/fixture/repo",
    sources: ["rel:src/main.rs"],
    destDir: "",
    onConflict: "rename",
  });
});

test("system clipboard paste into the blank explorer area targets the workspace root", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?explorer&external-clipboard");
  const panel = page.locator('[data-panel="explorer"]');
  await panel.getByText("src", { exact: true }).click();
  await panel.getByText("main.rs", { exact: true }).click();

  const list = panel.locator("div.overflow-y-auto");
  const box = (await list.boundingBox())!;
  await list.click({ position: { x: 40, y: box.height - 10 } });
  await page.keyboard.press("Control+v");

  await expect.poll(async () => (await callsFor(page, "repo_fs_import")).length).toBe(1);
  expect((await callsFor(page, "repo_fs_import"))[0].args).toMatchObject({
    workspace: "/fixture/repo",
    paths: ["abs:C:\\incoming\\copied.txt"],
    destDir: "",
    mode: "copy",
    onConflict: "rename",
  });
});

test("cut then paste moves the entry into the selected folder", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?explorer");
  const panel = page.locator('[data-panel="explorer"]');
  await panel.getByText("file.ts", { exact: true }).click();
  await page.keyboard.press("Control+x");
  await panel.getByText("src", { exact: true }).click();
  await page.keyboard.press("Control+v");
  await expect.poll(async () => (await callsFor(page, "repo_fs_move")).length).toBe(1);
  expect((await callsFor(page, "repo_fs_move"))[0].args).toEqual({
    workspace: "/fixture/repo",
    sources: ["rel:file.ts"],
    destDir: "src",
    onConflict: "rename",
  });
});

test("dragging an entry onto a folder moves it", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?explorer");
  const panel = page.locator('[data-panel="explorer"]');
  await panel.getByText("file.ts", { exact: true }).dragTo(panel.getByText("src", { exact: true }));
  await expect.poll(async () => (await callsFor(page, "repo_fs_move")).length).toBe(1);
  expect((await callsFor(page, "repo_fs_move"))[0].args).toEqual({
    workspace: "/fixture/repo",
    sources: ["rel:file.ts"],
    destDir: "src",
    onConflict: "rename",
  });
});

test("a cut entry is dimmed until it is pasted", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?explorer");
  const panel = page.locator('[data-panel="explorer"]');
  const file = panel.getByText("file.ts", { exact: true });
  await file.click();
  await page.keyboard.press("Control+x");
  await expect(file).toHaveClass(/opacity-50/);
  // 原地粘贴是空操作：不改动文件，也不调用移动命令。
  await page.keyboard.press("Control+v");
  await page.waitForTimeout(300);
  expect(await callsFor(page, "repo_fs_move")).toHaveLength(0);
});

test("dragging a folder into its own subtree is rejected", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html?explorer");
  const panel = page.locator('[data-panel="explorer"]');
  await panel.getByText("src", { exact: true }).click();
  await expect(panel.getByText("main.rs", { exact: true })).toBeVisible();
  await panel.getByText("src", { exact: true }).dragTo(panel.getByText("main.rs", { exact: true }));
  await page.waitForTimeout(300);
  expect(await callsFor(page, "repo_fs_move")).toHaveLength(0);
});
