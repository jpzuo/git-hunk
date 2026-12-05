import { defineConfig } from "@playwright/test";

// CI 与本地行为必须显式区分，否则会出现「本地绿、CI 红」：
// - reuseExistingServer：本地想复用已开的 dev server；CI 上不存在，必须自己拉起。
// - retries：CI 上给 2 次重试，吸收浏览器/字体/时序抖动。
// - webServer.command：显式绑定 127.0.0.1 与固定端口，与 baseURL 严格对齐
//   （vite.config.ts 里 host 取自 TAURI_DEV_HOST，未设置时为 false，监听地址
//   可能与 URL 探测目标不一致，所以这里必须显式传 --host）。
const isCI = !!process.env.CI;

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.pw.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: isCI ? 2 : 0,
  workers: isCI ? 2 : undefined,
  forbidOnly: isCI,
  reporter: isCI
    ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : [["list"]],
  use: {
    baseURL: "http://127.0.0.1:1420",
    viewport: { width: 1600, height: 1000 },
    headless: true,
    trace: "on-first-retry",
    video: "off",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "pnpm dev --host 127.0.0.1 --port 1420 --strictPort",
    url: "http://127.0.0.1:1420",
    reuseExistingServer: !isCI,
    timeout: 120_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
