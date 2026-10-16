import { describe, expect, it } from "vitest";
import {
  agentHooksConfigToDraft,
  agentHooksDraftToConfig,
  createAgentHookDraft,
  validateAgentHooksDraft,
} from "./agent-hooks-model";

describe("Agent Hooks settings model", () => {
  it("round-trips commands, args, environment and failure mode", () => {
    const config = {
      enabled: true,
      hooks: [
        {
          id: "guard",
          event: "PreToolUse" as const,
          enabled: true,
          command: "/usr/local/bin/guard",
          args: ["--strict", "yes"],
          env: { TEAM: "payments", MODE: "strict" },
          timeoutMs: 12_000,
          failureMode: "block" as const,
        },
      ],
    };
    expect(agentHooksDraftToConfig(agentHooksConfigToDraft(config))).toEqual(config);
  });

  it("creates a default SessionStart Hook row", () => {
    expect(createAgentHookDraft("row-1")).toMatchObject({
      rowId: "row-1",
      id: "hook-1",
      event: "SessionStart",
      enabled: true,
      timeoutMsText: "10000",
      failureMode: "continue",
    });
  });

  it("validates commands, timeout and KEY=VALUE environment rows", () => {
    const draft = agentHooksConfigToDraft({
      enabled: true,
      hooks: [
        {
          id: "bad",
          event: "PreToolUse",
          command: " ",
          timeoutMs: 10,
          env: { OK: "yes" },
        },
      ],
    });
    draft.hooks[0]!.envText = "NOT VALID";
    expect(validateAgentHooksDraft(draft)).toEqual([
      "第 1 条 Hook 缺少命令",
      "第 1 条 Hook 超时必须为 100～120000 毫秒",
      "第 1 条 Hook 环境变量第 1 行必须为 KEY=VALUE",
    ]);
  });
});
