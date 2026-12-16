import { defineConfig } from "vitest/config";
import config from "./vitest.lark-group-processor.config";
import appConfig from "./vitest.config";
import path from "node:path";

const aliases = config.resolve?.alias;
if (!Array.isArray(aliases)) throw new Error("Expected app aliases");

export default defineConfig({
  ...config,
  resolve: {
    ...config.resolve,
    alias: [
      {
        find: /^react-native-unistyles$/,
        replacement: path.resolve(__dirname, "test-stubs/lark-reminder-unistyles.ts"),
      },
      ...aliases,
    ],
  },
  optimizeDeps: {
    ...config.optimizeDeps,
    include: appConfig.optimizeDeps?.include,
  },
  test: {
    ...config.test,
    include: ["src/screens/settings/channels/lark-reminder.browser.test.tsx"],
  },
});
