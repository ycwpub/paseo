import { defineConfig } from "vitest/config";
import base from "./vitest.config.js";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    // Load the 45 MB generated protocol validator as Node does in production.
    server: { deps: { external: [/@getpaseo\/protocol/, /packages\/protocol\/dist\//] } },
  },
});
