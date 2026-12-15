import assert from "node:assert/strict";
import { test } from "node:test";
import { LarkSubstituteModeSchema, type LarkSubstituteMode } from "@getpaseo/protocol/messages";
import { LarkChannelService } from "../src/server/channels/lark/lark-channel-service.js";
import { personalTaskEvent } from "../src/server/channels/lark/lark-task-identity-adapter.js";
import type { NormalizedLarkMessageEvent } from "../src/server/channels/lark/lark-message-format.js";
import type { LarkIncomingMessage } from "../src/server/channels/lark/user-session/protocol/proto.js";

const now = 1800000000000;
const mode = LarkSubstituteModeSchema.parse({
  id: "oncall-mode",
  name: "oncall处理",
  botId: "",
  enabled: true,
  readIdentity: { type: "user", accountId: "account" },
  disclosure: {},
  target: { kind: "workspace", provider: "claude", cwd: "/tmp", workspaceId: null },
  createdAt: new Date(now).toISOString(),
  updatedAt: new Date(now).toISOString(),
});
const window = { start: new Date(now - 1000), end: new Date(now + 1000) };
interface HistoryService {
  taskHistory(
    config: LarkSubstituteMode,
    event: NormalizedLarkMessageEvent,
    range: typeof window,
  ): Promise<NormalizedLarkMessageEvent[]>;
}
function source(chatType: number, rootId = "", parentId = ""): LarkIncomingMessage {
  return {
    messageId: "100",
    chatId: "10",
    fromId: "2",
    type: 4,
    chatType,
    content: "oncall question",
    createTime: now,
    position: 56,
    cid: "",
    atUserIds: [],
    atMe: false,
    rootId,
    parentId,
    threadId: rootId || "100",
    raw: {},
  };
}
for (const chatType of [1, 2]) {
  test(`reads chat history for a self-ID placeholder in chat type ${chatType}`, async () => {
    const message = source(chatType);
    const calls: string[] = [];
    const service: HistoryService = Object.assign(Object.create(LarkChannelService.prototype), {
      userIdentity: {
        runtime: {
          requireConnection: () => ({
            client: {
              lookup: async () => ({
                chats: new Map([["10", { id: "10", type: 2, chatMode: 0 }]]),
                chatters: new Map(),
              }),
              recentHistory: async (chatId: string, since: number) => {
                calls.push("chat");
                assert.equal(chatId, "10");
                assert.equal(since, window.start.getTime());
                return [message];
              },
              threadHistory: async () => {
                calls.push("thread");
                throw new Error("话题详情未读取成功，请重试。");
              },
            },
          }),
        },
      },
    });
    const event = personalTaskEvent(message);
    const result = await service.taskHistory(mode, event, window);
    assert.deepEqual(
      result.map((entry) => entry.messageId),
      ["100"],
    );
    assert.deepEqual(calls, ["chat"]);
    assert.equal(event.threadId, "100");
  });
}
for (const [chatType, rootId, parentId] of [
  [3, "", ""],
  [0, "", ""],
  [2, "90", "90"],
  [2, "100", ""],
  [2, "", "90"],
] as const) {
  test(`preserves topic history for ${chatType}/${rootId}/${parentId}`, async () => {
    const message = source(chatType, rootId, parentId);
    const calls: string[] = [];
    const service: HistoryService = Object.assign(Object.create(LarkChannelService.prototype), {
      userIdentity: {
        runtime: {
          requireConnection: () => ({
            client: {
              recentHistory: async () => {
                calls.push("chat");
                return [message];
              },
              threadHistory: async (chatId: string, threadId: string, before: number) => {
                calls.push("thread");
                assert.equal(chatId, "10");
                assert.equal(threadId, message.threadId);
                assert.equal(before, Number.MAX_SAFE_INTEGER);
                throw new Error("话题详情未读取成功，请重试。");
              },
            },
          }),
        },
      },
    });
    await assert.rejects(service.taskHistory(mode, personalTaskEvent(message), window), {
      message: "话题详情未读取成功，请重试。",
    });
    assert.deepEqual(calls, ["thread"]);
  });
}

test("preserves chat permission errors instead of returning empty context", async () => {
  const failure = new Error("会话不可见");
  const service: HistoryService = Object.assign(Object.create(LarkChannelService.prototype), {
    userIdentity: {
      runtime: {
        requireConnection: () => ({
          client: {
            lookup: async () => ({
              chats: new Map([["10", { id: "10", type: 2, chatMode: 0 }]]),
              chatters: new Map(),
            }),
            recentHistory: async () => {
              throw failure;
            },
          },
        }),
      },
    },
  });
  await assert.rejects(service.taskHistory(mode, personalTaskEvent(source(2)), window), failure);
});

for (const chatMode of [2, 3, undefined]) {
  test(`requires ordinary group metadata before ignoring a placeholder: ${chatMode}`, async () => {
    const calls: string[] = [];
    const service: HistoryService = Object.assign(Object.create(LarkChannelService.prototype), {
      userIdentity: {
        runtime: {
          requireConnection: () => ({
            client: {
              lookup: async () => ({
                chats: new Map(
                  chatMode === undefined ? [] : [["10", { id: "10", type: 2, chatMode }]],
                ),
                chatters: new Map(),
              }),
              recentHistory: async () => {
                calls.push("chat");
                return [source(2)];
              },
              threadHistory: async () => {
                calls.push("thread");
                throw new Error("话题详情未读取成功，请重试。");
              },
            },
          }),
        },
      },
    });
    await assert.rejects(service.taskHistory(mode, personalTaskEvent(source(2)), window), {
      message: "话题详情未读取成功，请重试。",
    });
    assert.deepEqual(calls, ["thread"]);
  });
}
