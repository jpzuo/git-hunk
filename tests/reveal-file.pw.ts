import { expect, test } from "@playwright/test";

test("tab reveal passes the full nested file path and reports native failures", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/tests/fixtures/app.html?reveal");
  await page.getByText("目录 #1", { exact: true }).click();
  await page.getByText("测试 文件.txt", { exact: true }).click();
  const tab = page.locator("[data-tab-id]").filter({ hasText: "测试 文件.txt" });
  await tab.click({ button: "right" });
  await page.getByRole("button", { name: "在文件管理器中显示", exact: true }).click();
  const revealCalls = () => page.evaluate(() => (window as unknown as { __fixture: { calls: { command: string; args: Record<string, unknown> }[] } }).__fixture.calls.filter(call => call.command === "system_reveal_in_explorer"));
  await expect.poll(revealCalls).toHaveLength(1);
  expect((await revealCalls())[0].args).toEqual({ path: "/fixture/repo/目录 #1/测试 文件.txt" });
  await tab.click({ button: "right" });
  await page.getByRole("button", { name: "在文件管理器中显示", exact: true }).click();
  await expect(page.getByText("无法在文件管理器中显示文件：文件不存在", { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
