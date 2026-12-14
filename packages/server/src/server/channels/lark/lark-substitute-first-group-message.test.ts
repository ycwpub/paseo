import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, it, vi } from "vitest";
import {
  LarkSubstituteModeSchema,
  type LarkSubstituteMode,
  type LarkSubstituteTask,
} from "@getpaseo/protocol/messages";
import type { LarkTaskIdentitySnapshot } from "@getpaseo/protocol/channel/lark/task-identity";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import type { MatchedLarkSubstituteMode } from "./lark-substitute-rule-matcher.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

interface Harness {
  admitIdentitySubstitute(
    mode: LarkSubstituteMode,
    event: NormalizedLarkMessageEvent,
    source: "listener" | "scan",
  ): Promise<boolean>;
  executeIdentitySubstitute(
    task: LarkSubstituteTask,
    event: NormalizedLarkMessageEvent,
  ): Promise<void>;
  resolveMatchedSubstituteMode(input: {
    modeId: string;
    botId: string;
    appId: string;
    event: NormalizedLarkMessageEvent;
  }): Promise<MatchedLarkSubstituteMode | null>;
}

async function fixture(kind: "user" | "bot") {
  const home = await mkdtemp(path.join(os.tmpdir(), "lark-first-group-"));
  const owner = kind === "user" ? "100" : "ou_owner";
  const chatId = kind === "user" ? "200" : "oc_group";
  const read =
    kind === "user"
      ? { type: "user" as const, accountId: "account" }
      : { type: "bot" as const, botId: "bot" };
  const now = new Date().toISOString();
  const mode = LarkSubstituteModeSchema.parse({
    id: "mode",
    name: "oncall处理",
    enabled: true,
    botId: "bot",
    readIdentity: read,
    replyIdentity: read,
    taskListScope: "group_whitelist",
    delaySeconds: 600,
    disclosure: {},
    audienceAllowTree: {
      id: "allow",
      type: "and",
      children: [
        {
          id: "name",
          type: "leaf",
          scope: "conversation",
          rule: { id: "name", type: "group_name_regex", pattern: "P[0123]" },
        },
        {
          id: "first",
          type: "leaf",
          scope: "conversation",
          rule: { id: "first", type: "group_first_message_regex", pattern: "【问题标签】" },
        },
      ],
    },
    target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
    createdAt: now,
    updatedAt: now,
  });
  const identity: LarkTaskIdentitySnapshot = { read, reply: read, configUpdatedAt: now };
  const tasks = await LarkSubstituteTaskStore.open(home);
  const event: NormalizedLarkMessageEvent = {
    eventId: "event",
    messageId: "message",
    chatId,
    chatType: "group",
    messageType: "text",
    openId: kind === "user" ? "101" : "ou_sender",
    unionId: null,
    displayName: "对方",
    topicName: "【P3】【处理中】订单",
    text: "@本人 含补贴的港澳0元单财经卡单，辛苦看下如何处理",
    mentions: [
      { key: owner, openId: owner, userId: null, appId: null, idType: "open_id", name: "本人" },
    ],
    threadId: null,
    rootMessageId: null,
    createTime: Date.now(),
  };
  const personal: LarkIncomingMessage[] = [
    {
      messageId: "first-system",
      chatId,
      chatType: 2,
      type: 6,
      fromId: "1",
      createTime: 1,
      content: "[系统消息]",
      rootId: "",
      parentId: "",
      threadId: "",
      position: 1,
      cid: "",
      atUserIds: [],
      atMe: false,
      raw: { status: 1 },
    },
    {
      messageId: "first-card",
      chatId,
      chatType: 2,
      type: 14,
      fromId: "102",
      createTime: 2,
      content: "【问题标签】结算咨询",
      rootId: "",
      parentId: "",
      threadId: "",
      position: 2,
      cid: "",
      atUserIds: [],
      atMe: false,
      raw: { status: 1 },
    },
  ];
  const api: unknown[] = [
    {
      message_id: "first-system",
      msg_type: "system",
      body: { content: JSON.stringify({ text: "创建了群聊" }) },
    },
    {
      message_id: "first-card",
      msg_type: "interactive",
      body: {
        content: JSON.stringify({
          elements: [{ tag: "markdown", content: "【问题标签】结算咨询" }],
        }),
      },
    },
  ];
  const history = vi.fn(async (_id: string, before: number, limit: number) =>
    personal.filter((m) => m.position <= before && m.position > before - limit),
  );
  const listChatMessages = vi.fn(
    async (_config: unknown, _id: string, options?: { pageSize?: number }) =>
      api.slice(0, options?.pageSize ?? api.length),
  );
  const listChatMessagesAsUser = vi.fn(
    async (_config: unknown, _id: string, options?: { pageSize?: number }, _token?: string) =>
      api.slice(0, options?.pageSize ?? api.length),
  );
  const getValidUserAccessToken = vi.fn(async () => "user-token");
  const schedule = vi.fn();
  const dispatch = vi.fn();
  const bot = { id: "bot", config: { appId: "cli_app" } };
  const directory = {
    chats: [{ appId: "cli_app", chatId, groupId: chatId, name: event.topicName, updatedAt: now }],
    users: [],
  };
  const service: Harness = Object.assign(Object.create(LarkChannelService.prototype), {
    logger: pino({ level: "silent" }),
    store: { getBot: () => bot },
    requireStoredBot: () => bot,
    directoryService: { getState: () => directory },
    substituteModeStore: { get: () => mode },
    substituteTaskStore: tasks,
    captureTaskIdentity: () => identity,
    requireTaskIdentity: () => {},
    scheduleIdentitySubstitute: schedule,
    dispatchNativeIdentitySubstitute: dispatch,
    usesBotSubstituteTransport: () => false,
    taskReplyFingerprint: () => "fingerprint",
    adapter: { listChatMessages, listChatMessagesAsUser },
    userOAuthService: {
      getStatus: () => ({ authorized: true, openId: owner, displayName: "本人", email: null }),
      getValidUserAccessToken,
    },
    userIdentity: {
      runtime: {
        requireConnection: () => ({
          account: { userId: owner, name: "本人", region: "feishu", version: 1 },
          client: {
            history,
            lookup: async () => ({
              chats: new Map([
                [
                  chatId,
                  {
                    id: chatId,
                    name: event.topicName,
                    type: 2,
                    lastMessagePosition: personal.length,
                  },
                ],
              ]),
              chatters: new Map([[event.openId, { id: event.openId, name: "对方", type: 1 }]]),
            }),
          },
        }),
      },
    },
  });
  return {
    home,
    service,
    mode,
    event,
    tasks,
    schedule,
    dispatch,
    history,
    listChatMessages,
    listChatMessagesAsUser,
    getValidUserAccessToken,
    personal,
    api,
  };
}

