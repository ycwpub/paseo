import { defineConfig } from "vitest/config";
import larkConfig from "./vitest.lark-agent-settings.config";

export default defineConfig({
  ...larkConfig,
  test: {
    ...larkConfig.test,
    include: ["e2e/browser/lark-bot-evaluation.browser.test.tsx"],
  },
});
