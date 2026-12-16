import config from "./vitest.model-gateway.config";

// Reuse the browser's native/Expo dependencies without scanning unrelated plugin screens.
config.optimizeDeps!.entries = [
  "src/screens/settings/channels/lark-command-processing-fields.browser.test.tsx",
  "src/screens/settings/channels/lark-task-capabilities.browser.test.tsx",
  "src/screens/settings/channels/lark-group-message-processor-processing-fields.browser.test.tsx",
];
export default config;
