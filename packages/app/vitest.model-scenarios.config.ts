import path from "node:path";
import config from "./vitest.model-gateway.config";

config.optimizeDeps!.entries = ["src/model-scenarios/model-scenarios.browser.test.tsx"];
config.resolve!.alias = [
  {
    find: /^@getpaseo\/protocol\/(.*)$/,
    replacement: path.resolve(__dirname, "../protocol/src/$1"),
  },
  ...(config.resolve!.alias as []),
];
export default config;
