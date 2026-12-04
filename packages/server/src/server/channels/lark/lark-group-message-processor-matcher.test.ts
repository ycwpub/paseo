import { describe, expect, test } from "vitest";
import type { LarkGroupMessageProcessor } from "@getpaseo/protocol/messages";

import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import {
  matchLarkGroupMessageProcessor,
  selectLarkGroupMessageProcessorScanChats,
} from "./lark-group-message-processor-matcher.js";

function processor(filters: LarkGroupMessageProcessor["filters"]): LarkGroupMessageProcessor {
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
    filters,
    aiFilterPrompt: "",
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

describe("matchLarkGroupMessageProcessor", () => {
  test("requires every configured field while allowing alternatives within one field", () => {
    const value = processor([
      {
        id: "group-1",
        effect: "include",
        field: "group_name",
        operator: "regex",
        value: "研发|技术",
      },
      {
        id: "group-2",
        effect: "include",
        field: "group_name",
        operator: "equals",
        value: "支付群",
      },
      {
        id: "sender-1",
        effect: "include",
        field: "sender_open_id",
        operator: "equals",
        value: "ou_alice",
      },
      {
        id: "content-1",
        effect: "include",
        field: "message_content",
        operator: "contains",
        value: "失败",
      },
    ]);

    expect(
      matchLarkGroupMessageProcessor({
        processor: value,
        event: event(),
        chatName: "支付研发群",
      }),
    ).toBe(true);
    expect(
      matchLarkGroupMessageProcessor({
        processor: value,
        event: event({ openId: "ou_bob" }),
        chatName: "支付研发群",
      }),
    ).toBe(false);
  });

  test("lets an exclude rule override includes", () => {
    const value = processor([
      {
        id: "include-1",
        effect: "include",
        field: "message_content",
        operator: "contains",
        value: "失败",
      },
      {
        id: "exclude-1",
        effect: "exclude",
        field: "sender_name",
        operator: "regex",
        value: "^测试",
      },
    ]);

    expect(
      matchLarkGroupMessageProcessor({
        processor: value,
        event: event({ displayName: "测试机器人" }),
        chatName: "支付研发群",
      }),
    ).toBe(false);
  });

  test("ignores private and bot-authored messages", () => {
    const value = processor([]);

    expect(
      matchLarkGroupMessageProcessor({
        processor: value,
        event: event({ chatType: "p2p" }),
        chatName: null,
      }),
    ).toBe(false);
    expect(
      matchLarkGroupMessageProcessor({
        processor: value,
        event: event({ senderType: "app" }),
        chatName: "支付研发群",
      }),
    ).toBe(false);
  });

  test("accepts explicitly whitelisted bots and still applies bot blacklists", () => {
    const value = processor([]);
    const botEvent = event({ senderType: "app", senderAppId: "cli_b" });
    value.audienceAllowRuleGroups = [
      {
        id: "bots",
        conversationRules: [{ id: "groups", type: "all_groups" }],
        userRules: [{ id: "bot", type: "bot_app_id", appId: "cli_b", name: null }],
      },
    ];
    const input = { processor: value, event: botEvent, chatName: "支付研发群" };
    expect(matchLarkGroupMessageProcessor(input)).toBe(true);
    value.audienceDenyRuleGroups = value.audienceAllowRuleGroups;
    expect(matchLarkGroupMessageProcessor(input)).toBe(false);
    value.audienceDenyRuleGroups = [];
    expect(matchLarkGroupMessageProcessor({ ...input, event: event({ senderType: "bot" }) })).toBe(
      false,
    );
  });

  test("keeps legacy scope but requires an explicit audience whitelist when configured", () => {
    const value = processor([]);
    const input = { processor: value, event: event(), chatName: "支付研发群" };
    expect(matchLarkGroupMessageProcessor(input)).toBe(true);
    value.audienceAllowRuleGroups = [];
    expect(matchLarkGroupMessageProcessor(input)).toBe(false);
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
    expect(matchLarkGroupMessageProcessor(input)).toBe(true);
    expect(matchLarkGroupMessageProcessor({ ...input, event: event({ openId: "ou_bob" }) })).toBe(
      false,
    );
    value.audienceDenyRuleGroups = value.audienceAllowRuleGroups;
    expect(matchLarkGroupMessageProcessor(input)).toBe(false);
  });

  test("shares group regex and overnight active-time matching with substitute", () => {
    const value = processor([]);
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
      matchLarkGroupMessageProcessor({ ...input, now: new Date("2026-12-07T15:00:00Z") }),
    ).toBe(true);
    expect(
      matchLarkGroupMessageProcessor({ ...input, now: new Date("2026-12-07T17:00:00Z") }),
    ).toBe(true);
    expect(
      matchLarkGroupMessageProcessor({ ...input, now: new Date("2026-12-07T18:00:00Z") }),
    ).toBe(false);
  });

  test("narrows scan chats without dropping a chat because one user is blacklisted", () => {
    const value = processor([]);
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
      matchLarkGroupMessageProcessor({
        processor: value,
        event: event({ senderType: "bot" }),
        chatName: chats[0]!.name,
      }),
    ).toBe(true);
  });
});
