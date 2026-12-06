import { describe, expect, it } from "vitest";
import { createLarkCliAuthenticationEnvironment } from "./lark-cli-auth-environment.js";

describe("host Lark CLI identity", () => {
  it("preserves the runtime environment without changing the injected source", () => {
    const source = {
      PATH: "/usr/bin",
      HOME: "/host",
      HTTPS_PROXY: "http://proxy:8080",
      BYTEDCLI_PROFILE: "personal",
      LARKSUITE_CLI_APP_ID: "project-app",
      LARKSUITE_CLI_USER_ACCESS_TOKEN: "project-token",
    };
    expect(createLarkCliAuthenticationEnvironment(source)).toEqual({
      PATH: "/usr/bin",
      HOME: "/host",
      HTTPS_PROXY: "http://proxy:8080",
      BYTEDCLI_PROFILE: "personal",
      BYTEDCLI_NO_AUTO_UPGRADE: "1",
    });
    expect(source.LARKSUITE_CLI_USER_ACCESS_TOKEN).toBe("project-token");
  });
});
