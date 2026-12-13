import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/server/src/server/personal-experience/**/*.test.ts"],
    environment: "node",
    fileParallelism: false,
    maxWorkers: 1,
  },
});
