import { expect, test, vi } from "vitest";
// Exercise current protocol source without rebuilding the linked declaration stack.
vi.mock("@getpaseo/protocol/messages", () => import("@getpaseo/protocol/messages"));
import { evaluateLarkMessageAudienceRules } from "./lark-message-rule-matcher.js";
import { shouldRecordLarkWhitelistTask } from "./lark-task-list-scope.js";
import {
  evaluateLarkGroupMessageProcessor,
  selectLarkGroupMessageProcessorScanChats,
} from "./lark-group-message-processor-matcher.js";
import { matchLarkSubstituteMode } from "./lark-substitute-rule-matcher.js";
import {
  LarkGroupMessageProcessorSchema,
  LarkSubstituteModeSchema,
} from "@getpaseo/protocol/messages";
import pino from "pino";
import { LarkSubstituteGroupPoller } from "./lark-substitute-group-poller.js";

const event = {
  eventId: "event",
  messageId: "message",
  chatId: "chat",
  chatType: "group",
  openId: "sender",
  unionId: null,
  threadId: null,
  rootMessageId: null,
  displayName: "sender",
  topicName: "",
  text: "hello",
};

test("tracks group progress before user admission, including when a deny matches", async () => {
  const result = await evaluateLarkMessageAudienceRules(
    {
      audienceAllowRuleGroups: [
        {
          id: "allow",
          conversationRules: [
            { id: "chat", type: "group", chatId: "chat", groupId: null, name: null },
          ],
          userRules: [
            { id: "other", type: "user_open_id", openId: "other", name: null, email: null },
          ],
        },
      ],
      audienceDenyRuleGroups: [
        {
          id: "deny",
          conversationRules: [{ id: "all", type: "all" }],
          userRules: [{ id: "all", type: "all" }],
        },
      ],
    },
    event,
    null,
    "app",
    undefined,
    undefined,
    true,
  );
  expect(result).toMatchObject({
    passes: false,
    groupWhitelistMatched: true,
    groupUserWhitelistMatched: false,
  });
});

const audience = [
  {
    id: "pair",
    conversationRules: [
      { id: "chat", type: "group" as const, chatId: "chat", groupId: null, name: null },
    ],
    userRules: [
      { id: "user", type: "user_open_id" as const, openId: "sender", name: null, email: null },
    ],
  },
];
const config = {
  id: "config",
  name: "scope",
  enabled: true,
  botId: "bot",
  createdAt: "2026-12-09",
  updatedAt: "2026-12-09",
  target: { kind: "workspace", cwd: "/repo", workspaceId: null },
  disclosure: { enabled: true, prompt: "" },
  audienceAllowRuleGroups: audience,
  messageAllowlist: [{ id: "message", type: "equals", value: "allowed" }],
};

test("requires cumulative progress and a confirmed message whitelist match, not unresolved AI", () => {
  const progress = {
    passes: false,
    groupAllowRules: [],
    groupDenyRules: [],
    groupWhitelistMatched: true,
    groupUserWhitelistMatched: false,
  };
  expect(shouldRecordLarkWhitelistTask(undefined, progress)).toBe(false);
  expect(shouldRecordLarkWhitelistTask("processed", progress)).toBe(false);
  expect(shouldRecordLarkWhitelistTask("group_whitelist", progress)).toBe(true);
  expect(shouldRecordLarkWhitelistTask("group_user_whitelist", progress)).toBe(false);
  const message = {
    staticAllow: false,
    staticDeny: true,
    allowExists: true,
    aiAllowRules: ["unresolved"],
    aiDenyRules: [],
  };
  expect(
    shouldRecordLarkWhitelistTask(
      "group_user_message_whitelist",
      { ...progress, groupUserWhitelistMatched: true },
      message,
    ),
  ).toBe(false);
  expect(
    shouldRecordLarkWhitelistTask(
      "group_user_message_whitelist",
      { ...progress, groupUserWhitelistMatched: true },
      { ...message, staticAllow: true },
    ),
  ).toBe(true);
});

