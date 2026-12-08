import { describe, expect, test } from "vitest";
import type { LarkGroupMessageProcessor } from "@getpaseo/protocol/messages";

import {
  normalizeLarkApiMessage,
  normalizeLarkMessageEvent,
  type NormalizedLarkMessageEvent,
} from "./lark-message-format.js";
import {
  matchLarkGroupMessageProcessor,
  resolveLarkGroupMessageProcessorSenderKind,
  selectLarkGroupMessageProcessorScanChats,
} from "./lark-group-message-processor-matcher.js";

function processor(): LarkGroupMessageProcessor {
  return {
    id: "processor-1",
    name: "研发群自动答疑",
    enabled: true,
    botId: "bot-1",
    realtime: { enabled: true, delaySeconds: 60 },
    scan: {
      enabled: true,
      intervalMinutes: 30,
      lookbackMinutes: 60,
      excludeRecentMinutes: 10,
    },
    context: { previousMessageCount: 10, followingMessageCount: 10 },
    replyPrompt: "回答问题",
    autoArchiveAgent: true,
    target: {
      kind: "workspace",
      cwd: "/tmp/project",
      workspaceId: null,
      projectId: null,
    },
    createdAt: "2026-10-13T00:00:00.000Z",
    updatedAt: "2026-10-13T00:00:00.000Z",
  };
}

function event(overrides: Partial<NormalizedLarkMessageEvent> = {}): NormalizedLarkMessageEvent {
  return {
    eventId: "event-1",
    messageId: "message-1",
    rootMessageId: null,
    parentMessageId: null,
    threadId: null,
    chatId: "oc_research",
    chatType: "group",
    openId: "ou_alice",
    unionId: null,
    senderType: "user",
    senderAppId: null,
    displayName: "Alice",
    text: "线上支付失败，应该怎么排查？",
    mentions: [],
    createTime: Date.parse("2026-10-13T00:00:00.000Z"),
    topicName: "支付问题",
    ...overrides,
  };
}

describe("resolveLarkGroupMessageProcessorSenderKind", () => {
  test("maps app/bot sender types and defaults the rest to human", () => {
    expect(resolveLarkGroupMessageProcessorSenderKind(event({ senderType: "app" }))).toBe("app");
    expect(resolveLarkGroupMessageProcessorSenderKind(event({ senderType: "bot" }))).toBe("bot");
    expect(resolveLarkGroupMessageProcessorSenderKind(event({ senderType: "user" }))).toBe("human");
    expect(resolveLarkGroupMessageProcessorSenderKind(event({ senderType: null }))).toBe("human");
  });
});

