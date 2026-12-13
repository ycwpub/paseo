import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@getpaseo/protocol/knowledge-archive": fileURLToPath(
        new URL("../../../../protocol/src/knowledge-archive.ts", import.meta.url),
      ),
    },
  },
  test: { environment: "node", maxWorkers: 1, fileParallelism: false },
});