test.each([
  ["group_whitelist", "other", "hello", true],
  ["group_user_whitelist", "other", "hello", false],
  ["group_user_whitelist", "sender", "hello", true],
  ["group_user_message_whitelist", "sender", "hello", false],
  ["group_user_message_whitelist", "sender", "allowed", true],
  ["processed", "sender", "hello", false],
] as const)(
  "both paths retain only the requested stage %s/%s/%s",
  async (taskListScope, openId, text, retained) => {
    const deniedConfig = {
      ...config,
      taskListScope,
      audienceDenyRuleGroups: audience,
    };
    const incoming = { ...event, openId, text };
    const processor = LarkGroupMessageProcessorSchema.parse(deniedConfig);
    expect(
      await evaluateLarkGroupMessageProcessor({ processor, event: incoming, chatName: null }),
    ).toMatchObject({
      proceed: false,
      recordRejected: retained,
    });
    const rejected: string[] = [];
    expect(
      await matchLarkSubstituteMode({
        modes: [LarkSubstituteModeSchema.parse(deniedConfig)],
        botId: "bot",
        appId: "app",
        event: {
          ...incoming,
          mentions: [
            {
              key: "@_user_1",
              name: "target",
              openId: "target",
              userId: null,
              appId: null,
              idType: "open_id",
            },
          ],
        },
        directory: null,
        authorizedUser: { openId: "target", name: null, email: null },
        onRejected: async (_matched, reason) => {
          rejected.push(reason);
        },
      }),
    ).toBeNull();
    expect(rejected.length).toBe(retained ? 1 : 0);
  },
);

test("broader scan scopes retain denied chats for per-message skipped recording", () => {
  const processor = LarkGroupMessageProcessorSchema.parse({
    ...config,
    taskListScope: "group_whitelist",
    audienceDenyRuleGroups: [
      {
        id: "deny",
        conversationRules: [{ id: "all", type: "all_groups" }],
        userRules: [{ id: "all", type: "all_users" }],
      },
    ],
  });
  expect(
    selectLarkGroupMessageProcessorScanChats(processor, [{ chatId: "chat", name: null }]),
  ).toHaveLength(1);
  expect(
    selectLarkGroupMessageProcessorScanChats({ ...processor, taskListScope: "processed" }, [
      { chatId: "chat", name: null },
    ]),
  ).toHaveLength(0);
});

test("time windows still reject after full whitelist progress", async () => {
  const configured = {
    ...config,
    taskListScope: "group_user_message_whitelist",
    activeTimeRanges: [
      { id: "time", weekdays: [1], startTime: "09:00", endTime: "10:00", timezone: "UTC" },
    ],
  };
  const now = new Date("2026-12-09T12:00:00Z");
  const incoming = {
    ...event,
    text: "allowed",
    mentions: [
      {
        key: "target",
        openId: "target",
        name: "target",
        userId: null,
        appId: null,
        idType: "open_id",
      },
    ],
  };
  expect(
    await evaluateLarkGroupMessageProcessor({
      processor: LarkGroupMessageProcessorSchema.parse(configured),
      event: incoming,
      chatName: null,
      now,
    }),
  ).toMatchObject({ proceed: false, recordRejected: true, reason: "不在处理时间范围内" });
  const reasons: string[] = [];
  expect(
    await matchLarkSubstituteMode({
      modes: [LarkSubstituteModeSchema.parse(configured)],
      botId: "bot",
      appId: "app",
      event: incoming,
      directory: null,
      authorizedUser: { openId: "target", name: null, email: null },
      now,
      onRejected: async (_matched, reason) => {
        reasons.push(reason);
      },
    }),
  ).toBeNull();
  expect(reasons).toEqual(["不在处理时间范围内"]);
});

test("semantic audience denies are preserved and unresolved semantic allows are not recording hits", async () => {
  const semantic = {
    id: "semantic",
    conversationRules: [
      { id: "ai", type: "group_ai_category" as const, description: "deny category" },
    ],
    userRules: [{ id: "user", type: "all_users" as const }],
  };
  const allowed = await evaluateLarkMessageAudienceRules(
    {
      audienceAllowRuleGroups: audience,
      audienceDenyRuleGroups: [semantic],
    },
    event,
    null,
    "app",
    undefined,
    undefined,
    true,
  );
  expect(allowed).toMatchObject({
    passes: true,
    groupWhitelistMatched: true,
    groupUserWhitelistMatched: true,
    groupDenyRules: ["deny category"],
  });
  const unresolved = await evaluateLarkMessageAudienceRules(
    {
      audienceAllowRuleGroups: [semantic],
      audienceDenyRuleGroups: [],
    },
    event,
    null,
    "app",
    undefined,
    undefined,
    true,
  );
  expect(unresolved).toMatchObject({
    passes: true,
    groupWhitelistMatched: false,
    groupUserWhitelistMatched: false,
    groupAllowRules: ["deny category"],
  });
});

