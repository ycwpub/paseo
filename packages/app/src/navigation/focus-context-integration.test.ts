import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

function loadResolver() {
  const module = { exports: {} };
  const resolve = (_context: unknown, moduleName: string, platform: string) => ({
    moduleName,
    platform,
  });
  runInNewContext(readFileSync(new URL("../../metro.config.cjs", import.meta.url), "utf8"), {
    module,
    __dirname: "/app",
    process: { env: {} },
    require: (name: string) => {
      if (name === "path") return path;
      if (name === "expo/metro-config")
        return { getDefaultConfig: () => ({ resolver: { assetExts: [] } }) };
      if (name === "metro-resolver") return { resolve };
      throw new Error(`Unexpected Metro dependency: ${name}`);
    },
  });
  return (
    module.exports as {
      resolver: {
        resolveRequest: (
          context: { originModulePath: string },
          moduleName: string,
          platform: string,
        ) => { moduleName: string; platform: string };
      };
    }
  ).resolver.resolveRequest;
}

describe("feature screen focus context", () => {
  it.each(["web", "ios", "android"])(
    "resolves native navigation hooks to Expo Router's provider on %s",
    (platform) => {
      const resolve = loadResolver();
      const context = { originModulePath: "/app/src/screens/settings-screen.tsx" };
      expect(resolve(context, "@react-navigation/native", platform)).toEqual(
        resolve(context, "expo-router/react-navigation", platform),
      );
    },
  );

  it("preserves unrelated module resolution", () => {
    const resolve = loadResolver();
    expect(resolve({ originModulePath: "/app/src/index.ts" }, "react", "web")).toEqual({
      moduleName: "react",
      platform: "web",
    });
  });
});
