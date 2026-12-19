import { defineConfig } from "vitest/config";
import config from "./vitest.lark-group-processor.config";
import path from "node:path";

export default defineConfig({
  ...config,
  cacheDir: "/tmp/paseo-lark-workbench-vite-cache",
  optimizeDeps: {
    ...config.optimizeDeps,
    include: [
      ...(config.optimizeDeps?.include ?? []),
      "react/compiler-runtime",
      "katex",
      "zustand",
      "zustand/middleware",
      "zod",
      "hoist-non-react-statics",
      "invariant",
      "@egjs/hammerjs",
      "@react-native-async-storage/async-storage",
      "react-native-web > @react-native/normalize-colors",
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
