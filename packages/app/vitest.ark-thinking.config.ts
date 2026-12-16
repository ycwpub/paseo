import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";
import base from "./vitest.model-gateway.config";

const entry = "src/composer/agent-controls/ark-thinking.browser.test.tsx";
export default defineConfig({
  ...base,
  optimizeDeps: { ...base.optimizeDeps, noDiscovery: true, entries: [entry] },
  test: {
    ...base.test,
    projects: undefined,
    name: "ark-thinking",
    include: [entry],
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: [{ browser: "chromium" }],
    },
  },
});
