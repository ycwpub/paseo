import { defineConfig } from "vitest/config";
import larkConfig from "./vitest.lark-agent-settings.config";

export default defineConfig({
  ...larkConfig,
  optimizeDeps: {
    ...larkConfig.optimizeDeps,
    include: [
      ...(larkConfig.optimizeDeps?.include ?? []),
      "react",
      "react-dom",
      "react-dom/client",
      "react-native-web/dist/index.js",
      "@getpaseo/highlight",
    ],
  },
  test: {
    ...larkConfig.test,
    include: ["e2e/browser/lark-progress-messages.browser.test.tsx"],
  },
});
