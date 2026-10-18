import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");

describe("native app bootstrap polyfills", () => {
  it("installs navigator before Expo Router loads native routes", () => {
    const navigatorImport = source.indexOf('from "./src/polyfills/navigator"');
    const navigatorCall = source.indexOf("polyfillNavigator();");
    const expoRouterImport = source.indexOf('import "expo-router/entry";');

    expect(navigatorImport).toBeGreaterThanOrEqual(0);
    expect(navigatorCall).toBeGreaterThan(navigatorImport);
    expect(expoRouterImport).toBeGreaterThan(navigatorCall);
  });
});
