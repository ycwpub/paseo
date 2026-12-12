import { describe, expect, it, vi } from "vitest";
import { LarkSessionGroupTools } from "./group-tools.js";

function fixture() {
  const binding = {
    invocationId: "i",
    agentId: "a",
    botId: "b",
    appId: "app",
    chatId: "c",
    scope: "topic" as const,
    threadId: "t",
    rootMessageId: "root",
    enabled: true,
    allowSend: true,
  };
  const deliveries = vi.fn(async () => ({ messageId: "sent" }));
  const host = {
    resolve: vi.fn(async () => binding),
    members: async () => [
      { id: "u", kind: "user" as const },
      { id: "bot", kind: "bot" as const },
    ],
    peers: async () => [{ memberId: "bot", appId: "peer" }],
    history: vi.fn(async () => ({
      items: [{ messageId: "m", chatId: "c", threadId: "t", createdAt: 10, text: "hi" }],
      nextCursor: null,
    })),
    message: vi.fn(async () => ({
      messageId: "m",
      chatId: "c",
      threadId: "t",
      createdAt: 10,
      text: "hi",
    })),
    deliver: deliveries,
  };
  return { binding, host, tools: new LarkSessionGroupTools(host), deliveries };
}
describe("session-owned native Lark group tools", () => {
  it("lists members/registered peers and uses the existing scoped history authority", async () => {
    const { tools, host } = fixture();
    expect(await tools.members("a", "i")).toHaveLength(2);
    expect(await tools.peers("a", "i")).toEqual([{ memberId: "bot", appId: "peer" }]);
    expect(await tools.history("a", "i", { limit: 5 })).toMatchObject({
      items: [{ messageId: "m" }],
    });
    expect(host.history).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: "a", scope: "topic" }),
      { limit: 5 },
    );
  });
  it("rejects cross-agent, cross-topic replies and main-stream sends from a topic", async () => {
    const { tools, binding, deliveries, host } = fixture();
    await expect(tools.send("other", "i", { text: "hi", requestId: "x" })).rejects.toThrow("owner");
    await expect(tools.send("a", "i", { text: "hi", requestId: "x" })).rejects.toThrow("topic");
    host.message.mockResolvedValueOnce({
      messageId: "m",
      chatId: "other",
      threadId: "t",
      createdAt: 10,
      text: "hi",
    });
    await expect(
      tools.reply("a", "i", { messageId: "m", text: "hi", requestId: "x" }),
    ).rejects.toThrow("scope");
    binding.allowSend = false;
    await expect(
      tools.reply("a", "i", { messageId: "m", text: "hi", requestId: "x" }),
    ).rejects.toThrow("disabled");
    expect(deliveries).not.toHaveBeenCalled();
  });
  it("uses a stable durable-delivery key, bounded wait and rechecks authority after reads", async () => {
    const { tools, host, deliveries } = fixture();
    await tools.reply("a", "i", { messageId: "m", text: "hi", requestId: "x" });
    expect(deliveries).toHaveBeenCalledWith(
      expect.objectContaining({ botId: "b" }),
      expect.objectContaining({
        deliveryId: expect.stringContaining("group-tool:"),
        replyMessageId: "m",
      }),
    );
    expect(await tools.wait("a", "i", { timeoutMs: 0, limit: 5 })).toMatchObject({
      items: [{ messageId: "m" }],
      timedOut: false,
    });
    await expect(tools.wait("a", "i", { timeoutMs: 30001 })).rejects.toThrow();
    host.resolve
      .mockResolvedValueOnce({ ...fixture().binding })
      .mockResolvedValueOnce({ ...fixture().binding, appId: "changed" });
    await expect(tools.history("a", "i", {})).rejects.toThrow("changed");
  });
});
