import { defineConfig } from "vitest/config";
import path from "node:path";
import base from "./vitest.ark-browser.config";

export default defineConfig({
  ...base,
  resolve: {
    ...base.resolve,
    alias: [
      {
        find: /^react-native-svg$/,
        replacement: path.resolve(
          __dirname,
          "../../node_modules/react-native-svg/lib/module/ReactNativeSVG.web.js",
        ),
      },
      ...(Array.isArray(base.resolve?.alias) ? base.resolve.alias : []),
    ],
  },
  test: {
    ...base.test,
    name: "ark-terminal-icons",
    include: ["e2e/verification/ark-terminal-icons.browser.test.tsx"],
    exclude: [],
  },
});
