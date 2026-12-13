import path from "node:path";
import { defineConfig, mergeConfig } from "vitest/config";
import serverConfig from "../../../vitest.config.js";

export default mergeConfig(
  serverConfig,
  defineConfig({
    resolve: {
      alias: [
        {
          find: "@getpaseo/protocol/network-tunnel",
          replacement: path.resolve(__dirname, "../../../../protocol/src/network-tunnel/index.ts"),
        },
        {
          find: "@getpaseo/client/node",
          replacement: path.resolve(__dirname, "../../../../client/src/node/index.ts"),
        },
        {
          find: /^@getpaseo\/client$/,
          replacement: path.resolve(__dirname, "../../../../client/src/index.ts"),
        },
        {
          find: /^@getpaseo\/protocol\/(.*)$/,
          replacement: path.resolve(__dirname, "../../../../protocol/src/$1.ts"),
        },
      ],
    },
  }),
);
