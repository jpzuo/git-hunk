import { expect, test } from "@playwright/test";

test("外观设置可切到暖纸亮色，刷新后保持，并能跟随系统实时切换", async ({ page }) => {
  await page.goto("/tests/fixtures/app.html");

  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  await page.getByRole("button", { name: "外观", exact: true }).click();
  await page.getByRole("radio", { name: /亮色/ }).check();

  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  const light = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const dialog = document.querySelector('[role="dialog"]')!;
    return {
      stored: localStorage.getItem("git-hunk.theme"),
      canvas: root.getPropertyValue("--color-vsc-canvas").trim(),
      editor: root.getPropertyValue("--color-vsc-editor").trim(),
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      bodyColor: getComputedStyle(document.body).color,
      dialogBackground: getComputedStyle(dialog).backgroundColor,
      dialogShadow: getComputedStyle(dialog).boxShadow,
    };
  });
  expect(light).toMatchObject({
    stored: "light",
    canvas: "#e9e1d2",
    editor: "#faf5ec",
    bodyBackground: "rgb(233, 225, 210)",
    bodyColor: "rgb(57, 50, 42)",
    dialogBackground: "rgb(244, 238, 227)",
  });
  expect(light.dialogShadow).toContain("rgba(72, 56, 36, 0.2)");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(233, 225, 210)");

  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  await page.getByRole("button", { name: "外观", exact: true }).click();
  await page.getByRole("radio", { name: /跟随系统/ }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(233, 225, 210)");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});
