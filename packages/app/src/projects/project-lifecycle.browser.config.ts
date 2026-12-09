import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";
import path from "node:path";
import base from "../../vitest.config";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    projects: undefined,
    include: ["src/projects/project-lifecycle.browser.test.tsx"],
    setupFiles: [path.resolve(__dirname, "../../vitest.setup.ts")],
    maxWorkers: 1,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
