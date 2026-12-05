import { defineConfig } from "vitest/config";
import larkConfig from "./vitest.lark-group-processor.config";
import appConfig from "./vitest.config";

export default defineConfig({
  ...larkConfig,
  resolve: appConfig.resolve,
  optimizeDeps: {
    ...larkConfig.optimizeDeps,
    include: appConfig.optimizeDeps?.include,
  },
  test: {
    ...larkConfig.test,
    include: ["e2e/browser/lark-agent-settings.browser.test.tsx"],
  },
});
