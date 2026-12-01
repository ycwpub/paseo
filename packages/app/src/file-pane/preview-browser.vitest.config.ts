import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";
import base from "../../vitest.config";

// The Playwright headless shell omits PDF plugins; full Chromium includes the real viewer.
export default defineConfig({
  ...base,
  optimizeDeps: { ...base.optimizeDeps, noDiscovery: true },
  test: {
    ...base.test,
    projects: [
      {
        extends: true,
        test: {
          name: "browser",
          fileParallelism: false,
          include: [
            "src/file-pane/document-preview.browser.test.tsx",
            "src/file-pane/html-selection-feedback.browser.test.tsx",
          ],
          browser: {
            enabled: true,
            provider: playwright({ launchOptions: { channel: "chromium" } }),
            headless: true,
            instances: [{ browser: "chromium" }],
            screenshotDirectory: "/tmp/paseo-preview-evidence-20261201/browser",
          },
        },
      },
    ],
  },
});
