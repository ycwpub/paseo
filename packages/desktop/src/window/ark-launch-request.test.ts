import { describe, expect, it } from "vitest";
import { isInternalArkLaunchRequest } from "./ark-launch-request";

const launchOptions = [
  "--paseo-home",
  "/fixture/home",
  "--connection",
  "fixture",
  "--agent",
  "codex",
  "--",
  "--version",
];

describe("internal Ark launch requests", () => {
  it("recognizes switches hoisted by Chromium before the script and positional values", () => {
    expect(
      isInternalArkLaunchRequest([
        "/Electron",
        "--enable-logging=stderr",
        "--paseo-home",
        "--connection",
        "--agent",
        "--allow-file-access-from-files",
        "/isolation/secondary.cjs",
        "/repo/packages/server/dist/server/server/ark/ark-launcher.js",
        "/fixture/home",
        "ark-fixture",
        "codex",
        "--",
        "--version",
      ]),
    ).toBe(true);
  });

  it.each([
    [
      "/Applications/Paseo.app/Contents/Frameworks/Paseo Helper (Plugin).app/Contents/MacOS/Paseo Helper (Plugin)",
      "/Applications/Paseo.app/Contents/Resources/server/server/ark/ark-launcher.js",
    ],
    [
      "/electron",
      "/desktop",
      "--import",
      "/tsx/loader.mjs",
      "/repo/packages/server/src/server/ark/ark-launcher.ts",
    ],
    ["C:\\Paseo.exe", "C:\\resources\\server\\server\\ark\\ark-launcher.js"],
  ])("recognizes compiled and source launcher arguments: %s", (...prefix) => {
    expect(isInternalArkLaunchRequest([...prefix, ...launchOptions])).toBe(true);
  });

  it.each([
    ["/Paseo", "/project"],
    ["/Paseo", "--new-window"],
    ["/Paseo", "paseo://agent/fixture"],
    ["/Paseo", "/foreign/ark-launcher.js", ...launchOptions],
    ["/Paseo", "/server/ark/ark-launcher.js", "--open-project", "/project"],
    ["/Paseo", "/server/ark/ark-launcher.js", "--", ...launchOptions],
  ])("preserves unrelated desktop requests: %s", (...argv) => {
    expect(isInternalArkLaunchRequest(argv)).toBe(false);
  });
});
