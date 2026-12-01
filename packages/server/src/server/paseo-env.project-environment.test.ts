import { describe, expect, test } from "vitest";
import { buildSelfNodeCommand } from "./paseo-env.js";

describe("Project runner environment", () => {
  test("builds self node commands from the selected environment without inheriting daemon variables", () => {
    const selectedEnv = {
      ELECTRON_RUN_AS_NODE: "0",
      PASEO_NODE_ENV: "production",
      PATH: "/selected/bin",
      BYTEDCLI_PROFILE: "selected-project",
      PASEO_PROJECT_PROXY_PORT: "12345",
    };
    const command = buildSelfNodeCommand(["runner.mjs"], undefined, selectedEnv);

    expect(Object.keys(command.env).sort()).toEqual([
      "BYTEDCLI_PROFILE",
      "ELECTRON_RUN_AS_NODE",
      "PASEO_PROJECT_PROXY_PORT",
      "PATH",
    ]);
    expect(command.env.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(command.env.PATH).toBe("/selected/bin");
    expect(command.env.BYTEDCLI_PROFILE).toBe("selected-project");
    expect(command.env.PASEO_PROJECT_PROXY_PORT).toBe("12345");
    expect(selectedEnv.ELECTRON_RUN_AS_NODE).toBe("0");
  });
});
