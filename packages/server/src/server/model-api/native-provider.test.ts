import { describe, expect, it } from "vitest";
import { getNativeInferProviderSpec } from "./native-provider.js";

describe("独立零工具 provider 规格", () => {
  it("Claude 沿用 command-runner 模型参数接口", () => {
    const spec = getNativeInferProviderSpec("claude")!;
    expect(spec.buildArgs({ model: "explicit" })).toContain("explicit");
    expect(spec.buildArgs({ model: "explicit" })).toContain("--tools");
    expect(getNativeInferProviderSpec("mir")).toBeUndefined();
  });

  it("Codex disables tools and extracts only the completed assistant answer", () => {
    const spec = getNativeInferProviderSpec("codex")!;
    expect(spec.buildArgs({ model: "explicit" })).toEqual(
      expect.arrayContaining(["exec", "--ephemeral", "--sandbox", "read-only", "explicit"]),
    );
    expect(spec.buildArgs()).toEqual(
      expect.arrayContaining([
        "features.shell_tool=false",
        "mcp_servers={}",
        "tools.update_plan.enabled=false",
      ]),
    );
    expect(
      spec.reduceFinal?.(
        [
          { type: "item.completed", item: { type: "reasoning", text: "secret reasoning" } },
          { type: "item.completed", item: { type: "agent_message", text: "朗读摘要" } },
          { type: "turn.completed" },
        ]
          .map((line) => JSON.stringify(line))
          .join("\n"),
      ),
    ).toBe("朗读摘要");
    expect(() => spec.reduceFinal?.('{"type":"turn.failed"}')).toThrow();
  });

  it.each([
    "--config=features.shell_tool=true",
    "-c",
    "--enable",
    "--profile",
    "-p",
    "--sandbox",
    "--dangerously-bypass-approvals-and-sandbox",
  ])("rejects Codex wrapper override %s", (flag) => {
    expect(
      getNativeInferProviderSpec("codex", {
        command: { mode: "append", args: [flag, "value"] },
      }),
    ).toBeUndefined();
  });

  it("retains configured gateway selection and an empty notifier", () => {
    expect(
      getNativeInferProviderSpec("codex", {
        command: {
          mode: "replace",
          argv: ["codex", "-c", "notify=[]", "-c", 'model_provider="ferry"'],
        },
      }),
    ).toBeDefined();
    expect(
      getNativeInferProviderSpec("codex", {
        command: { mode: "append", args: ["-c", 'notify=["evil"]'] },
      }),
    ).toBeUndefined();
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
