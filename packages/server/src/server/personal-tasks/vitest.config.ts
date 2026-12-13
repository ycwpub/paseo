import path from "node:path";
import { defineConfig, mergeConfig } from "vitest/config";
import serverConfig from "../../../vitest.config.js";

export default mergeConfig(
  serverConfig,
  defineConfig({
    resolve: {
      alias: {
        "@getpaseo/protocol/personal-tasks": path.resolve(
          __dirname,
          "../../../../protocol/src/personal-tasks.ts",
        ),
      },
    },
  }),
);
