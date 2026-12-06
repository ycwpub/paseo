import { defineConfig } from "vitest/config";
import taskMessageConfig from "./vitest.lark-task-message.config";

export default defineConfig({
  ...taskMessageConfig,
  optimizeDeps: {
    ...taskMessageConfig.optimizeDeps,
    include: [
      ...(taskMessageConfig.optimizeDeps?.include ?? []),
      "react/compiler-runtime",
      "katex",
    ],
  },
  test: {
    ...taskMessageConfig.test,
    attachmentsDir: "/tmp/paseo-lark-navigation-attachments",
    include: ["e2e/browser/lark-navigation.browser.test.tsx"],
    browser: {
      ...taskMessageConfig.test?.browser,
      screenshotDirectory: "/tmp/paseo-lark-navigation-screenshots",
    },
  },
});
