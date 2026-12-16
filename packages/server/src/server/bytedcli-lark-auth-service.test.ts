import { describe, expect, it, vi } from "vitest";

import { BytedcliLarkAuthService } from "./bytedcli-lark-auth-service.js";

describe("BytedcliLarkAuthService", () => {
  it("silently reports that bytedcli is not installed", async () => {
    const runCommand = vi.fn();
    const service = new BytedcliLarkAuthService({
      findExecutable: async () => null,
      runCommand,
    });

    await expect(service.getStatus()).resolves.toEqual({
      installed: false,
      loggedIn: false,
      state: "not_installed",
      message: "未安装 bytedcli",
      userName: null,
    });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("treats an available needs_refresh identity as logged in", async () => {
    const service = new BytedcliLarkAuthService({
      findExecutable: async () => "/usr/local/bin/bytedcli",
      runCommand: async () => ({
        stdout: JSON.stringify({
          identities: {
            user: {
              status: "needs_refresh",
              available: true,
              userName: "袁昌旺",
            },
          },
        }),
        stderr: "",
      }),
    });

    await expect(service.getStatus()).resolves.toEqual({
      installed: true,
      loggedIn: true,
      state: "ready",
      message: "bytedcli 飞书用户身份已登录（下次调用时自动刷新凭证）",
      userName: "袁昌旺",
    });
  });

  it("starts a non-blocking login challenge without leaking the completion token", async () => {
    const runCommand = vi.fn(async () => ({
      stdout: [
        JSON.stringify({
          event: "qr_image_ready",
          data: {
            verification_uri_complete:
              "https://accounts.feishu.cn/oauth/v1/device/verify?user_code=ABCD-EFGH",
            user_code: "ABCD-EFGH",
          },
        }),
        JSON.stringify({
          login_status: "pending",
          device_code: "secret-device-code",
        }),
      ].join("\n"),
      stderr: "",
    }));
    const service = new BytedcliLarkAuthService({
      findExecutable: async () => "/usr/local/bin/bytedcli",
      runCommand,
      env: {
        PATH: "/usr/bin",
        LARKSUITE_CLI_USER_ACCESS_TOKEN: "host-injected-token",
      },
    });

    const result = await service.startAuthorization();

    expect(result).toEqual({
      installed: true,
      loggedIn: false,
      state: "needs_authorization",
      message: "请打开授权链接完成 bytedcli 飞书登录",
      userName: null,
      authorizationUrl: "https://accounts.feishu.cn/oauth/v1/device/verify?user_code=ABCD-EFGH",
    });
    expect(JSON.stringify(result)).not.toContain("secret-device-code");
    expect(runCommand).toHaveBeenCalledWith(
      "/usr/local/bin/bytedcli",
      ["lark", "auth", "login", "--scope", "offline_access", "--no-wait", "--json"],
      expect.objectContaining({
        timeoutMs: 30_000,
        env: {
          PATH: "/usr/bin",
          BYTEDCLI_NO_AUTO_UPGRADE: "1",
        },
      }),
    );
  });

  it("completes the in-memory challenge and rechecks login status", async () => {
    const runCommand = vi
      .fn()
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          verification_uri_complete: "https://accounts.feishu.cn/device",
          device_code: "device-code",
        }),
        stderr: "",
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ login_status: "success" }),
        stderr: "",
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          identities: {
            user: {
              status: "ready",
              available: true,
              userName: "袁昌旺",
              accessToken: "must-not-leak",
            },
          },
        }),
        stderr: "",
      });
    const service = new BytedcliLarkAuthService({
      findExecutable: async () => "/usr/local/bin/bytedcli",
      runCommand,
    });

    await service.startAuthorization();
    await expect(service.verifyAuthorization()).resolves.toEqual({
      installed: true,
      loggedIn: true,
      state: "ready",
      message: "bytedcli 飞书用户身份已登录",
      userName: "袁昌旺",
    });
    expect(runCommand.mock.calls[1]?.[1]).toEqual([
      "lark",
      "auth",
      "login",
      "--device-code",
      "device-code",
      "--json",
    ]);
  });

  it("replaces an older challenge when generating a new authorization link", async () => {
    const runCommand = vi
      .fn()
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          verification_uri_complete: "https://accounts.feishu.cn/old",
          device_code: "old-code",
        }),
        stderr: "",
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          verification_uri_complete: "https://accounts.feishu.cn/new",
          device_code: "new-code",
        }),
        stderr: "",
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ login_status: "success" }),
        stderr: "",
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          identities: { user: { status: "ready", available: true } },
        }),
        stderr: "",
      });
    const service = new BytedcliLarkAuthService({
      findExecutable: async () => "/usr/local/bin/bytedcli",
      runCommand,
    });

    await service.startAuthorization();
    await service.startAuthorization();
    await service.verifyAuthorization();

    expect(runCommand.mock.calls[2]?.[1]).toContain("new-code");
    expect(runCommand.mock.calls[2]?.[1]).not.toContain("old-code");
  });

  it("redacts a completion token from command failures", async () => {
    const runCommand = vi
      .fn()
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          verification_uri_complete: "https://accounts.feishu.cn/device",
          device_code: "secret-device-code",
        }),
        stderr: "",
      })
      .mockRejectedValueOnce(
        new Error(
          "Command failed: bytedcli lark auth login --device-code secret-device-code --json",
        ),
      );
    const service = new BytedcliLarkAuthService({
      findExecutable: async () => "/usr/local/bin/bytedcli",
      runCommand,
    });

    await service.startAuthorization();
    const verificationError = await service.verifyAuthorization().catch((error: unknown) => error);

    expect(verificationError).toEqual(
      new Error(
        "无法完成 bytedcli 飞书授权校验。请确认飞书页面授权成功；若提示企业禁止授权，请联系管理员，处理后生成新的授权链接。",
      ),
    );
    expect(String(verificationError)).not.toContain("secret-device-code");
  });
});
