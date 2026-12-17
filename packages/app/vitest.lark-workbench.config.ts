import { defineConfig } from "vitest/config";
import config from "./vitest.lark-group-processor.config";
import path from "node:path";

export default defineConfig({
  ...config,
  optimizeDeps: {
    ...config.optimizeDeps,
    include: [
      ...(config.optimizeDeps?.include ?? []),
      "zustand",
      "zustand/middleware",
      "zod",
      "hoist-non-react-statics",
      "invariant",
      "@egjs/hammerjs",
      "@react-native-async-storage/async-storage",
    ],
  },
  resolve: {
    ...config.resolve,
    alias: [
      {
        find: "@/plugins/text-assist",
        replacement: path.resolve(__dirname, "test-stubs/lark-workbench-text-assist.tsx"),
      },
      ...(Array.isArray(config.resolve?.alias) ? config.resolve.alias : []),
    ],
  },
  test: { ...config.test, include: ["e2e/browser/lark-workbench.browser.test.tsx"] },
});
