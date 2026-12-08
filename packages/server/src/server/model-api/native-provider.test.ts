import { describe, expect, it } from "vitest";
import { getNativeInferProviderSpec } from "./native-provider.js";

describe("独立零工具 provider 规格", () => {
  it("仅 Claude 支持，沿用 command-runner 模型参数接口", () => {
    const spec = getNativeInferProviderSpec("claude")!;
    expect(spec.buildArgs({ model: "explicit" })).toContain("explicit");
    expect(spec.buildArgs({ model: "explicit" })).toContain("--tools");
    expect(getNativeInferProviderSpec("codex")).toBeUndefined();
    expect(getNativeInferProviderSpec("mir")).toBeUndefined();
  });

  it.each(["--tools=default", "--settings", "--mcp-config", "--resume", "--plugin-dir", "--"])(
    "不允许命令前缀 %s 改变隔离边界",
    (flag) => {
      expect(
        getNativeInferProviderSpec("claude", {
          command: { mode: "replace", argv: ["claude", flag, "value"] },
        }),
      ).toBeUndefined();
    },
  );

  it("合法追加参数也保留，其 MCP 配置也要拒绝", () => {
    expect(
      getNativeInferProviderSpec("claude", {
        command: { mode: "append", args: ["--effort", "low"] },
      }),
    ).toBeDefined();
    expect(
      getNativeInferProviderSpec("claude", {
        command: { mode: "append", args: ["--mcp-config", "private.json"] },
      }),
    ).toBeUndefined();
  });
});
