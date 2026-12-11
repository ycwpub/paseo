import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";
import appConfig from "./vitest.config";

export default defineConfig({
  ...appConfig,
  optimizeDeps: {
    ...appConfig.optimizeDeps,
    entries: [
      "src/screens/settings/channels/wecom-onboarding.browser.test.tsx",
      "src/screens/settings/channels/wecom-management.browser.test.tsx",
    ],
    include: [
      ...(appConfig.optimizeDeps?.include ?? []).filter(
        (entry) => entry !== "expo-router/react-navigation",
      ),
      "react",
      "react-dom",
      "react-dom/client",
      "react-native-web",
      "react-native-web > @react-native/normalize-colors",
    ],
  },
  test: {
    ...appConfig.test,
    projects: undefined,
    setupFiles: [],
    globalSetup: [],
    include: [
      "src/screens/settings/channels/wecom-onboarding.browser.test.tsx",
      "src/screens/settings/channels/wecom-management.browser.test.tsx",
    ],
    exclude: [],
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: [{ browser: "chromium" }],
    },
  },
});
