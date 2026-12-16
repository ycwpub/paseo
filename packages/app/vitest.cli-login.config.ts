import config from "./vitest.model-gateway.config";

config.optimizeDeps = {
  ...config.optimizeDeps,
  entries: ["src/screens/settings/tools/cli-login-profiles.browser.test.tsx"],
};
export default config;
