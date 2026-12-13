/* oxlint-disable no-map-spread -- Clone projects without mutating the shared app test configuration. */
import { defineConfig } from "vitest/config";
import base from "../../vitest.config";
import path from "path";
const config = base as Exclude<typeof base, (...args: never[]) => unknown>;
export default defineConfig({
  ...config,
  resolve: {
    ...config.resolve,
    alias: Array.isArray(config.resolve?.alias)
      ? config.resolve.alias.map((entry) =>
          String(entry.find) === String(/^react-native-svg$/)
            ? {
                ...entry,
                replacement: path.resolve(
                  __dirname,
                  "../../../../node_modules/react-native-svg/lib/module/index.js",
                ),
              }
            : entry,
        )
      : config.resolve?.alias,
  },
  optimizeDeps: {
    ...config.optimizeDeps,
    entries: ["src/personal-assistant/workspace.browser.test.tsx"],
  },
  test: {
    ...config.test,
    projects: config.test?.projects?.map((project) => {
      if (typeof project !== "object" || !("test" in project)) return project;
      return {
        ...project,
        test: {
          ...project.test,
          include:
            project.test?.name === "browser"
              ? ["src/personal-assistant/*.browser.test.tsx"]
              : ["src/personal-assistant/*.test.ts"],
        },
      };
    }),
  },
});
