import path from "node:path";
import { defineConfig, mergeConfig } from "vitest/config";
import serverConfig from "../../../vitest.config.js";

export default mergeConfig(
  serverConfig,
  defineConfig({
    resolve: {
      alias: {
        "@getpaseo/protocol/connector-runtime": path.resolve(
          __dirname,
          "../../../../protocol/src/connector-runtime.ts",
        ),
        "@getpaseo/protocol/personal-inbox": path.resolve(
          __dirname,
          "../../../../protocol/src/personal-inbox.ts",
        ),
      },
    },
    test: {
      include: ["packages/server/src/server/connector-runtime/*.test.ts"],
      maxWorkers: 1,
    },
  }),
);
