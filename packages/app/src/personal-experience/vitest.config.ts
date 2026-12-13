import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["packages/app/src/personal-experience/**/*.test.{ts,tsx}"],
    environment: "jsdom",
    setupFiles: ["packages/app/src/personal-experience/ui-test-setup.tsx"],
    maxWorkers: 1,
  },
  resolve: { alias: { "react-native": "react-native-web" } },
  esbuild: { jsx: "automatic" },
});