it.each([
  ["user", "listener"],
  ["user", "scan"],
  ["bot", "listener"],
  ["bot", "scan"],
] as const)(
  "admits %s %s messages using the first content after a system message",
  async (kind, source) => {
    const h = await fixture(kind);
    try {
      expect(await h.service.admitIdentitySubstitute(h.mode, h.event, source)).toBe(true);
      expect(h.tasks.list()).toHaveLength(1);
      expect(h.tasks.list()[0]).toMatchObject({ status: "pending", messageId: "message" });
      expect(h.schedule).toHaveBeenCalledTimes(1);
      expect(kind === "user" ? h.history : h.listChatMessages).toHaveBeenCalledTimes(1);
    } finally {
      await rm(h.home, { recursive: true, force: true });
    }
  },
);

it("uses first content in the original bot listener matching path", async () => {
  const h = await fixture("bot");
  try {
    const match = await h.service.resolveMatchedSubstituteMode({
      modeId: h.mode.id,
      botId: "bot",
      appId: "cli_app",
      event: h.event,
    });
    expect(match?.mode.id).toBe(h.mode.id);
    expect(h.listChatMessages).toHaveBeenCalledTimes(1);
  } finally {
    await rm(h.home, { recursive: true, force: true });
  }
});

it.each(["user", "bot"] as const)(
  "retains the %s first-message rule during task retry",
  async (kind) => {
    const h = await fixture(kind);
    try {
      expect(await h.service.admitIdentitySubstitute(h.mode, h.event, "scan")).toBe(true);
      const task = h.tasks.list()[0]!;
      await h.service.executeIdentitySubstitute(task, h.event);
      expect(h.dispatch).toHaveBeenCalledTimes(1);
      expect(h.tasks.get(task.id)?.status).toBe("pending");
    } finally {
      await rm(h.home, { recursive: true, force: true });
    }
  },
);

it.each(["user", "bot"] as const)(
  "does not search later %s content to satisfy the first-message rule",
  async (kind) => {
    const h = await fixture(kind);
    try {
      h.personal.splice(1, 0, { ...h.personal[1]!, type: 4, content: "日常闲聊", position: 2 });
      h.personal[2]!.position = 3;
      h.api.splice(1, 0, {
        message_id: "first-text",
        msg_type: "text",
        body: { content: JSON.stringify({ text: "日常闲聊" }) },
      });
      expect(await h.service.admitIdentitySubstitute(h.mode, h.event, "scan")).toBe(false);
      expect(h.tasks.list()).toHaveLength(0);
      expect(h.schedule).not.toHaveBeenCalled();
    } finally {
      await rm(h.home, { recursive: true, force: true });
    }
  },
);

