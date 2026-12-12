import { expect, it } from "vitest";
import {
  resolveTaskReplyChat,
  taskAuthorityConfig,
  personalTaskEvent,
  readPersonalTaskHistory,
} from "./lark-task-identity-adapter.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

const user = { type: "user" as const, accountId: "account" };
const bot = { type: "bot" as const, botId: "bot" };
it("requires explicit cross-authority mappings and filters tagged pairs", () => {
  const config = { botId: "", readIdentity: user, replyIdentity: bot };
  expect(() => resolveTaskReplyChat(config, "123")).toThrow("映射");
  expect(
    resolveTaskReplyChat(
      {
        ...config,
        replyChatBindings: [
          {
            sourceChatId: "123",
            destinationChatId: "oc_wrong",
            readIdentity: bot,
            replyIdentity: user,
          },
          {
            sourceChatId: "123",
            destinationChatId: "oc_right",
            readIdentity: user,
            replyIdentity: bot,
          },
        ],
      },
      "123",
    ),
  ).toBe("oc_right");
  expect(resolveTaskReplyChat({ botId: "", readIdentity: user }, "123")).toBe("123");
});
it("keeps active edits authoritative after an identity roundtrip with a stale saved binding", () => {
  const config = {
    botId: "bot",
    readIdentity: user,
    delaySeconds: 42,
    listenChats: ["oc_old"],
    identityBindings: [{ identity: user, listenChats: ["123"], audienceAllowTree: null }],
  };
  expect(taskAuthorityConfig(config)).toEqual({ ...config, audienceAllowTree: null });
});
const message = (position: number): LarkIncomingMessage => ({
  messageId: String(position),
  chatId: "123",
  fromId: "456",
  type: 14,
  chatType: 3,
  content: "card text",
  rootId: "1",
  parentId: "2",
  threadId: "1",
  position,
  cid: "cid",
  atUserIds: ["789"],
  atMe: true,
  createTime: 1000 + position,
  raw: { card: "enriched" },
});
it.each([
  [{ fromType: 1, senderChatterType: 2 }, "app"],
  [{ fromType: 2, senderChatterType: 1 }, "user"],
  [{ fromType: 2 }, "app"],
  [{ fromType: 1 }, "user"],
  [{ fromType: 1, senderChatterType: 0 }, "user"],
  [{}, "user"],
])("uses verified sender identity and preserves the fallback for %j", (raw, senderType) => {
  expect(personalTaskEvent({ ...message(3), raw }).senderType).toBe(senderType);
});
it("normalizes enriched cards, mentions and source topic without open-id conversion", () => {
  const event = personalTaskEvent(message(3), "chat", "sender");
  expect(event).toMatchObject({
    chatId: "123",
    openId: "456",
    chatType: "group",
    messageType: "interactive",
    threadId: "1",
    parentMessageId: "2",
    text: "card text",
  });
  expect(event.rawMessage).toMatchObject({
    card: "enriched",
    position: 3,
    atUserIds: ["789"],
    chatType: 3,
  });
  expect(event.mentions).toEqual([
    { key: "789", openId: "789", userId: "789", appId: null, idType: "user_id", name: "789" },
  ]);
});
it("starts history from account-scoped latest position and excludes recalled/out-of-window messages", async () => {
  const calls: number[] = [];
  const client = {
    lookup: async () => ({
      chats: new Map([["123", { lastMessagePosition: 4 }]]),
      chatters: new Map(),
    }),
    history: async (_chat: string, before: number) => {
      calls.push(before);
      return before === 4 ? [message(4), { ...message(3), raw: { status: 2 } }] : [];
    },
  };
  const events = await readPersonalTaskHistory(
    client as unknown as Parameters<typeof readPersonalTaskHistory>[0],
    "123",
    { start: new Date(1002000), end: new Date(1003000) },
  );
  expect(calls).toEqual([4, 2]);
  expect(events).toEqual([]);
});
it("bounds thread history paging and filters the requested time window", async () => {
  const calls: number[] = [];
  const client = {
    threadHistory: async (_chat: string, _thread: string, before: number) => {
      calls.push(before);
      return before > 4 ? [message(4), message(3)] : [message(2), message(1)];
    },
  };
  const events = await readPersonalTaskHistory(
    client,
    "123",
    { start: new Date(1002000), end: new Date(1004000) },
    { threadId: "1", limit: 3 },
  );
  expect(calls).toHaveLength(2);
  expect(events.map((event) => event.messageId)).toEqual(["2", "3", "4"]);
});
it("includes old-topic new replies in shared scans without using the main-chat cursor", async () => {
  const calls: number[] = [];
  const client = {
    recentHistory: async (_chat: string, since: number) => {
      calls.push(since);
      return [message(3), message(4), { ...message(2), raw: { status: 2 } }, message(1)];
    },
    history: async () => {
      throw new Error("main-only history drops topic replies");
    },
  };
  const events = await readPersonalTaskHistory(client, "123", {
    start: new Date(1002000),
    end: new Date(1003000),
  });
  expect(calls).toEqual([1002000]);
  expect(events.map((event) => event.messageId)).toEqual(["3"]);
});
