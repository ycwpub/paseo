import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";
import path from "path";
import base from "./vitest.config";

// Do not scan unrelated app/plugin entry points for this isolated component suite.
export default defineConfig({
  ...base,
  optimizeDeps: { ...base.optimizeDeps, entries: [] },
  test: {
    ...base.test,
    projects: undefined,
    name: "ark-browser",
    include: ["src/provider-settings/internal/ark-connection-sheet.browser.test.tsx"],
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: [{ browser: "chromium" }],
    },
    globalSetup: path.resolve(__dirname, "src/runtime/websocket-test-global-setup.ts"),
  },
});
