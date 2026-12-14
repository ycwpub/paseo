import { build } from "esbuild";
import config from "./vitest.config";

// Limit dependency discovery to this screen: Expo's route barrel otherwise pulls
// every screen into Vite before Vitest can apply the screen's mocks.
export default {
  ...config,
  plugins: [
    ...config.plugins!,
    {
      name: "bundle-lark-scan-react-native-web",
      async transform(_source: string, id: string) {
        const file = id.split("?")[0]!;
        if (!file.endsWith("/test-stubs/react-native.mjs")) return;
        // Bundle the real web controls and their CJS dependencies at the existing
        // native test boundary, keeping React shared with the test renderer.
        const result = await build({
          entryPoints: [file],
          bundle: true,
          format: "esm",
          platform: "browser",
          external: ["react", "react-dom", "react-dom/*"],
          define: { "process.env.NODE_ENV": '"test"' },
          write: false,
        });
        return { code: result.outputFiles[0]!.text, map: null };
      },
    },
  ],
  optimizeDeps: {
    ...config.optimizeDeps,
    noDiscovery: true,
    entries: [],
    include: [
      "react",
      "react-dom",
      "react-dom/client",
      "react/jsx-runtime",
      "react/compiler-runtime",
      "react/jsx-dev-runtime",
      "zod",
      "@tanstack/react-query",
      "zustand",
      "zustand/shallow",
      "mnemonic-id",
      "react-i18next",
      "i18next",
      "void-elements",
      "html-parse-stringify",
      "use-sync-external-store",
      "use-sync-external-store/shim",
      "use-sync-external-store/shim/with-selector",
    ],
  },
};
