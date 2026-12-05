import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";
import appConfig from "./vitest.config";
import path from "node:path";

const aliases = appConfig.resolve?.alias;
if (!Array.isArray(aliases)) throw new Error("Expected app aliases");

export default defineConfig({
  ...appConfig,
  esbuild: { jsx: "automatic" },
  optimizeDeps: {
    ...appConfig.optimizeDeps,
    include: ["react/jsx-runtime", "react/jsx-dev-runtime"],
  },
  resolve: {
    ...appConfig.resolve,
    alias: [
      {
        find: /^react-native-unistyles$/,
        replacement: path.resolve(__dirname, "test-stubs/lark-group-processor-unistyles.ts"),
      },
      ...aliases,
    ],
  },
  test: {
    ...appConfig.test,
    projects: undefined,
    setupFiles: [],
    globalSetup: [],
    attachmentsDir: "/tmp/paseo-lark-task-message-attachments",
    include: ["e2e/browser/lark-task-message-content.browser.test.tsx"],
    exclude: [],
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: [{ browser: "chromium" }],
      screenshotDirectory: "/tmp/paseo-lark-task-message-screenshots",
    },
  },
});
