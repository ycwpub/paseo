import { defineConfig } from "vitest/config";
import path from "node:path";
import appConfig from "./vitest.lark-agent-settings.config";

export default defineConfig({
  ...appConfig,
  resolve: {
    ...appConfig.resolve,
    alias: [
      {
        find: /^@getpaseo\/plugin\/client\/host$/,
        replacement: path.resolve(__dirname, "../plugin/src/client/host.ts"),
      },
      {
        find: /^@getpaseo\/plugin\/client\/ui$/,
        replacement: path.resolve(__dirname, "../plugin/src/client/ui.ts"),
      },
      {
        find: /^@getpaseo\/plugin\/client$/,
        replacement: path.resolve(__dirname, "../plugin/src/client/index.ts"),
      },
      {
        find: /^@getpaseo\/plugin$/,
        replacement: path.resolve(__dirname, "../plugin/src/index.ts"),
      },
      ...(Array.isArray(appConfig.resolve?.alias) ? appConfig.resolve.alias : []),
    ],
  },
  cacheDir: "../../.dev/vitest-workbench-tabs-cache",
  optimizeDeps: {
    ...appConfig.optimizeDeps,
    entries: [],
    noDiscovery: true,
    include: [
      ...(appConfig.optimizeDeps?.include ?? []).filter(
        (name) =>
          name !== "expo-router/react-navigation" && name !== "@legendapp/list/react-native",
      ),
      "react",
      "react-dom",
      "react-dom/client",
      "react-native-web",
      "react-native-web/dist/index.js",
      "zod",
      "use-sync-external-store/shim/with-selector",
    ],
  },
  test: {
    ...appConfig.test,
    browser: {
      ...appConfig.test?.browser,
      screenshotDirectory: "../../.dev/workbench-tabs-failure-screenshots",
    },
    include: ["e2e/browser/agent-dock-workbench-tabs.browser.test.tsx"],
  },
});
