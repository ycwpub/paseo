import { test, expect, vi } from "vitest";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import {
  createPersonalAgentHistoryTransport,
  resolvePersonalAgentHistoryScope,
} from "./lark-personal-agent-history.js";

test.each([0, 1])(
  "ordinary group placeholder defaults to group after metadata verification: %s",
  async (chatMode) => {
    const client = {
      lookup: async () => ({
        chats: new Map([["group", { id: "group", type: 2, chatMode }]]),
        chatters: new Map(),
      }),
    };
    expect(
      await resolvePersonalAgentHistoryScope(client as never, {
        chatId: "group",
        chatType: 2,
        messageId: "source",
        threadId: "source",
        rootId: "",
        parentId: "",
      }),
    ).toBe("group");
  },
);

test.each([2, 3, undefined])(
  "topic or unknown metadata preserves topic scope: %s",
  async (chatMode) => {
    const client = {
      lookup: async () => ({
        chats: new Map(
          chatMode === undefined ? [] : [["group", { id: "group", type: 2, chatMode }]],
        ),
        chatters: new Map(),
      }),
    };
    expect(
      await resolvePersonalAgentHistoryScope(client as never, {
        chatId: "group",
        chatType: 2,
        messageId: "source",
        threadId: "source",
        rootId: "",
        parentId: "",
      }),
    ).toBe("topic");
  },
);

const source = {
  messageId: "source",
  chatId: "chat",
  threadId: "topic-a",
  rootId: "root-a",
  parentId: "root-a",
  chatType: 2,
  position: 5,
  createTime: 1000,
  raw: {},
  content: "question",
  fromId: "other-user",
  type: 4,
  atMe: false,
  atUserIds: [],
  cid: "",
} as LarkIncomingMessage;
const reply = {
  ...source,
  messageId: "reply",
  threadId: "topic-b",
  rootId: "root-b",
  position: 0,
  createTime: 2000,
};
const client = (overrides: Partial<LarkProtocolClientLike>): LarkProtocolClientLike => ({
  start: vi.fn(),
  stop: vi.fn(),
  reconnect: vi.fn(),
  sendText: vi.fn(),
  ...overrides,
});

test("autonomous topic uses native root-aware pages and opaque cursors", async () => {
  const read = vi.fn(async () => ({ messages: [reply], nextToken: "root-page-cursor" }));
  const protocol = client({
    threadHistoryPage: read,
    threadHistory: vi.fn(async () => {
      throw new Error("legacy path");
    }),
  });
  const transport = createPersonalAgentHistoryTransport(protocol, source);
  const result = await transport.list({
    chatId: "chat",
    threadId: "topic-b",
    scope: "topic",
    beforeTime: 3000000,
    token: "opaque-cursor",
    limit: 1,
  });
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({
      chatId: "chat",
      threadId: "topic-b",
      token: "opaque-cursor",
      limit: 1,
    }),
  );
  expect(result.items).toHaveLength(1);
  expect(result.nextToken).toBe("root-page-cursor");
});

test("autonomous group pages include replies after the task source and preserve native cursors", async () => {
  const protocol = client({
    groupHistoryPage: vi.fn(async () => ({ messages: [reply], nextToken: "next" })),
  });
  const transport = createPersonalAgentHistoryTransport(protocol, source);
  const result = await transport.list({
    chatId: "chat",
    threadId: null,
    scope: "group",
    beforeTime: 3000000,
    limit: 1,
  });
  expect(result.items).toMatchObject([{ message_id: "reply", thread_id: "topic-b" }]);
  expect(result.nextToken).toBe("next");
});

test("explicit topic checks native ownership and includes position zero", async () => {
  const read = vi.fn(async () => [reply]);
  const transport = createPersonalAgentHistoryTransport(client({ threadHistory: read }), source);
  const result = await transport.list({
    chatId: "chat",
    threadId: "topic-b",
    scope: "topic",
    beforeTime: 3000000,
    limit: 1,
  });
  expect(read).toHaveBeenCalledWith("chat", "topic-b", Number.MAX_SAFE_INTEGER, 1, undefined, true);
  expect(result.items).toHaveLength(1);
  expect(result.nextToken).toBeNull();
});

test("full message access is limited to the source chat, not its original topic/time", async () => {
  const transport = createPersonalAgentHistoryTransport(
    client({ messagesByIds: vi.fn(async () => [reply]) }),
    source,
  );
  expect(await transport.get("reply", false)).toMatchObject({ message_id: "reply" });
  const foreign = createPersonalAgentHistoryTransport(
    client({ messagesByIds: vi.fn(async () => [{ ...reply, chatId: "foreign" }]) }),
    source,
  );
  expect(await foreign.get("reply", false)).toBeNull();
});

test("account changes interrupt network reads", async () => {
  let active = true;
  const protocol = client({
    groupHistoryPage: vi.fn(async () => {
      active = false;
      return { messages: [], nextToken: null };
    }),
  });
  const transport = createPersonalAgentHistoryTransport(protocol, source, () => {
    if (!active) throw new Error("account changed");
  });
  await expect(
    transport.list({
      chatId: "chat",
      threadId: null,
      scope: "group",
      beforeTime: 3000000,
      limit: 1,
    }),
  ).rejects.toThrow("account changed");
});
