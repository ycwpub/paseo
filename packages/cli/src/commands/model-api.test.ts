import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveModelApiStatusFromHome } from "@getpaseo/server/extensions";
import { runModelApiStatus } from "./model-api.js";

// 仅替换状态入口为 mock，其余导出保留原实现（沿用 external-session 测试范式）。
vi.mock("@getpaseo/server/extensions", async (original) => ({
  ...(await original<object>()),
  resolveModelApiStatusFromHome: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const options = { format: "json" as const, quiet: false, noHeaders: false, noColor: true };

function single(result: Awaited<ReturnType<typeof runModelApiStatus>>) {
  expect(result.type).toBe("single");
  if (result.type !== "single") throw new Error("unreachable");
  return result;
}

describe("model-api CLI status 命令", () => {
  it("--json 输出脱敏状态视图结构，且调用状态入口", async () => {
    vi.mocked(resolveModelApiStatusFromHome).mockReturnValue({
      enabled: true,
      view: {
        provider: "claude",
        providerSupported: true,
        grantAliases: ["default", "fast"],
        maxBodyBytes: 1_000_000,
        maxConcurrency: 4,
        defaultDeadlineMs: 300_000,
        clientTokenSet: true,
      },
    });

    const result = single(await runModelApiStatus("/tmp/paseo-home"));
    expect(resolveModelApiStatusFromHome).toHaveBeenCalledWith("/tmp/paseo-home");
    const json = JSON.stringify(result.schema.serialize?.(result.data) ?? result.data);
    const parsed = JSON.parse(json) as {
      provider: string;
      providerSupported: boolean;
      grantAliases: string[];
      clientTokenSet: boolean;
    };
    expect(parsed.provider).toBe("claude");
    expect(parsed.providerSupported).toBe(true);
    expect(parsed.grantAliases).toEqual(["default", "fast"]);
    expect(parsed.clientTokenSet).toBe(true);
    // 脱敏：JSON 输出绝不含 clientToken 明文与 grant.model。
    expect(json).not.toContain("secret");
    expect(json).not.toContain("claude-sonnet");
  });

  it("未启用时 --json 输出 { enabled: false }", async () => {
    vi.mocked(resolveModelApiStatusFromHome).mockReturnValue({ enabled: false, view: null });

    const result = single(await runModelApiStatus("/tmp/paseo-home"));
    expect(result.schema.serialize?.(result.data)).toEqual({ enabled: false });
  });

  it("配置存在但关闭时 --json 仍输出 { enabled: false }", async () => {
    vi.mocked(resolveModelApiStatusFromHome).mockReturnValue({
      enabled: false,
      view: {
        provider: "claude",
        providerSupported: true,
        grantAliases: ["default"],
        maxBodyBytes: 1_000_000,
        maxConcurrency: 4,
        defaultDeadlineMs: 300_000,
        clientTokenSet: true,
      },
    });

    const result = single(await runModelApiStatus("/tmp/paseo-home"));
    expect(result.schema.serialize?.(result.data)).toEqual({ enabled: false });
  });

  it("未启用时 renderHuman 显示页面配置提示文案（非 --json）", async () => {
    vi.mocked(resolveModelApiStatusFromHome).mockReturnValue({ enabled: false, view: null });

    const result = single(await runModelApiStatus("/tmp/paseo-home"));
    expect(result.schema.renderHuman?.(result, options)).toContain(
      "请在设置 → Agent 与模型 → 对外提供 Agent 能力中配置",
    );
  });

  it("状态入口抛错时包装为 MODEL_API_STATUS_FAILED 并透传信息", async () => {
    vi.mocked(resolveModelApiStatusFromHome).mockImplementation(() => {
      throw new Error("状态读取失败");
    });

    await expect(runModelApiStatus("/tmp/unused")).rejects.toMatchObject({
      code: "MODEL_API_STATUS_FAILED",
      message: "状态读取失败",
    });
  });
});
