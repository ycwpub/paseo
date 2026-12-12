import { describe, expect, it, vi } from "vitest";
import {
  executeFastCommand,
  parseFastCommand,
  matchSideChat,
  LarkSideConversations,
  groupSessionScope,
} from "./commands.js";
import { LarkAgentDockSettingsSchema } from "@getpaseo/protocol/channel/lark/agent-dock-types";

describe("native Lark commands", () => {
  it("parses controls before prompt wrapping, without swallowing ordinary text", () => {
    expect(parseFastCommand(" /FAST on check logs ")).toEqual({
      kind: "set",
      enabled: true,
      prompt: "check logs",
    });
    expect(parseFastCommand("/fast status")).toEqual({ kind: "status" });
    expect(parseFastCommand("/fast nonsense")).toEqual({ kind: "help" });
    expect(parseFastCommand("/faster")).toBeNull();
  });
  it("uses advertised service_tier values and existing option mutation", async () => {
    const set = vi.fn(async () => {});
    const host = {
      read: async () => ({ provider: "codex", value: "default", choices: ["default", "priority"] }),
      set,
    };
    expect(
      await executeFastCommand(host, "agent", { kind: "set", enabled: true, prompt: "task" }),
    ).toMatchObject({ ok: true, enabled: true, prompt: "task" });
    expect(set).toHaveBeenCalledWith("agent", "priority", "codex");
    expect(
      await executeFastCommand(
        { ...host, read: async () => ({ provider: "claude", value: "default", choices: [] }) },
        "agent",
        { kind: "toggle" },
      ),
    ).toMatchObject({ ok: false });
    expect(set).toHaveBeenCalledTimes(1);
  });
  it("never dispatches a follow-up on failed mutation", async () => {
    const result = await executeFastCommand(
      {
        read: async () => ({ provider: "codex", value: "default", choices: ["default", "fast"] }),
        set: async () => {
          throw new Error("not supported");
        },
      },
      "a",
      { kind: "set", enabled: true, prompt: "task" },
    );
    expect(result.ok).toBe(false);
    expect(result.prompt).toBeUndefined();
  });
  it("keeps original topics and rejects unresolved ordinary group actors", () => {
    expect(groupSessionScope({ chatId: "c", threadId: "t", userOpenId: null }, "user")).toEqual({
      key: "topic:t",
      threadId: "t",
    });
    expect(groupSessionScope({ chatId: "c", userOpenId: "u" }, "user")).toEqual({
      key: "user:u",
      threadId: null,
    });
    expect(groupSessionScope({ chatId: "c", userOpenId: "u" }, "chat")).toEqual({
      key: "chat",
      threadId: null,
    });
    expect(() => groupSessionScope({ chatId: "c", userOpenId: null }, "user")).toThrow("identity");
  });
  it("matches configurable side prefixes at the correct boundary", () => {
    expect(matchSideChat("/btw2 question", { enabled: true, prefix: "/btw" })).toBeNull();
    expect(matchSideChat("BTW:question", { enabled: true, prefix: "btw:" })).toBe("question");
    expect(matchSideChat("/btw question", { enabled: false, prefix: "/btw" })).toBeNull();
  });
  it("creates parent-linked independent sessions without sharing history or permissions", async () => {
    const create = vi.fn(async () => ({ agentId: "side" }));
    const save = vi.fn(async () => {});
    const router = new LarkSideConversations({
      lookup: async () => null,
      save,
      parent: async () => ({
        agentId: "main",
        provider: "codex",
        model: "m",
        cwd: "/tmp",
        modeId: "safe",
      }),
      create,
      authorize: async () => true,
    });
    const result = await router.resolve(
      {
        botId: "b",
        appId: "app",
        chatId: "c",
        rootMessageId: "root",
        scopeKey: "user:u",
        operatorOpenId: "u",
      },
      { enabled: true, prefix: "/btw" },
      { provider: "claude" },
    );
    expect(result.agentId).toBe("side");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        parentAgentId: "main",
        provider: "codex",
        model: "m",
        modeId: "safe",
        independent: true,
      }),
    );
    expect(save).toHaveBeenCalledOnce();
    expect(JSON.stringify(create.mock.calls)).not.toContain("secret");
  });
  it("validates bounded settings and keeps ordinary/high-risk policies separate", () => {
    const settings = LarkAgentDockSettingsSchema.parse({ sessionScope: "user" });
    expect(settings.access.allowedOpenIds).toEqual([]);
    expect(settings.access.highRiskAllowedOpenIds).toEqual([]);
    expect(settings.turnSync.sources.maintenance).toBe(false);
    expect(() => LarkAgentDockSettingsSchema.parse({ trace: { limit: 100000 } })).toThrow();
  });
});
