import { afterEach, describe, expect, it, vi } from "vitest";
import { createCli } from "../cli.js";
import { resolveModelApiStatusFromEnv } from "@getpaseo/server/extensions";
import { runModelApiStatus } from "./model-api.js";

// 仅替换状态入口为 mock，其余导出保留原实现（沿用 external-session 测试范式）。
vi.mock("@getpaseo/server/extensions", async (original) => ({
  ...(await original<object>()),
  resolveModelApiStatusFromEnv: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("model-api CLI status 命令", () => {
  it("--json 输出脱敏状态视图结构，且调用状态入口", async () => {
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.mocked(resolveModelApiStatusFromEnv).mockReturnValue({
      provider: "mir",
      providerSupported: true,
      grantAliases: ["default", "fast"],
      maxBodyBytes: 1_000_000,
      maxConcurrency: 4,
      defaultDeadlineMs: 300_000,
      clientTokenSet: true,
    });

    await createCli().exitOverride().parseAsync(["node", "paseo", "model-api", "status", "--json"]);

    expect(resolveModelApiStatusFromEnv).toHaveBeenCalledTimes(1);
    const jsonOutput = output.mock.calls.map((call) => call[0]).join("");
    const parsed = JSON.parse(jsonOutput) as {
      provider: string;
      providerSupported: boolean;
      grantAliases: string[];
      clientTokenSet: boolean;
    };
    expect(parsed.provider).toBe("mir");
    expect(parsed.providerSupported).toBe(true);
    expect(parsed.grantAliases).toEqual(["default", "fast"]);
    expect(parsed.clientTokenSet).toBe(true);
    // 脱敏：JSON 输出绝不含 clientToken 明文与 grant.model。
    expect(jsonOutput).not.toContain("secret");
    expect(jsonOutput).not.toContain("claude-sonnet");
  });

  it("未启用时 --json 输出 { enabled: false }", async () => {
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.mocked(resolveModelApiStatusFromEnv).mockReturnValue(null);

    await createCli().exitOverride().parseAsync(["node", "paseo", "model-api", "status", "--json"]);

    const jsonOutput = output.mock.calls.map((call) => call[0]).join("");
    expect(JSON.parse(jsonOutput)).toEqual({ enabled: false });
  });

  it("未启用时 renderHuman 显示提示文案（非 --json）", async () => {
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.mocked(resolveModelApiStatusFromEnv).mockReturnValue(null);

    await createCli().exitOverride().parseAsync(["node", "paseo", "model-api", "status"]);

    const humanOutput = output.mock.calls.map((call) => call[0]).join("");
    expect(humanOutput).toContain("模型 API 未启用（缺少 PASEO_MODEL_API_* 配置）");
  });

  it("状态入口抛错时包装为 MODEL_API_STATUS_FAILED 并透传信息", async () => {
    vi.mocked(resolveModelApiStatusFromEnv).mockImplementation(() => {
      throw new Error("状态读取失败");
    });

    await expect(runModelApiStatus()).rejects.toMatchObject({
      code: "MODEL_API_STATUS_FAILED",
      message: "状态读取失败",
    });
  });
});
