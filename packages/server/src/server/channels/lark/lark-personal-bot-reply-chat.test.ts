import { describe, expect, it, vi } from "vitest";
import { resolvePersonalBotReplyChat } from "./lark-personal-bot-reply-chat.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";

function harness() {
  const lookup = vi.fn().mockResolvedValue({
    chats: new Map([["123", { id: "123", openChatId: "oc_source", name: "结算群", type: 2 }]]),
    chatters: new Map([
      ["10", { id: "10", name: "本人", email: "owner@example.com", type: 1 }],
      ["20", { id: "20", name: "同事", email: "peer@example.com", type: 1 }],
    ]),
  });
  const resolveChats = vi.fn().mockResolvedValue([
    { groupId: "123", chatId: "oc_exact", name: "结算群" },
    { groupId: "999", chatId: "oc_other", name: "结算群" },
  ]);
  const resolveUsersByEmails = vi
    .fn()
    .mockResolvedValue([{ email: "peer@example.com", openId: "ou_peer", displayName: "同事" }]);
  const createSubstituteRelayChat = vi.fn().mockResolvedValue("oc_relay");
  const ensureBotInGroup = vi.fn().mockResolvedValue(undefined);
  const assertCurrent = vi.fn();
  const input = {
    account: { userId: "10", name: "本人", email: "owner@example.com", region: "feishu" as const },
    client: { lookup } as unknown as LarkProtocolClientLike,
    config: { appId: "app", domain: "feishu" } as StoredLarkChannelConfig,
    adapter: {
      resolveChats,
      resolveUsersByEmails,
      createSubstituteRelayChat,
    } as unknown as LarkChannelClientAdapter,
    source: { chatId: "123", chatType: "group" as "group" | "p2p", senderId: "20" },
    oauth: { authorized: true, openId: "ou_owner", email: "owner@example.com" },
    userAccessToken: "token",
    ensureBotInGroup,
    assertCurrent,
  };
  return {
    input,
    lookup,
    resolveChats,
    resolveUsersByEmails,
    createSubstituteRelayChat,
    ensureBotInGroup,
    assertCurrent,
  };
}

describe("personal messages answered by a bot", () => {
  it("uses the verified source group and ensures the bot joins it", async () => {
    const h = harness();
    expect((await resolvePersonalBotReplyChat(h.input)).chatId).toBe("oc_source");
    expect(h.ensureBotInGroup).toHaveBeenCalledWith("oc_source");
    expect(h.resolveChats).not.toHaveBeenCalled();
    expect(h.createSubstituteRelayChat).not.toHaveBeenCalled();
  });

  it("matches the numeric group ID when the gateway has no open ID", async () => {
    const h = harness();
    h.lookup.mockResolvedValueOnce({
      chats: new Map([["123", { id: "123", name: "结算群", type: 2 }]]),
      chatters: new Map(),
    });
    expect((await resolvePersonalBotReplyChat(h.input)).chatId).toBe("oc_exact");
    expect(h.ensureBotInGroup).toHaveBeenCalledWith("oc_exact");
  });

  it("uses the dedicated personal gateway mapping when group details omit the open ID", async () => {
    const h = harness();
    h.lookup.mockResolvedValueOnce({
      chats: new Map([["123", { id: "123", name: "结算群", type: 2 }]]),
      chatters: new Map(),
    });
    const resolveChatOpenId = vi.fn().mockResolvedValue("oc_gateway");
    Object.assign(h.input.client, { resolveChatOpenId });
    expect((await resolvePersonalBotReplyChat(h.input)).chatId).toBe("oc_gateway");
    expect(resolveChatOpenId).toHaveBeenCalledWith("123");
    expect(h.ensureBotInGroup).toHaveBeenCalledWith("oc_gateway");
    expect(h.resolveChats).not.toHaveBeenCalled();
  });

  it("stops before inviting the bot when the dedicated mapping fails", async () => {
    const h = harness();
    h.lookup.mockResolvedValueOnce({
      chats: new Map([["123", { id: "123", name: "结算群", type: 2 }]]),
      chatters: new Map(),
    });
    Object.assign(h.input.client, {
      resolveChatOpenId: vi.fn().mockRejectedValue(new Error("原群映射读取失败")),
    });
    await expect(resolvePersonalBotReplyChat(h.input)).rejects.toThrow("原群映射读取失败");
    expect(h.ensureBotInGroup).not.toHaveBeenCalled();
    expect(h.resolveChats).not.toHaveBeenCalled();
  });

  it("does not select another group with the same name", async () => {
    const h = harness();
    h.lookup.mockResolvedValueOnce({
      chats: new Map([["123", { id: "123", name: "结算群", type: 2 }]]),
      chatters: new Map(),
    });
    h.resolveChats.mockResolvedValueOnce([{ groupId: "999", chatId: "oc_other", name: "结算群" }]);
    await expect(resolvePersonalBotReplyChat(h.input)).rejects.toThrow("原群");
    expect(h.ensureBotInGroup).not.toHaveBeenCalled();
  });

  it("creates or reuses the private relay with verified owner and peer open IDs", async () => {
    const h = harness();
    h.input.source.chatType = "p2p";
    expect(await resolvePersonalBotReplyChat(h.input)).toEqual({
      chatId: "oc_relay",
      relay: { ownerOpenId: "ou_owner", peerOpenId: "ou_peer" },
    });
    expect(h.createSubstituteRelayChat).toHaveBeenCalledWith(
      h.input.config,
      {
        name: "替身-同事-本人",
        authorizedUserOpenId: "ou_owner",
        peerOpenId: "ou_peer",
        botAppId: "app",
      },
      "token",
    );
    expect(h.ensureBotInGroup).not.toHaveBeenCalled();
  });

  it.each(["other@example.com", null])(
    "rejects an OAuth owner that cannot be verified (%s)",
    async (email) => {
      const h = harness();
      await expect(
        resolvePersonalBotReplyChat({ ...h.input, oauth: { ...h.input.oauth, email } }),
      ).rejects.toThrow("同一用户");
      expect(h.ensureBotInGroup).not.toHaveBeenCalled();
      expect(h.createSubstituteRelayChat).not.toHaveBeenCalled();
    },
  );

  it("rejects an ambiguous peer instead of inviting the wrong person", async () => {
    const h = harness();
    h.input.source.chatType = "p2p";
    h.resolveUsersByEmails.mockResolvedValueOnce([
      { email: "peer@example.com", openId: "ou_peer" },
      { email: "peer@example.com", openId: "ou_other" },
    ]);
    await expect(resolvePersonalBotReplyChat(h.input)).rejects.toThrow("私聊对方");
    expect(h.createSubstituteRelayChat).not.toHaveBeenCalled();
  });

  it("does not mutate a chat after authority changes during lookup", async () => {
    const h = harness();
    function expire() {
      throw new Error("已停用");
    }
    h.lookup.mockImplementationOnce(async () => {
      h.assertCurrent.mockImplementation(expire);
      return { chats: new Map(), chatters: new Map() };
    });
    await expect(resolvePersonalBotReplyChat(h.input)).rejects.toThrow("已停用");
    expect(h.ensureBotInGroup).not.toHaveBeenCalled();
    expect(h.createSubstituteRelayChat).not.toHaveBeenCalled();
  });
});
