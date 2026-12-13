import { describe, expect, it, vi } from "vitest";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import { resolvePersonalBotReplyTopic } from "./lark-personal-bot-reply-topic.js";

function harness() {
  const root = { messageId: "400", chatId: "123", position: 299, createTime: 1797159032 };
  const candidate = {
    message_id: "om_root",
    chat_id: "oc_group",
    message_position: "299",
    create_time: "1797159032399",
  };
  const messagesByIds = vi.fn().mockResolvedValue([root]);
  const listChatMessages = vi.fn().mockResolvedValue([candidate]);
  const assertCurrent = vi.fn();
  const input = {
    client: { messagesByIds } as Pick<LarkProtocolClientLike, "messagesByIds">,
    adapter: { listChatMessages } as Pick<LarkChannelClientAdapter, "listChatMessages">,
    config: { appId: "app", enabled: true } as StoredLarkChannelConfig,
    source: {
      chatId: "123",
      messageId: "456",
      threadId: "400" as string | null,
      rootMessageId: "400" as string | null,
    },
    chatId: "oc_group",
    assertCurrent,
  };
  return { root, candidate, messagesByIds, listChatMessages, assertCurrent, input };
}

describe("confirmed native-to-bot topic roots", () => {
  it("matches position and time rather than equal message text", async () => {
    const h = harness();
    h.listChatMessages.mockResolvedValue([
      { ...h.candidate, message_id: "om_other", message_position: "298" },
      h.candidate,
    ]);
    expect(await resolvePersonalBotReplyTopic(h.input)).toBe("om_root");
    expect(h.listChatMessages).toHaveBeenCalledWith(h.input.config, "oc_group", {
      startTime: 1797159031,
      endTime: 1797159034,
      pageSize: 100,
    });
  });

  it("normalizes native millisecond timestamps", async () => {
    const h = harness();
    h.root.createTime = 1797159032399;
    expect(await resolvePersonalBotReplyTopic(h.input)).toBe("om_root");
  });

  it("uses the separate thread ID when its explicit root is absent", async () => {
    const h = harness();
    h.input.source.rootMessageId = null;
    expect(await resolvePersonalBotReplyTopic(h.input)).toBe("om_root");
    expect(h.messagesByIds).toHaveBeenCalledWith(["400"]);
  });

  it.each([null, "456"])(
    "leaves main-chat and quoted messages unmapped (thread=%s)",
    async (threadId) => {
      const h = harness();
      h.input.source.threadId = threadId;
      expect(await resolvePersonalBotReplyTopic(h.input)).toBeUndefined();
      expect(h.messagesByIds).not.toHaveBeenCalled();
      expect(h.listChatMessages).not.toHaveBeenCalled();
    },
  );

  it.each(
    [
      [],
      [{ messageId: "401", chatId: "123", position: 299, createTime: 1797159032 }],
      [{ messageId: "400", chatId: "124", position: 299, createTime: 1797159032 }],
      [{ messageId: "400", chatId: "123", position: null, createTime: 1797159032 }],
      [{ messageId: "400", chatId: "123", position: 299, createTime: null }],
      [
        {
          messageId: "400",
          chatId: "123",
          position: Number.MAX_SAFE_INTEGER + 1,
          createTime: 1797159032,
        },
      ],
    ].map((roots) => ({ roots })),
  )("rejects unconfirmed native roots %#", async ({ roots }) => {
    const h = harness();
    h.messagesByIds.mockResolvedValue(roots);
    await expect(resolvePersonalBotReplyTopic(h.input)).rejects.toThrow("原话题");
    expect(h.listChatMessages).not.toHaveBeenCalled();
  });

  it.each([
    { chat_id: "oc_other" },
    { message_position: null },
    { message_position: "298" },
    { create_time: null },
    { create_time: "1797159033400" },
    { message_id: "400" },
    { deleted: true },
  ])("rejects mismatched or missing bot identity %#", async (change) => {
    const h = harness();
    h.listChatMessages.mockResolvedValue([{ ...h.candidate, ...change }]);
    await expect(resolvePersonalBotReplyTopic(h.input)).rejects.toThrow("无法唯一确认原话题");
  });

  it("rejects ambiguous and potentially truncated bot results", async () => {
    const h = harness();
    h.listChatMessages.mockResolvedValueOnce([
      h.candidate,
      { ...h.candidate, message_id: "om_duplicate" },
    ]);
    await expect(resolvePersonalBotReplyTopic(h.input)).rejects.toThrow("无法唯一确认");
    h.listChatMessages.mockResolvedValueOnce(Array.from({ length: 100 }, () => h.candidate));
    await expect(resolvePersonalBotReplyTopic(h.input)).rejects.toThrow("不完整");
  });

  it.each(["native", "bot"])("checks authority after a late %s read", async (stage) => {
    const h = harness();
    let changed = false;
    h.assertCurrent.mockImplementation(() => {
      if (changed) throw new Error("配置已变化");
    });
    if (stage === "native")
      h.messagesByIds.mockImplementation(async () => {
        changed = true;
        return [h.root];
      });
    else
      h.listChatMessages.mockImplementation(async () => {
        changed = true;
        return [h.candidate];
      });
    await expect(resolvePersonalBotReplyTopic(h.input)).rejects.toThrow("配置已变化");
    if (stage === "native") expect(h.listChatMessages).not.toHaveBeenCalled();
  });
});
