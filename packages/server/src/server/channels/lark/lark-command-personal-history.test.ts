import { expect, test, vi } from "vitest";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import {
  createPersonalCommandHistoryTransport,
  personalCommandHistoryScope,
  validatePersonalCommandHistoryScope,
} from "./lark-command-personal-history.js";
import { LarkInvocationHistoryReader } from "./lark-invocation-history.js";
import type { LarkInvocationContext } from "./lark-invocation-context.js";
import { Readable } from "node:stream";

const now = 1_800_000_000_000;
function message(input: Partial<LarkIncomingMessage> = {}): LarkIncomingMessage {
  return {
    messageId: "100",
    chatId: "200",
    fromId: "123",
    type: 2,
    chatType: 2,
    content: "问题正文",
    rootId: "10",
    parentId: "10",
    threadId: "10",
    position: 5,
    cid: "",
    atUserIds: [],
    atMe: false,
    createTime: now,
    raw: { fromType: 1 },
    ...input,
  };
}
function client(input: Partial<LarkProtocolClientLike> = {}): LarkProtocolClientLike {
  return {
    start: vi.fn(),
    stop: vi.fn(),
    reconnect: vi.fn(),
    sendText: vi.fn(),
    messagesByIds: vi.fn(async () => []),
    history: vi.fn(async () => []),
    threadHistory: vi.fn(async () => []),
    ...input,
  };
}
function reader(source: LarkIncomingMessage, protocol: LarkProtocolClientLike) {
  const scope = personalCommandHistoryScope(source);
  const context = {
    ...scope,
    invocationId: "e10f5276-53b7-455f-bc77-8a82e885fc9c",
    agentId: "agent",
    receivingBotId: "",
    receivingAppId: "",
    historyBotId: "",
    historyAppId: "",
    userId: "123",
    chatId: source.chatId,
    messageId: source.messageId,
    quotedMessageId: null,
    beforeTime: now,
    expiresAt: now + 1000,
    historyScope: scope.threadId ? "topic" : "chat",
  } as LarkInvocationContext;
  return new LarkInvocationHistoryReader(
    context,
    createPersonalCommandHistoryTransport(protocol, source),
  );
}

test("topic history includes its root and filters foreign chats, topics, deleted and future messages", async () => {
  const source = message();
  const protocol = client({
    messagesByIds: vi.fn(async () => [
      message({
        messageId: "10",
        content: "根问题",
        threadId: "",
        rootId: "",
        parentId: "",
        position: 80,
        createTime: now - 5000,
      }),
    ]),
    threadHistory: vi.fn(async () => [
      message({ messageId: "90", position: 4 }),
      message({ messageId: "foreign-chat", chatId: "201" }),
      message({ messageId: "foreign-topic", threadId: "11", rootId: "11" }),
      message({ messageId: "future", createTime: now + 1 }),
      message({ messageId: "deleted", raw: { status: 2 } }),
    ]),
  });
  const history = reader(source, protocol);
  const index = await history.index();
  expect(index.messages.map((m) => m.messageId)).toEqual(["90", "10"]);
  expect((await history.message("10")).representations).toHaveLength(2);
  expect(protocol.threadHistory).toHaveBeenCalledWith("200", "10", 5, 30);
  expect(protocol.history).not.toHaveBeenCalled();
});

test.each([1, 2])(
  "chat type %s reads only the source chat; private pseudo topic is ignored",
  async (chatType) => {
    const source = message({
      chatType,
      rootId: "",
      parentId: "",
      threadId: chatType === 1 ? "100" : "",
    });
    const protocol = client({
      history: vi.fn(async () => [
        message({ messageId: "90", threadId: "", rootId: "", parentId: "", position: 4 }),
      ]),
    });
    expect(personalCommandHistoryScope(source).threadId).toBeNull();
    expect((await reader(source, protocol).index()).messages.map((m) => m.messageId)).toEqual([
      "90",
    ]);
    expect(protocol.history).toHaveBeenCalledWith("200", 5, 30);
    expect(protocol.threadHistory).not.toHaveBeenCalled();
  },
);

test("topic read failure never reads the group", async () => {
  const protocol = client({
    threadHistory: vi.fn(async () => {
      throw new Error("unavailable");
    }),
  });
  await expect(reader(message(), protocol).index()).rejects.toThrow("thread_history_unavailable");
  expect(protocol.history).not.toHaveBeenCalled();
});

test.each([
  { rootId: "10", threadId: "10", parentId: "10" },
  { rootId: "", threadId: "10", parentId: "" },
  { rootId: "10", threadId: "100", parentId: "10" },
])("private real topic is preserved: %j", async (topic) => {
  const source = message({ chatType: 1, ...topic });
  const protocol = client({
    messagesByIds: vi.fn(async () => [message({ messageId: "10", createTime: now - 100 })]),
    threadHistory: vi.fn(async () => [message({ messageId: "90", position: 4, ...topic })]),
  });
  expect(personalCommandHistoryScope(source)).toEqual({
    threadId: topic.threadId,
    rootMessageId: topic.rootId || null,
    parentMessageId: topic.parentId || null,
  });
  expect((await reader(source, protocol).index()).messages.some((m) => m.messageId === "90")).toBe(
    true,
  );
  expect(protocol.history).not.toHaveBeenCalled();
});

