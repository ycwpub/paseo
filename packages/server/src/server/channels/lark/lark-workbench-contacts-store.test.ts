import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import { LarkWorkbenchStore } from "./lark-workbench-store.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

function message(overrides: Partial<LarkIncomingMessage> = {}): LarkIncomingMessage {
  return {
    messageId: "300",
    type: 2,
    fromId: "200",
    chatId: "100",
    chatType: 2,
    createTime: 1760000000000,
    content: "Original message",
    rootId: "",
    parentId: "",
    threadId: "",
    position: 1,
    cid: "",
    atUserIds: [],
    atMe: true,
    raw: { type: 2, fromType: 1, content: { text: "Original message" } },
    ...overrides,
  };
}

async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "paseo-lark-workbench-contacts-"));
  homes.push(home);
  const store = new LarkWorkbenchStore(home);
  await store.initialize();
  await store.configure({
    accountId: "account-a",
    enabled: true,
    watchedChatIds: ["100"],
    watchedUserIds: ["200"],
    watchedBotIds: ["900"],
  });
  return store;
}

function ingest(store: LarkWorkbenchStore, input = message()) {
  return store.ingest({
    accountId: "account-a",
    accountVersion: 1,
    userId: "400",
    message: input,
    source: "realtime",
  });
}

describe("飞书工作台联系人拉黑与关注置顶", () => {
  it("拉黑群和机器人后隐藏已有消息事项并忽略新消息，取消拉黑后恢复已缓存内容", async () => {
    const store = await setup();
    await store.conversation({
      accountId: "account-a",
      chatId: "700",
      chatType: "private",
      name: "机器人会话",
      counterpartId: "800",
    });
    await ingest(store, message({ messageId: "m1", content: "群消息" }));
    await ingest(
      store,
      message({
        messageId: "bot-old",
        chatId: "700",
        chatType: 1,
        fromId: "800",
        content: "机器人会议",
        raw: { type: 2, fromType: 2, meeting: { kind: "invite", title: "机器人会议" } },
      }),
    );
    expect(
      store.messages({ op: "messages", accountId: "account-a", filter: "messages" }).messages,
    ).toHaveLength(2);
    expect(
      store.matters({ op: "matters", accountId: "account-a" }).matters?.map((m) => m.chatId),
    ).toEqual(expect.arrayContaining(["100", "700"]));

    await store.configure({
      accountId: "account-a",
      blockedChatIds: ["100"],
      blockedBotIds: ["800"],
    });
    const hiddenMessages = store.messages({
      op: "messages",
      accountId: "account-a",
      filter: "messages",
    });
    expect(hiddenMessages.messages).toEqual([]);
    expect(hiddenMessages.followedMessages).toEqual([]);
    expect(hiddenMessages.counts).toMatchObject({ messages: 0, bot_private: 0 });
    const hiddenMatters = store.matters({ op: "matters", accountId: "account-a" });
    expect(hiddenMatters.matters).toEqual([]);
    expect(hiddenMatters.followedMatters).toEqual([]);
    expect(hiddenMatters.counts).toMatchObject({ all: 0, meeting: 0, watched_group: 0 });

    await ingest(store, message({ messageId: "m2", content: "拉黑期间新消息" }));
    await ingest(
      store,
      message({
        messageId: "bot-new",
        chatId: "700",
        chatType: 1,
        fromId: "800",
        content: "拉黑期间机器人消息",
      }),
    );
    expect(
      store.messages({ op: "messages", accountId: "account-a", filter: "messages" }).messages,
    ).toEqual([]);

    await store.configure({ accountId: "account-a", blockedChatIds: [], blockedBotIds: [] });
    const restored = store.messages({
      op: "messages",
      accountId: "account-a",
      filter: "messages",
    });
    expect(restored.messages.map((m) => m.messageId).sort()).toEqual(["bot-old", "m1"]);
    expect(restored.followedMessages?.map((m) => m.messageId)).toEqual(["m1"]);
    expect(
      store.matters({ op: "matters", accountId: "account-a" }).matters?.map((m) => m.chatId),
    ).toEqual(expect.arrayContaining(["100", "700"]));
  });

  it("关注消息和关注事项返回最近的关注联系人内容，不包含未关注会话", async () => {
    const store = await setup();
    for (let index = 1; index <= 7; index++) {
      await ingest(
        store,
        message({
          messageId: `followed-${index}`,
          content: `关注消息 ${index}`,
          createTime: 1760000000000 + index,
        }),
      );
    }
    await ingest(
      store,
      message({
        messageId: "other",
        chatId: "101",
        fromId: "201",
        content: "未关注群消息",
        createTime: 1760000001000,
        raw: { type: 2, fromType: 1, meeting: { kind: "invite", title: "未关注会议" } },
      }),
    );
    const messages = store.messages({
      op: "messages",
      accountId: "account-a",
      filter: "messages",
    });
    expect(messages.followedMessages?.map((m) => m.messageId)).toEqual([
      "followed-7",
      "followed-6",
      "followed-5",
      "followed-4",
      "followed-3",
    ]);
    expect(messages.messages?.map((m) => m.messageId)).toContain("other");
    const matters = store.matters({ op: "matters", accountId: "account-a" });
    expect(matters.followedMatters?.map((m) => m.chatId)).toEqual(["100"]);
    expect(matters.matters?.map((m) => m.chatId).sort()).toEqual(["100", "101"]);
  });

  it("关注机器人后其私聊消息进入关注消息", async () => {
    const store = await setup();
    await store.conversation({
      accountId: "account-a",
      chatId: "700",
      chatType: "private",
      name: "机器人会话",
      counterpartId: "900",
    });
    await ingest(
      store,
      message({
        messageId: "followed-bot",
        chatId: "700",
        chatType: 1,
        fromId: "900",
        content: "机器人回复",
        raw: { type: 2, fromType: 2 },
      }),
    );
    const messages = store.messages({
      op: "messages",
      accountId: "account-a",
      filter: "messages",
    });
    expect(messages.followedMessages?.map((m) => m.messageId)).toEqual(["followed-bot"]);
  });
});
