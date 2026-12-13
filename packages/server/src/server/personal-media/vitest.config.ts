import path from "node:path";
import { defineConfig, mergeConfig } from "vitest/config";
import serverConfig from "../../../vitest.config.js";

export default mergeConfig(
  serverConfig,
  defineConfig({
    resolve: {
      alias: {
        "@getpaseo/protocol/personal-media": path.resolve(
          __dirname,
          "../../../../protocol/src/personal-media.ts",
        ),
      },
    },
    test: {
      include: ["packages/server/src/server/personal-media/*.test.ts"],
      maxWorkers: 1,
    },
  }),
);
