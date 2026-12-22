import { defineConfig } from "@playwright/test";
import { randomUUID } from "node:crypto";
process.env.REVIEW_FIXTURE ??= randomUUID();
export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.e2e.ts",
  workers: 1,
  retries: 0,
  timeout: 150000,
  expect: { timeout: 15000 },
  reporter: "list",
  use: {
    actionTimeout: 15000,
    baseURL: "http://127.0.0.1:4173",
    channel: process.env.BROWSER_CHANNEL || "chrome",
    viewport: { width: 1440, height: 900 },
    trace: "off",
    screenshot: "off",
    video: "off",
  },
  webServer: [
    {
      command: "node frontend/tests/fixture.mjs",
      cwd: "..",
      url: "http://127.0.0.1:3000/health/ready",
      timeout: 90000,
      reuseExistingServer: false,
      stdout: "ignore",
    },
    {
      command:
        "node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4173",
      url: "http://127.0.0.1:4173",
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
});