describe("matchLarkGroupMessageProcessor", () => {
  test("provides the same message context to Python user and conversation rules", async () => {
    const value = processor();
    value.audienceAllowRuleGroups = [
      {
        id: "python",
        conversationRules: [
          {
            id: "chat",
            type: "python",
            script:
              "result = value == 'oc_research' and message_content.get('level') == 'critical' and '支付' in message_text",
          },
        ],
        userRules: [
          {
            id: "user",
            type: "python",
            script:
              "result = value == 'ou_alice' and message.get('message_id') == 'message-1' and '支付' in message_text",
          },
        ],
      },
    ];
    const input = {
      processor: value,
      event: event({
        rawMessage: { message_id: "message-1", content: '{"level":"critical"}' },
      }),
      chatName: "支付研发群",
    };
    expect(await matchLarkGroupMessageProcessor(input)).toBe(true);
    expect(await matchLarkGroupMessageProcessor({ ...input, event: event() })).toBe(false);
    value.audienceDenyRuleGroups = value.audienceAllowRuleGroups;
    expect(await matchLarkGroupMessageProcessor(input)).toBe(false);
  });

  test.each(["realtime", "scan"])(
    "extracts content from a normalized %s message",
    async (source) => {
      const content = JSON.stringify({ text: "原始字符串" });
      const message = { message_id: "om_raw", chat_id: "oc_group", chat_type: "group" };
      const normalized =
        source === "realtime"
          ? normalizeLarkMessageEvent({ message: { ...message, message_type: "text", content } })
          : normalizeLarkApiMessage(
              { ...message, msg_type: "text", body: { content } },
              "oc_group",
            );
      expect(normalized).not.toBeNull();
      if (!normalized) throw new Error("Message did not normalize");
      const value = processor();
      value.messageAllowlist = [
        {
          id: "a",
          type: "equals",
          value: "原始字符串",
          input: {
            type: "raw_message",
            path: source === "realtime" ? "message.content.text" : "message.body.content.text",
          },
        },
      ];
      expect(
        await matchLarkGroupMessageProcessor({
          processor: value,
          event: { ...normalized, text: "不同的归一化正文" },
          chatName: "研发群",
        }),
      ).toBe(true);
    },
  );

  test("passes original message fields to whitelist and blacklist evaluation", async () => {
    const value = processor();
    value.messageAllowlist = [
      {
        id: "a",
        type: "equals",
        value: "om_allowed",
        input: { type: "raw_message", path: "message.message_id" },
      },
    ];
    const input = {
      processor: value,
      event: event({ rawMessage: { message_id: "om_allowed" } }),
      chatName: "支付研发群",
    };
    expect(await matchLarkGroupMessageProcessor(input)).toBe(true);
    expect(await matchLarkGroupMessageProcessor({ ...input, event: event() })).toBe(false);
    value.messageDenylist = [
      {
        id: "d",
        type: "contains",
        value: "allowed",
        input: { type: "raw_message", path: "message.message_id" },
      },
    ];
    expect(await matchLarkGroupMessageProcessor(input)).toBe(false);
  });

  test("applies regex message deny rules before processing", async () => {
    const value = processor();
    value.messageDenylist = [{ id: "d", type: "regex", pattern: "失败" }];

    expect(
      await matchLarkGroupMessageProcessor({
        processor: value,
        event: event(),
        chatName: "支付研发群",
      }),
    ).toBe(false);
    expect(
      await matchLarkGroupMessageProcessor({
        processor: value,
        event: event({ text: "发布计划" }),
        chatName: "支付研发群",
      }),
    ).toBe(true);
  });

  test("requires a matching message whitelist when only static rules exist", async () => {
    const value = processor();
    value.messageAllowlist = [{ id: "a", type: "regex", pattern: "^线上" }];

    expect(
      await matchLarkGroupMessageProcessor({
        processor: value,
        event: event(),
        chatName: "支付研发群",
      }),
    ).toBe(true);
    expect(
      await matchLarkGroupMessageProcessor({
        processor: value,
        event: event({ text: "闲聊一下" }),
        chatName: "支付研发群",
      }),
    ).toBe(false);
  });

  test("evaluates python message rules through the injected predicate", async () => {
    const value = processor();
    value.messageAllowlist = [{ id: "p", type: "python", script: "result = '支付' in value" }];
    const python = (script: string, input: string) =>
      script === "result = '支付' in value" && input.includes("支付");

    expect(
      await matchLarkGroupMessageProcessor({
        processor: value,
        event: event(),
        chatName: "支付研发群",
        python,
      }),
    ).toBe(true);
    expect(
      await matchLarkGroupMessageProcessor({
        processor: value,
        event: event({ text: "今天天气" }),
        chatName: "支付研发群",
        python,
      }),
    ).toBe(false);
  });

  test("ignores private and bot-authored messages", async () => {
    const value = processor();

    expect(
      await matchLarkGroupMessageProcessor({
        processor: value,
        event: event({ chatType: "p2p" }),
        chatName: null,
      }),
    ).toBe(false);
    expect(
      await matchLarkGroupMessageProcessor({
        processor: value,
        event: event({ senderType: "app" }),
        chatName: "支付研发群",
      }),
    ).toBe(false);
    expect(
      await matchLarkGroupMessageProcessor({
        processor: value,
        event: event({ senderType: "user" }),
        chatName: "支付研发群",
      }),
    ).toBe(true);
  });

  test("accepts explicitly whitelisted bots and still applies bot blacklists", async () => {
    const value = processor();
    const botEvent = event({ senderType: "app", senderAppId: "cli_b" });
    value.audienceAllowRuleGroups = [
      {
        id: "bots",
        conversationRules: [{ id: "groups", type: "all_groups" }],
        userRules: [{ id: "bot", type: "bot_app_id", appId: "cli_b", name: null }],
      },
    ];
    const input = { processor: value, event: botEvent, chatName: "支付研发群" };
    expect(await matchLarkGroupMessageProcessor(input)).toBe(true);
    value.audienceDenyRuleGroups = value.audienceAllowRuleGroups;
    expect(await matchLarkGroupMessageProcessor(input)).toBe(false);
    value.audienceDenyRuleGroups = [];
    expect(
      await matchLarkGroupMessageProcessor({ ...input, event: event({ senderType: "bot" }) }),
    ).toBe(false);
  });

  test("keeps legacy scope but requires an explicit audience whitelist when configured", async () => {
    const value = processor();
    const input = { processor: value, event: event(), chatName: "支付研发群" };
    expect(await matchLarkGroupMessageProcessor(input)).toBe(true);
    value.audienceAllowRuleGroups = [];
    expect(await matchLarkGroupMessageProcessor(input)).toBe(false);
    value.audienceAllowRuleGroups = [
      {
        id: "allow",
        conversationRules: [
          { id: "group", type: "group", chatId: "oc_research", groupId: null, name: null },
        ],
        userRules: [
          { id: "user", type: "user_open_id", openId: "ou_alice", name: null, email: null },
        ],
      },
    ];
    expect(await matchLarkGroupMessageProcessor(input)).toBe(true);
    expect(
      await matchLarkGroupMessageProcessor({ ...input, event: event({ openId: "ou_bob" }) }),
    ).toBe(false);
    value.audienceDenyRuleGroups = value.audienceAllowRuleGroups;
    expect(await matchLarkGroupMessageProcessor(input)).toBe(false);
  });

  test("shares group regex and overnight active-time matching with substitute", async () => {
    const value = processor();
    value.audienceAllowRuleGroups = [
      {
        id: "allow",
        conversationRules: [{ id: "regex", type: "group_name_regex", pattern: "支付" }],
        userRules: [{ id: "all", type: "all_users" }],
      },
    ];
    value.activeTimeRanges = [
      {
        id: "time",
        weekdays: [1],
        startTime: "22:00",
        endTime: "02:00",
        timezone: "Asia/Shanghai",
      },
    ];
    const input = { processor: value, event: event(), chatName: "支付研发群" };
    expect(
      await matchLarkGroupMessageProcessor({ ...input, now: new Date("2026-12-07T15:00:00Z") }),
    ).toBe(true);
    expect(
      await matchLarkGroupMessageProcessor({ ...input, now: new Date("2026-12-07T17:00:00Z") }),
    ).toBe(true);
    expect(
      await matchLarkGroupMessageProcessor({ ...input, now: new Date("2026-12-07T18:00:00Z") }),
    ).toBe(false);
  });

  test("narrows scan chats without dropping a chat because one user is blacklisted", async () => {
    const value = processor();
    value.audienceAllowRuleGroups = [
      {
        id: "allow",
        conversationRules: [{ id: "regex", type: "group_name_regex", pattern: "支付" }],
        userRules: [{ id: "all", type: "all_users" }],
      },
    ];
    value.audienceDenyRuleGroups = [
      {
        id: "deny",
        conversationRules: [{ id: "group", type: "all_groups" }],
        userRules: [
          { id: "user", type: "user_open_id", openId: "ou_bob", name: null, email: null },
        ],
      },
    ];
    const chats = [
      { chatId: "oc_research", name: "支付研发群" },
      { chatId: "oc_other", name: "闲聊" },
    ];
    expect(selectLarkGroupMessageProcessorScanChats(value, chats)).toEqual([chats[0]]);
    value.audienceDenyRuleGroups[0]!.userRules = [{ id: "all", type: "all_users" }];
    expect(selectLarkGroupMessageProcessorScanChats(value, chats)).toEqual([]);
    value.audienceAllowRuleGroups[0]!.userRules = [{ id: "bots", type: "all_bots" }];
    expect(selectLarkGroupMessageProcessorScanChats(value, chats)).toEqual([chats[0]]);
    expect(
      await matchLarkGroupMessageProcessor({
        processor: value,
        event: event({ senderType: "bot" }),
        chatName: chats[0]!.name,
      }),
    ).toBe(true);
  });
});
