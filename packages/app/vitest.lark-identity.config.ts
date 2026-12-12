import { mergeConfig } from "vitest/config";
import config from "./vitest.config";

// Bound identity UI verification independently of the whole browser suite. Preload the
// CJS runtime boundaries so dependency discovery cannot reload an interaction mid-test.
export default mergeConfig(config, {
  optimizeDeps: {
    entries: [],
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
    ],
  },
});
