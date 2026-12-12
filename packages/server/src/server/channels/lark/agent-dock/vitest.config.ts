import path from "node:path";
import { defineConfig } from "vitest/config";
const root = path.resolve(__dirname, "../../../../../../..");
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@getpaseo\/protocol\/(.*)$/,
        replacement: path.join(root, "packages/protocol/dist/$1.js"),
      },
    ],
  },
  test: { environment: "node", pool: "forks", fileParallelism: false, testTimeout: 30000 },
});
