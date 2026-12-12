import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { LarkAgentDockRuntime } from "./runtime.js";

describe("native Lark feature runtime", () => {
  it("checks native authority before commands and routes ordinary scopes without manufacturing a topic", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "paseo-lark-runtime-"));
    try {
      const dispatch = vi.fn(async () => {});
      const reply = vi.fn(async () => {});
      const context = {
        operator: {
          botId: "b",
          appId: "app",
          chatId: "c",
          operatorId: "ou_u",
          operatorIdentity: "open_id" as const,
          operatorType: "user" as const,
        },
        agentId: "a",
        defaults: { provider: "codex" },
        sideBinding: {
          botId: "b",
          appId: "app",
          chatId: "c",
          rootMessageId: "m",
          scopeKey: "chat",
          operatorOpenId: "ou_u",
        },
      };
      const authorize = vi.fn(async () => true);
      const runtime = await LarkAgentDockRuntime.open({
        filePath: path.join(home, "features.json"),
        incoming: {
          resolve: async () => context,
          authorize,
          emails: async () => [],
          reply,
          dispatch,
        },
      });
      const event = {
        chatId: "c",
        messageId: "m",
        text: "question",
        openId: "ou_u",
        chatType: "group",
      };
      expect(await runtime.handleIncoming("b", "app", event, { sessionScope: "chat" })).toBe(true);
      expect(dispatch).toHaveBeenCalledWith(
        context,
        expect.objectContaining({ scope: { key: "chat", threadId: null }, prompt: "question" }),
      );
      authorize.mockResolvedValue(false);
      expect(await runtime.handleIncoming("b", "app", { ...event, text: "/fast" }, {})).toBe(true);
      expect(reply).toHaveBeenLastCalledWith(
        context,
        "Lark operator is not authorized for this operation.",
        expect.any(String),
      );
      expect(dispatch).toHaveBeenCalledOnce();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
