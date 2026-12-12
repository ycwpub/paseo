import { defineConfig } from "vitest/config";
import larkConfig from "./vitest.lark-group-processor.config";

export default defineConfig({
  ...larkConfig,
  test: { ...larkConfig.test, include: ["e2e/browser/lark-reply-mode.browser.test.tsx"] },
});
