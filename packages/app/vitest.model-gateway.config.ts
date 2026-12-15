import config from "./vitest.config";
import { build } from "esbuild";

// The inherited Expo boundary matcher misses browser requests carrying a version query.
config.plugins = [
  ...(config.plugins ?? []),
  {
    name: "model-gateway-expo-runtime",
    async transform(_source, id) {
      const file = id.split("?")[0];
      if (!file.endsWith("/expo/src/winter/runtime.ts")) return;
      const result = await build({
        entryPoints: [file],
        bundle: true,
        format: "esm",
        platform: "neutral",
        define: { __DEV__: "false" },
        write: false,
      });
      return { code: result.outputFiles[0].text, map: null };
    },
  },
];

// Keep this focused suite's dependency scan within its own entry points. Unrelated plugin
// screens need exports that are deliberately absent from the shared browser stubs.
config.optimizeDeps = {
  ...config.optimizeDeps,
  noDiscovery: true,
  entries: [
    "src/provider-settings/internal/model-gateway.browser.test.tsx",
    "src/provider-settings/internal/model-management.browser.test.tsx",
  ],
  include: [
    ...(config.optimizeDeps?.include ?? []),
    "react",
    "react-dom",
    "react-dom/client",
    "zod",
    "react-native-web/dist/index.js",
    "react-native-web > @react-native/normalize-colors",
    "inline-style-prefixer/lib/plugins/crossFade",
    "inline-style-prefixer/lib/plugins/imageSet",
    "inline-style-prefixer/lib/plugins/logical",
    "inline-style-prefixer/lib/plugins/position",
    "inline-style-prefixer/lib/plugins/sizing",
    "inline-style-prefixer/lib/plugins/transition",
    "inline-style-prefixer/lib/createPrefixer",
    "postcss-value-parser",
    "styleq",
    "styleq/transform-localize-style",
    "fbjs/lib/invariant",
    "fbjs/lib/warning",
    "nullthrows",
    "memoize-one",
    "@react-native/assets-registry/registry",
    "@gorhom/portal",
    "@floating-ui/react-native",
    "zustand",
    "zustand/shallow",
    "zustand/vanilla",
    "zustand/middleware",
    "fast-deep-equal",
    "fast-deep-equal/es6",
    "use-sync-external-store/shim/with-selector",
    "markdown-it",
    "mnemonic-id",
    "diff",
    "expo-constants",
    "expo-router",
    "expo-modules-core",
    "buffer",
    "react-native-worklets",
    "semver/functions/parse.js",
    "semver/ranges/valid.js",
    "semver/functions/satisfies.js",
    "mdast-util-from-markdown",
    "micromark-extension-gfm-table",
    "mdast-util-gfm-table",
    "micromark-util-decode-string",
    "htmlparser2",
    "turndown",
    "turndown-plugin-gfm",
  ],
};
export default config;
