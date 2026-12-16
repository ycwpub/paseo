import { describe, expect, it, vi } from "vitest";
import { BytedcliLarkAuthService } from "./bytedcli-lark-auth-service.js";

describe("bytedcli authorization recovery", () => {
  it("requests only the login scope and accepts the real verification_url response", async () => {
    const runCommand = vi.fn(async () => ({
      stdout: JSON.stringify({
        verification_url: "https://accounts.feishu.cn/oauth/device?user_code=test",
        device_code: "private-challenge",
      }),
      stderr: "",
    }));
    const service = new BytedcliLarkAuthService({
      findExecutable: async () => "/bin/bytedcli",
      runCommand,
    });
    const result = await service.startAuthorization();
    expect(runCommand.mock.calls[0]?.[1]).toEqual([
      "lark",
      "auth",
      "login",
      "--scope",
      "offline_access",
      "--no-wait",
      "--json",
    ]);
    expect(result.authorizationUrl).toBe("https://accounts.feishu.cn/oauth/device?user_code=test");
    expect(JSON.stringify(result)).not.toContain("private-challenge");
  });

  it("retains a pending challenge after an incomplete verification", async () => {
    const runCommand = vi
      .fn()
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          verification_url: "https://accounts.feishu.cn/device",
          device_code: "private-challenge",
        }),
        stderr: "",
      })
      .mockRejectedValueOnce(new Error("authorization pending"))
      .mockResolvedValueOnce({ stdout: "{}", stderr: "" })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ identities: { user: { available: true } } }),
        stderr: "",
      });
    const service = new BytedcliLarkAuthService({
      findExecutable: async () => "/bin/bytedcli",
      runCommand,
    });
    await service.startAuthorization();
    await expect(service.verifyAuthorization()).rejects.toThrow();
    expect((await service.verifyAuthorization()).loggedIn).toBe(true);
    expect(runCommand.mock.calls[1]?.[1]).toEqual(runCommand.mock.calls[2]?.[1]);
  });
  it("isolates personal OAuth from externally injected bot and user identities", async () => {
    let environment: NodeJS.ProcessEnv = {};
    const service = new BytedcliLarkAuthService({
      findExecutable: async () => "/bin/bytedcli",
      env: {
        PATH: "/usr/bin",
        LARKSUITE_CLI_APP_ID: "unrelated-app",
        LARKSUITE_CLI_USER_ACCESS_TOKEN: "private-token",
        LARKSUITE_CLI_APP_SECRET: "private-app-secret",
        LARKSUITE_CLI_TENANT_ACCESS_TOKEN: "private-tenant-token",
        LARK_CLI_APP_ID: "other-app",
        FEISHU_BOT_APP_SECRET: "private-secret",
      },
      runCommand: async (_file, _args, options) => {
        environment = options.env;
        return {
          stdout: JSON.stringify({ verification_url: "https://accounts.feishu.cn/device" }),
          stderr: "",
        };
      },
    });
    await service.startAuthorization();
    expect(environment).toEqual({ PATH: "/usr/bin", BYTEDCLI_NO_AUTO_UPGRADE: "1" });
  });
});
