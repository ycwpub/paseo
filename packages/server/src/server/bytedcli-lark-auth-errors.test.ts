import { describe, expect, it, vi } from "vitest";
import { BytedcliLarkAuthService } from "./bytedcli-lark-auth-service.js";

function commandFailure(code: string) {
  return Object.assign(
    new Error("Command failed: bytedcli lark auth login --device-code private-challenge --json"),
    {
      stderr: JSON.stringify({
        ok: false,
        error: { type: "auth", message: `OAuth failed: ${code}`, device_code: "private-challenge" },
      }),
    },
  );
}

describe("bytedcli Lark authorization errors", () => {
  it.each([
    [
      "access_denied",
      "飞书拒绝了本次授权。若页面提示企业禁止授权，请联系管理员；处理后生成新的授权链接。",
    ],
    ["expired_token", "飞书授权链接已过期，请生成新的授权链接后重新授权。"],
    [
      "authorization_pending",
      "飞书授权尚未完成，请在飞书页面确认授权成功后重试；若提示企业禁止授权，请联系管理员。",
    ],
    ["slow_down", "飞书要求降低校验频率，请稍后重试。"],
  ])("explains %s without exposing the completion token", async (code, message) => {
    const runCommand = vi
      .fn()
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          verification_url: "https://accounts.feishu.cn/device",
          device_code: "private-challenge",
        }),
        stderr: "",
      })
      .mockRejectedValueOnce(commandFailure(code));
    const service = new BytedcliLarkAuthService({
      findExecutable: async () => "/bin/bytedcli",
      runCommand,
    });
    await service.startAuthorization();
    await expect(service.verifyAuthorization()).rejects.toThrow(message);
  });

  it("reports a denied login start using the same actionable message", async () => {
    const service = new BytedcliLarkAuthService({
      findExecutable: async () => "/bin/bytedcli",
      runCommand: async () => {
        throw commandFailure("access_denied");
      },
    });
    await expect(service.startAuthorization()).rejects.toThrow(
      "飞书拒绝了本次授权。若页面提示企业禁止授权，请联系管理员；处理后生成新的授权链接。",
    );
  });
});
