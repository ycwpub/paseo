import config from "./vitest.model-gateway.config";

config.optimizeDeps!.entries = [
  "src/components/schedules/schedule-notification-fields.browser.test.tsx",
];
export default config;