test("private parent without a resolved topic cannot read chat history", async () => {
  const protocol = client();
  await expect(
    reader(message({ chatType: 1, rootId: "", threadId: "", parentId: "10" }), protocol).index(),
  ).rejects.toThrow("history_scope_unresolved");
  expect(protocol.history).not.toHaveBeenCalled();
});

test("a legacy frozen self-ID private thread is normalized without discarding a real topic", () => {
  const source = message({ chatType: 1, rootId: "", parentId: "", threadId: "100" });
  const execution = { messageId: "100", chatId: "200", rootId: null, threadId: "100" };
  expect(validatePersonalCommandHistoryScope(source, execution)).toEqual({
    threadId: null,
    rootMessageId: null,
    parentMessageId: null,
  });
  expect(() =>
    validatePersonalCommandHistoryScope({ ...source, threadId: "10" }, execution),
  ).toThrow("冻结执行不匹配");
});

test("pagination keeps positions within the original topic", async () => {
  const protocol = client({
    threadHistory: vi.fn(async (_chat, _thread, position) => [
      message({ messageId: String(position), position, createTime: now - (10 - position) }),
    ]),
  });
  const history = reader(message({ rootId: "", parentId: "" }), protocol);
  const first = await history.index({ limit: 1 });
  const second = await history.index({ limit: 1, cursor: first.nextCursor! });
  expect(first.messages[0]?.messageId).toBe("5");
  expect(second.messages[0]?.messageId).toBe("4");
  expect(protocol.threadHistory).toHaveBeenLastCalledWith("200", "10", 4, 1);
});

test("reserving a root slot does not lose a displaced topic reply", async () => {
  const replies = [4, 3, 2, 1].map((position) =>
    message({ messageId: String(position), position, createTime: now - (6 - position) }),
  );
  const protocol = client({
    messagesByIds: vi.fn(async () => [
      message({ messageId: "10", position: 80, createTime: now - 100 }),
    ]),
    threadHistory: vi.fn(async (_chat, _thread, position, limit) =>
      replies.filter((reply) => reply.position <= position).slice(0, limit),
    ),
  });
  const history = reader(message(), protocol);
  const first = await history.index({ limit: 2 });
  const second = await history.index({ limit: 2, cursor: first.nextCursor! });
  const third = await history.index({ limit: 2, cursor: second.nextCursor! });
  expect(
    [...first.messages, ...second.messages, ...third.messages].map((entry) => entry.messageId),
  ).toEqual(["4", "10", "3", "2", "1"]);
});

test("full messages and attachment keys stay in scope and preserve personal card bodies", async () => {
  const card = message({
    messageId: "90",
    type: 14,
    raw: {
      content:
        '{"richText":{"elements":{"img":{"tag":2,"property":{"token":"img"}},"text":{"text":"完整卡片"}}}}',
    },
  });
  const protocol = client({
    messagesByIds: vi.fn(async (ids) =>
      ids.map((id) => (id === "90" ? card : message({ messageId: id, chatId: "foreign" }))),
    ),
    downloadResource: vi.fn(async () => Readable.from(["image"])),
  });
  const history = reader(message(), protocol);
  expect(JSON.stringify(await history.message("90"))).toContain("完整卡片");
  await expect(history.message("foreign")).rejects.toThrow();
  await expect(history.attachment("90", "foreign-key")).rejects.toThrow();
  expect(protocol.downloadResource).not.toHaveBeenCalled();
  expect((await history.attachment("90", "img")).bytes.toString()).toBe("image");
});

test("streaming messages are omitted and a changed account interrupts the read", async () => {
  let active = true;
  const protocol = client({
    history: vi.fn(async () => {
      active = false;
      return [];
    }),
  });
  const source = message({ chatType: 1, rootId: "", threadId: "100", parentId: "" });
  const transport = createPersonalCommandHistoryTransport(protocol, source, () => {
    if (!active) throw new Error("account changed");
  });
  await expect(
    transport.list({ chatId: "200", threadId: null, beforeTime: now, limit: 30 }),
  ).rejects.toThrow("account changed");
  const streaming = reader(
    source,
    client({
      history: vi.fn(async () => [
        message({ messageId: "90", position: 1, raw: { cardStreaming: true } }),
      ]),
    }),
  );
  expect((await streaming.index()).messages).toEqual([]);
});

test("an unresolved source can be bound while the initial topic reader reports failure", () => {
  const source = message({ rootId: "", threadId: "", parentId: "unknown" });
  expect(
    validatePersonalCommandHistoryScope(source, {
      messageId: source.messageId,
      chatId: source.chatId,
      rootId: null,
      threadId: null,
    }),
  ).toMatchObject({ parentMessageId: "unknown", threadId: null });
});
