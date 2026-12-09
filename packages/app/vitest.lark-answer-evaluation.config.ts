import { defineConfig } from "vitest/config";
import config from "./vitest.lark-task-message.config";

export default defineConfig({
  ...config,
  cacheDir: "/tmp/paseo-lark-answer-evaluation-vite-cache",
  optimizeDeps: {
    ...config.optimizeDeps,
    entries: [],
    include: [
      ...(config.optimizeDeps?.include ?? []),
      "react/compiler-runtime",
      "katex",
      "react-native-web > @react-native/normalize-colors",
      "hoist-non-react-statics",
      "invariant",
      "react-is",
    ],
  },
  test: {
    ...config.test,
    include: ["src/screens/settings/channels/lark-answer-evaluation-section.browser.test.tsx"],
    attachmentsDir: "/tmp/paseo-answer-feedback-attachments",
    browser: {
      ...config.test?.browser,
      screenshotDirectory: "/tmp/paseo-answer-feedback-screenshots",
    },
  },
});