it.each(["user", "bot"] as const)(
  "reads %s content beyond a full page of system messages",
  async (kind) => {
    const h = await fixture(kind);
    try {
      const card = h.personal[1]!;
      const apiCard = h.api[1]!;
      h.personal.splice(
        0,
        h.personal.length,
        ...Array.from({ length: 100 }, (_, i) => ({
          ...card,
          messageId: `system-${i}`,
          type: 6,
          content: "[系统消息]",
          position: i + 1,
        })),
        { ...card, position: 101 },
      );
      h.api.splice(
        0,
        h.api.length,
        ...Array.from({ length: 100 }, (_, i) => ({
          message_id: `system-${i}`,
          msg_type: "system",
          body: { content: JSON.stringify({ text: "创建了群聊" }) },
        })),
        apiCard,
      );
      expect(await h.service.admitIdentitySubstitute(h.mode, h.event, "scan")).toBe(true);
      expect(kind === "user" ? h.history : h.listChatMessages).toHaveBeenCalledTimes(2);
    } finally {
      await rm(h.home, { recursive: true, force: true });
    }
  },
);

it.each(["user", "bot"] as const)(
  "ignores blank and withdrawn %s content before the first card",
  async (kind) => {
    const h = await fixture(kind);
    try {
      const card = h.personal[1]!;
      h.personal.splice(
        1,
        0,
        { ...card, type: 4, content: "   ", position: 2 },
        { ...card, type: 4, content: "闲聊", position: 3, raw: { status: 2 } },
      );
      h.personal[3]!.position = 4;
      h.api.splice(
        1,
        0,
        {
          message_id: "blank",
          msg_type: "text",
          body: { content: JSON.stringify({ text: "   " }) },
        },
        {
          message_id: "withdrawn",
          msg_type: "text",
          deleted: true,
          body: { content: JSON.stringify({ text: "闲聊" }) },
        },
      );
      expect(await h.service.admitIdentitySubstitute(h.mode, h.event, "scan")).toBe(true);
    } finally {
      await rm(h.home, { recursive: true, force: true });
    }
  },
);

it.each(["user", "bot"] as const)(
  "keeps %s history failures from creating or scheduling tasks",
  async (kind) => {
    const h = await fixture(kind);
    try {
      if (kind === "user") h.history.mockRejectedValue(new Error("history unavailable"));
      else h.listChatMessages.mockRejectedValue(new Error("history unavailable"));
      expect(await h.service.admitIdentitySubstitute(h.mode, h.event, "scan")).toBe(false);
      expect(h.tasks.list()).toHaveLength(0);
      expect(h.schedule).not.toHaveBeenCalled();
    } finally {
      await rm(h.home, { recursive: true, force: true });
    }
  },
);

it.each(["user", "bot"] as const)(
  "does not read %s first content when the owner is not mentioned",
  async (kind) => {
    const h = await fixture(kind);
    try {
      expect(
        await h.service.admitIdentitySubstitute(h.mode, { ...h.event, mentions: [] }, "scan"),
      ).toBe(false);
      expect(h.history).not.toHaveBeenCalled();
      expect(h.listChatMessages).not.toHaveBeenCalled();
    } finally {
      await rm(h.home, { recursive: true, force: true });
    }
  },
);

it.each(["user", "bot"] as const)(
  "rejects %s groups containing only system or empty messages",
  async (kind) => {
    const h = await fixture(kind);
    try {
      h.personal.splice(1);
      h.api.splice(1);
      expect(await h.service.admitIdentitySubstitute(h.mode, h.event, "scan")).toBe(false);
      expect(h.tasks.list()).toHaveLength(0);
      expect(h.schedule).not.toHaveBeenCalled();
    } finally {
      await rm(h.home, { recursive: true, force: true });
    }
  },
);

it("preserves user OAuth history fallback for bots outside the group", async () => {
  const h = await fixture("bot");
  try {
    h.listChatMessages.mockRejectedValue(
      new Error("Lark API error: Bot/User can NOT be out of the chat. (code: 230002)"),
    );
    expect(await h.service.admitIdentitySubstitute(h.mode, h.event, "scan")).toBe(true);
    expect(h.listChatMessagesAsUser).toHaveBeenCalledWith(
      expect.anything(),
      h.event.chatId,
      { pageSize: 100, sortType: "ByCreateTimeAsc" },
      "user-token",
    );
    expect(h.getValidUserAccessToken).toHaveBeenCalledWith("cli_app", [
      "im:message.group_msg:get_as_user",
    ]);
  } finally {
    await rm(h.home, { recursive: true, force: true });
  }
});

it.each(["user", "bot"] as const)(
  "does not fetch first group content for %s private messages",
  async (kind) => {
    const h = await fixture(kind);
    try {
      const mode = {
        ...h.mode,
        audienceAllowTree: {
          id: "private",
          type: "leaf" as const,
          scope: "conversation" as const,
          rule: { id: "private", type: "private" as const },
        },
      };
      expect(
        await h.service.admitIdentitySubstitute(
          mode,
          { ...h.event, chatType: "p2p", mentions: [] },
          "scan",
        ),
      ).toBe(true);
      expect(h.history).not.toHaveBeenCalled();
      expect(h.listChatMessages).not.toHaveBeenCalled();
    } finally {
      await rm(h.home, { recursive: true, force: true });
    }
  },
);
