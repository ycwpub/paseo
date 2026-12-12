import { mergeConfig } from "vitest/config";
import config from "./vitest.config";

// Bound identity UI verification independently of the whole browser suite. Preload the
// CJS runtime boundaries so dependency discovery cannot reload an interaction mid-test.
const identityConfig = mergeConfig(config, {
  optimizeDeps: {
    entries: ["src/screens/settings/channels/lark-task-identity.browser.test.tsx"],
    include: [
      "react",
      "react-dom",
      "react-dom/client",
      "react-native-web/dist/index.js",
      "zod",
      "@floating-ui/react-native",
      "@gorhom/portal",
      "react-native-worklets",
      "markdown-it",
      "fast-deep-equal",
      "use-sync-external-store/shim/with-selector",
      "zustand/shallow",
      "fast-deep-equal/es6",
      "zustand",
      "zustand/middleware",
      "expo-constants",
      "mnemonic-id",
      "expo-modules-core",
      "qrcode",
      "zustand/traditional",
      "diff",
      "buffer",
      "zustand/vanilla",
      "expo-router",
      "semver/functions/parse.js",
      "semver/ranges/valid.js",
      "semver/functions/satisfies.js",
      "mdast-util-from-markdown",
      "micromark-extension-gfm-table",
      "mdast-util-gfm-table",
      "micromark-util-decode-string",
      "htmlparser2",
      "expo-image",
      "turndown",
      "turndown-plugin-gfm",
      "expo-file-system",
      "expo-file-system/legacy",
      "expo-sharing",
    ],
  },
});
for (const project of identityConfig.test!.projects! as { test?: { include?: string[] } }[]) {
  if (project.test?.include?.some((pattern) => pattern.includes("browser")))
    project.test.include = ["src/screens/settings/channels/lark-task-identity.browser.test.tsx"];
}
export default identityConfig;
