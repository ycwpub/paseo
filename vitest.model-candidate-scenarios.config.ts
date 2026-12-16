import path from "node:path";
import config from "./vitest.config";

config.resolve!.alias = [
  {
    find: /^@getpaseo\/protocol\/(.*)$/,
    replacement: path.resolve(__dirname, "packages/protocol/src/$1"),
  },
  ...(config.resolve!.alias as []),
];
export default config;
