import { defineConfig, devices } from "@playwright/test";

// Run against an already-started checkout sandbox; never start or restart a daemon.
export default defineConfig({
  testDir: "./e2e/browser",
  testMatch: "agent-dock-workbench.live.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.PASEO_WORKBENCH_URL,
    actionTimeout: 15_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
