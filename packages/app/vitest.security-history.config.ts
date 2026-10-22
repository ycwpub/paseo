import { defineConfig } from "vitest/config";
import config from "./vitest.config";

const browserProject = config.test?.projects?.find(
  (project) => typeof project === "object" && "test" in project && project.test?.name === "browser",
);
if (!browserProject || typeof browserProject !== "object" || !("test" in browserProject)) {
  throw new Error("Shared Vitest browser project is missing");
}

export default defineConfig({
  ...config,
  test: {
    ...config.test,
    exclude: ["**/node_modules/**", "**/dist/**"],
    projects: [
      {
        ...browserProject,
        test: {
          ...browserProject.test,
          name: "security-history-browser",
          include: ["e2e/security-request-history/*.browser.test.tsx"],
          exclude: ["**/node_modules/**", "**/dist/**"],
        },
      },
    ],
  },
  optimizeDeps: {
    ...config.optimizeDeps,
    // Host adapters are mocked. Do not discover their native Expo dependencies;
    // prebundle only the packages exercised by these browser integration checks.
    noDiscovery: true,
    include: [
      ...(config.optimizeDeps?.include ?? []),
      "react",
      "react-dom",
      "react-dom/client",
      "@testing-library/react",
      "@tanstack/react-query",
      "react-native",
      "@floating-ui/react-native",
    ],
    exclude: [...(config.optimizeDeps?.exclude ?? []), "expo-router", "react-native-screens"],
  },
});