test("group and user progress must belong to the same whitelist group", async () => {
  const result = await evaluateLarkMessageAudienceRules(
    {
      audienceAllowRuleGroups: [
        {
          ...audience[0]!,
          userRules: [
            { id: "other", type: "user_open_id", openId: "other", name: null, email: null },
          ],
        },
        {
          ...audience[0]!,
          conversationRules: [
            { id: "other", type: "group", chatId: "other", groupId: null, name: null },
          ],
        },
      ],
      audienceDenyRuleGroups: [],
    },
    event,
    null,
    "app",
    undefined,
    undefined,
    true,
  );
  expect(result).toMatchObject({
    passes: false,
    groupWhitelistMatched: true,
    groupUserWhitelistMatched: false,
  });
});

test("substitute scans record unmentioned whitelist candidates only in broader scopes and preserve re-admission", async () => {
  const dispatched: string[] = [];
  let admitted = false;
  const poller = new LarkSubstituteGroupPoller({
    logger: pino({ level: "silent" }),
    listChatMessages: async () => [event],
    listChatIds: () => ["chat"],
    getAuthorizedUserOpenId: () => "target",
    hasTask: () => admitted,
    onMessage: async (_botId, incoming) => {
      dispatched.push(incoming.messageId);
    },
  });
  const mode = LarkSubstituteModeSchema.parse(config);
  await poller.runMode(mode);
  expect(dispatched).toEqual([]);
  const broad = { ...mode, taskListScope: "group_whitelist" as const };
  await poller.runMode(broad);
  await poller.runMode(broad);
  expect(dispatched).toEqual(["message", "message"]);
  admitted = true;
  await poller.runMode(broad);
  expect(dispatched).toHaveLength(2);
  poller.stop();
});

test("names the audience whitelist or blacklist rule that rejected the message", async () => {
  const allow = await evaluateLarkMessageAudienceRules(
    {
      audienceAllowRuleGroups: [
        {
          id: "allow",
          conversationRules: [
            { id: "chat", type: "group", chatId: "other", groupId: null, name: "研发群" },
          ],
          userRules: [
            { id: "user", type: "user_open_id", openId: "sender", name: null, email: null },
          ],
        },
      ],
      audienceDenyRuleGroups: [],
    },
    event,
    null,
    "app",
  );
  expect(allow.failureReason).toBe("未命中群/用户允许规则（白名单）：群「研发群」 + 用户 sender");
  const deny = await evaluateLarkMessageAudienceRules(
    {
      audienceAllowRuleGroups: [],
      audienceDenyRuleGroups: [
        {
          id: "deny",
          conversationRules: [
            { id: "chat", type: "group", chatId: "chat", groupId: null, name: "研发群" },
          ],
          userRules: [
            { id: "user", type: "user_open_id", openId: "sender", name: null, email: null },
          ],
        },
      ],
    },
    event,
    null,
    "app",
  );
  expect(deny.failureReason).toBe("命中群/用户拒绝规则（黑名单）：群「研发群」 + 用户 sender");
});

test("group processor rejection reason names the specific message rule", async () => {
  const processor = LarkGroupMessageProcessorSchema.parse({
    ...config,
    taskListScope: "group_user_whitelist",
    messageAllowlist: [{ id: "allow", type: "contains", value: "allowed" }],
    messageDenylist: [{ id: "deny", type: "contains", value: "blocked" }],
  });
  expect(
    await evaluateLarkGroupMessageProcessor({
      processor,
      event: { ...event, text: "blocked" },
      chatName: null,
    }),
  ).toMatchObject({
    proceed: false,
    recordRejected: true,
    reason: "命中消息拒绝规则（黑名单）：包含「blocked」",
  });
  expect(
    await evaluateLarkGroupMessageProcessor({
      processor: LarkGroupMessageProcessorSchema.parse({
        ...config,
        taskListScope: "group_user_whitelist",
        messageAllowlist: [{ id: "allow", type: "contains", value: "allowed" }],
      }),
      event: { ...event, text: "hello" },
      chatName: null,
    }),
  ).toMatchObject({
    proceed: false,
    recordRejected: true,
    reason: "未命中消息允许规则（白名单）：包含「allowed」",
  });
});
