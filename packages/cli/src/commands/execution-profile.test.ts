import { afterEach, describe, expect, it, vi } from "vitest";
import { createCli } from "../cli.js";
import {
  runLocalExecutionProfileGet,
  runLocalExecutionProfileSet,
} from "@getpaseo/server/extensions";
import { runExecutionProfileGet, runExecutionProfileSet } from "./execution-profile.js";

// 仅替换 runLocal 入口为 mock，其余导出保留原实现（沿用 external-session 测试范式）。
vi.mock("@getpaseo/server/extensions", async (original) => ({
  ...(await original<object>()),
  runLocalExecutionProfileGet: vi.fn(),
  runLocalExecutionProfileSet: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("execution-profile CLI 命令", () => {
  it("get 返回默认配置（zeroInjection: false）", async () => {
    vi.mocked(runLocalExecutionProfileGet).mockReturnValue({ config: { zeroInjection: false } });

    const result = await runExecutionProfileGet({ home: "/tmp/paseo-home" });

    expect(runLocalExecutionProfileGet).toHaveBeenCalledWith("/tmp/paseo-home");
    expect(result.data.config).toEqual({ zeroInjection: false });
  });

  it("set 传 { zeroInjection: true } 正确调用 runLocalExecutionProfileSet", async () => {
    vi.mocked(runLocalExecutionProfileSet).mockReturnValue({ config: { zeroInjection: true } });

    const result = await runExecutionProfileSet({
      home: "/tmp/paseo-home",
      zeroInjection: true,
    });

    expect(runLocalExecutionProfileSet).toHaveBeenCalledWith("/tmp/paseo-home", {
      zeroInjection: true,
    });
    expect(result.data.config).toEqual({ zeroInjection: true });
  });

  it("set 缺省 zero-injection 时保存 false", async () => {
    vi.mocked(runLocalExecutionProfileSet).mockReturnValue({ config: { zeroInjection: false } });

    await runExecutionProfileSet({ home: "/tmp/paseo-home" });

    expect(runLocalExecutionProfileSet).toHaveBeenCalledWith("/tmp/paseo-home", {
      zeroInjection: false,
    });
  });

  it("get --json 输出 config 结构", async () => {
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.mocked(runLocalExecutionProfileGet).mockReturnValue({ config: { zeroInjection: false } });

    await createCli()
      .exitOverride()
      .parseAsync(["node", "paseo", "execution-profile", "get", "--json"]);

    expect(runLocalExecutionProfileGet).toHaveBeenCalledTimes(1);
    const jsonOutput = output.mock.calls.map((call) => call[0]).join("");
    const parsed = JSON.parse(jsonOutput) as { config: { zeroInjection: boolean } };
    expect(parsed.config).toEqual({ zeroInjection: false });
  });

  it("set --json 输出 config 结构，并调用 runLocalExecutionProfileSet", async () => {
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.mocked(runLocalExecutionProfileSet).mockReturnValue({ config: { zeroInjection: true } });

    await createCli()
      .exitOverride()
      .parseAsync(["node", "paseo", "execution-profile", "set", "--zero-injection", "--json"]);

    expect(runLocalExecutionProfileSet).toHaveBeenCalledWith(expect.any(String), {
      zeroInjection: true,
    });
    const jsonOutput = output.mock.calls.map((call) => call[0]).join("");
    const parsed = JSON.parse(jsonOutput) as { config: { zeroInjection: boolean } };
    expect(parsed.config).toEqual({ zeroInjection: true });
  });

  it("错误时包装为 EXECUTION_PROFILE_FAILED 并透传信息", async () => {
    vi.mocked(runLocalExecutionProfileGet).mockImplementation(() => {
      throw new Error("执行配置读取失败");
    });

    await expect(runExecutionProfileGet({ home: "/tmp/paseo-home" })).rejects.toMatchObject({
      code: "EXECUTION_PROFILE_FAILED",
      message: "执行配置读取失败",
    });
  });
});
