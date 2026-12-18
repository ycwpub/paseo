import gatewayConfig from "./vitest.model-gateway.config";

// Reuse the gateway suite's Expo runtime transform and browser dependency
// allow-list; only narrow the optimized entry point to the aggregator panel.
gatewayConfig.optimizeDeps = {
  ...gatewayConfig.optimizeDeps,
  noDiscovery: true,
  entries: ["src/provider-settings/internal/model-aggregator-panel.browser.test.tsx"],
};

export default gatewayConfig;
