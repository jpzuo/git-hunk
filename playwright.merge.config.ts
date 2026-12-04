import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.pw.ts",
  use: { baseURL: "http://127.0.0.1:1420", viewport: { width: 1600, height: 1000 }, headless: true },
  webServer: { command: "pnpm dev --host 127.0.0.1", url: "http://127.0.0.1:1420", reuseExistingServer: true },
});
