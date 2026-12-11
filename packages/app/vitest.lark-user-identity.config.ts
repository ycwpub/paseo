import { defineConfig } from "vitest/config";
import config from "./vitest.lark-group-processor.config";
import appConfig from "./vitest.config";
export default defineConfig({
  ...config,
  resolve: appConfig.resolve,
  optimizeDeps: { ...config.optimizeDeps, include: appConfig.optimizeDeps?.include },
  test: {
    ...config.test,
    include: ["src/screens/settings/channels/lark-user-identity.browser.test.tsx"],
  },
});
