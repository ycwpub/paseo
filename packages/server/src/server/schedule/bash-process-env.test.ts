import { delimiter } from "node:path";
import { describe, expect, test } from "vitest";
import { buildBashScheduleEnvironment } from "./bash-process-env.js";

describe("buildBashScheduleEnvironment", () => {
  test.each(["PATH", "Path"])("prioritizes the daemon CLI using the existing %s key", (pathKey) => {
    const cliBin = "/Applications/Paseo Test.app/bin";
    const baseEnv = {
      [pathKey]: ["/old-cli/bin", cliBin, "/usr/bin", cliBin].join(delimiter),
      PASEO_HOME: "/custom/paseo-home",
      CUSTOM_VAR: "retained",
    };
    const original = { ...baseEnv };
    const env = buildBashScheduleEnvironment(baseEnv, cliBin);

    expect(env).toEqual({
      ...baseEnv,
      [pathKey]: [cliBin, "/old-cli/bin", "/usr/bin"].join(delimiter),
    });
    expect(baseEnv).toEqual(original);
  });

  test("creates PATH when the daemon environment does not have one", () => {
    expect(buildBashScheduleEnvironment({}, "/bundled/bin")).toEqual({
      PATH: "/bundled/bin",
    });
  });

  test.each([
    ["", `/bundled/bin${delimiter}`],
    [`${delimiter}/usr/bin`, `/bundled/bin${delimiter}${delimiter}/usr/bin`],
    [`/usr/bin${delimiter}`, `/bundled/bin${delimiter}/usr/bin${delimiter}`],
    [
      `/usr/bin${delimiter}${delimiter}/other/bin`,
      `/bundled/bin${delimiter}/usr/bin${delimiter}${delimiter}/other/bin`,
    ],
  ])("preserves current-directory entries in PATH %j", (path, expected) => {
    expect(buildBashScheduleEnvironment({ PATH: path }, "/bundled/bin").PATH).toBe(expected);
  });

  test("keeps the inherited PATH when no daemon CLI is available", () => {
    const baseEnv = { PATH: "/usr/bin", PASEO_HOME: "/custom/paseo-home" };
    expect(buildBashScheduleEnvironment(baseEnv, null)).toEqual(baseEnv);
  });

  test("removes runtime controls while retaining the schedule's external environment", () => {
    const baseEnv = {
      PATH: "/usr/bin",
      PASEO_NODE_ENV: "production",
      PASEO_DESKTOP_MANAGED: "1",
      PASEO_SUPERVISED: "1",
      ELECTRON_RUN_AS_NODE: "1",
      ELECTRON_NO_ATTACH_CONSOLE: "1",
      ESBUILD_BINARY_PATH: "/electron/esbuild",
      PASEO_HOME: "/custom/paseo-home",
      PASEO_CLI: "/bundled/bin/paseo",
      UNSET: undefined,
    };

    expect(buildBashScheduleEnvironment(baseEnv, null)).toEqual({
      PATH: "/usr/bin",
      PASEO_HOME: "/custom/paseo-home",
      PASEO_CLI: "/bundled/bin/paseo",
    });
    expect(baseEnv.ELECTRON_RUN_AS_NODE).toBe("1");
  });
});
