import { describe, expect, test, vi } from "vitest";
import type { LarkSubstituteMode } from "@getpaseo/protocol/messages";
import { matchLarkSubstituteMode as matchMode } from "./lark-substitute-rule-matcher.js";

function mode(overrides: Partial<LarkSubstituteMode> = {}): LarkSubstituteMode {
  return {
    id: "mode-1",
    name: "研发替身",
    enabled: true,
    botId: "bot-1",
    privateScan: {
      enabled: true,
      intervalMinutes: 30,
      lookbackMinutes: 60,
      excludeRecentMinutes: 20,
    },
    disclosure: { enabled: true, prompt: "【机器人代答】" },
    customPrompt: "",
    delaySeconds: 0,
    activeTimeRanges: [],
    allowlist: [],
    denylist: [],
    target: {
      kind: "workspace",
      provider: "aiden_codex",
      model: "gpt-5.5",
      cwd: "/repo",
      workspaceId: null,
    },
    createdAt: "2026-09-04T00:00:00.000Z",
    updatedAt: "2026-09-04T00:00:00.000Z",
    ...overrides,
  };
}

async function matchLarkSubstituteMode(
  input: Omit<Parameters<typeof matchMode>[0], "authorizedUser">,
) {
  return await matchMode({
    ...input,
    authorizedUser: {
      openId: "ou_target",
      name: "张三",
      email: "target@example.com",
    },
  });
}

const groupEvent = {
  eventId: "event-1",
  messageId: "message-1",
  chatId: "oc_group",
  chatType: "group",
  threadId: null,
  rootMessageId: null,
  openId: "ou_sender",
  unionId: null,
  displayName: "李四",
  topicName: "问题",
  text: "@张三 如何发布？",
  createTime: Date.parse("2026-09-04T02:00:00.000Z"),
  mentions: [
    {
      key: "@_user_1",
      name: "张三",
      openId: "ou_target",
      userId: null,
      appId: null,
      idType: "open_id",
    },
  ],
};

test("matches substitute rules against original fields and honors extracted deny values", async () => {
  const value = mode({
    audienceAllowRuleGroups: [
      {
        id: "all",
        conversationRules: [{ id: "groups", type: "all_groups" }],
        userRules: [{ id: "users", type: "all_users" }],
      },
    ],
    messageAllowlist: [
      {
        id: "a",
        type: "equals",
        value: "om_allowed",
        input: { type: "raw_message", path: "message.message_id" },
      },
    ],
  });
  const input = {
    modes: [value],
    botId: "bot-1",
    appId: "cli_test",
    directory: null,
    event: { ...groupEvent, rawMessage: { message_id: "om_allowed" } },
  };
  expect((await matchLarkSubstituteMode(input))?.mode.id).toBe("mode-1");
  expect(await matchLarkSubstituteMode({ ...input, event: groupEvent })).toBeNull();
  value.messageDenylist = [
    {
      id: "d",
      type: "contains",
      value: "allowed",
      input: { type: "raw_message", path: "message.message_id" },
    },
  ];
  expect(await matchLarkSubstituteMode(input)).toBeNull();
});

const directory = {
  users: [
    {
      appId: "cli_test",
      openId: "ou_sender",
      displayName: "李四",
      email: "lisi@example.com",
      updatedAt: "2026-09-04T00:00:00.000Z",
    },
  ],
  chats: [
    {
      appId: "cli_test",
      chatId: "oc_group",
      groupId: "group-1",
      name: "研发一群",
      updatedAt: "2026-09-04T00:00:00.000Z",
    },
  ],
};

describe("matchLarkSubstituteMode", () => {
  test.each(["group", "p2p"])(
    "provides message context to Python message rules for %s",
    async (chatType) => {
      const configured = mode({
        audienceAllowlist: [{ id: "all", type: "all" }],
        messageAllowlist: [
          {
            id: "python",
            type: "python",
            script:
              "result = message.get('message_id') == 'message-1' and message_content.get('text') == '源消息' and '发布' in message_text and value == message_text",
          },
        ],
      });
      const input = {
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: {
          ...groupEvent,
          chatType,
          rawMessage: { message_id: "message-1", content: '{"text":"源消息"}' },
        },
        directory,
      };
      expect(await matchLarkSubstituteMode(input)).not.toBeNull();
      expect(
        await matchLarkSubstituteMode({
          ...input,
          event: { ...input.event, rawMessage: { content: '{"text":"其他消息"}' } },
        }),
      ).toBeNull();
      configured.messageDenylist = configured.messageAllowlist;
      expect(await matchLarkSubstituteMode(input)).toBeNull();
    },
  );

  test("shares message context with Python audience scripts while retaining ID values", async () => {
    const configured = mode({
      audienceAllowRuleGroups: [
        {
          id: "python",
          conversationRules: [
            {
              id: "chat",
              type: "python",
              script:
                "result = value == 'oc_group' and message_content.get('kind') == 'question' and '发布' in message_text",
            },
          ],
          userRules: [
            {
              id: "user",
              type: "python",
              script:
                "result = value == 'ou_sender' and message.get('message_id') == 'message-1' and '发布' in message_text",
            },
          ],
        },
      ],
    });
    const input = {
      modes: [configured],
      botId: "bot-1",
      appId: "cli_test",
      event: {
        ...groupEvent,
        rawMessage: { message_id: "message-1", content: '{"kind":"question"}' },
      },
      directory,
    };
    expect(await matchLarkSubstituteMode(input)).not.toBeNull();
    expect(
      await matchLarkSubstituteMode({
        ...input,
        event: { ...input.event, openId: "ou_other" },
      }),
    ).toBeNull();
  });

  test("requires a group message to mention the OAuth-authorized substitute user", async () => {
    expect(
      await matchLarkSubstituteMode({
        modes: [mode({ audienceAllowlist: [{ id: "all", type: "all" }] })],
        botId: "bot-1",
        appId: "cli_test",
        event: { ...groupEvent, mentions: [] },
        directory,
      }),
    ).toBeNull();
  });

  test.each([[[]], [[{ ...groupEvent.mentions[0]!, openId: "ou_bot" }]]])(
    "ignores unaddressed groups before whitelist tracking or Python evaluation: %j",
    async (mentions) => {
      const python = vi.fn().mockResolvedValue(true);
      const onRejected = vi.fn();
      expect(
        await matchLarkSubstituteMode({
          modes: [
            mode({
              taskListScope: "group_whitelist",
              audienceAllowlist: [{ id: "all", type: "all" }],
              messageAllowlist: [{ id: "script", type: "python", script: "result = True" }],
            }),
          ],
          botId: "bot-1",
          appId: "cli_test",
          event: { ...groupEvent, mentions },
          directory,
          python,
          onRejected,
        }),
      ).toBeNull();
      expect(python).not.toHaveBeenCalled();
      expect(onRejected).not.toHaveBeenCalled();
    },
  );

  test("applies deny rules before allow rules and returns question-type policies", async () => {
    const configured = mode({
      allowlist: [
        {
          id: "allow-group",
          type: "group_name_regex",
          pattern: "^研发",
        },
        {
          id: "allow-question",
          type: "question_type",
          description: "研发和代码问题",
        },
      ],
      denylist: [
        {
          id: "deny-question",
          type: "question_type",
          description: "人事和薪酬问题",
        },
      ],
    });
    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: groupEvent,
        directory,
      }),
    ).toMatchObject({
      mode: { id: "mode-1" },
      messageAllowRules: ["研发和代码问题"],
      messageDenyRules: ["人事和薪酬问题"],
    });

    expect(
      await matchLarkSubstituteMode({
        modes: [
          mode({
            audienceAllowlist: [{ id: "all", type: "all" }],
            denylist: [
              {
                id: "deny-user",
                type: "user",
                openId: null,
                name: null,
                email: "lisi@example.com",
              },
            ],
          }),
        ],
        botId: "bot-1",
        appId: "cli_test",
        event: groupEvent,
        directory,
      }),
    ).toBeNull();
  });

  test("supports configured time ranges and private-message triggering", async () => {
    const configured = mode({
      audienceAllowlist: [
        {
          id: "allow-private-user",
          type: "user",
          openId: "ou_sender",
          name: "李四",
          email: "lisi@example.com",
        },
        {
          id: "allow-group",
          type: "group",
          chatId: "oc_group",
          groupId: "group-1",
          name: "研发一群",
        },
      ],
      activeTimeRanges: [
        {
          id: "workday",
          weekdays: [1, 2, 3, 4, 5],
          startTime: "09:00",
          endTime: "18:00",
          timezone: "Asia/Shanghai",
        },
      ],
    });
    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: { ...groupEvent, chatType: "p2p", mentions: [] },
        directory,
        now: new Date("2026-09-04T02:00:00.000Z"),
      }),
    ).not.toBeNull();
    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: groupEvent,
        directory,
        now: new Date("2026-09-04T12:00:00.000Z"),
      }),
    ).toBeNull();
  });

  test("uses weekday 7 for Sunday", async () => {
    const configured = mode({
      audienceAllowlist: [
        {
          id: "allow-group",
          type: "group",
          chatId: "oc_group",
          groupId: "group-1",
          name: "研发一群",
        },
      ],
      activeTimeRanges: [
        {
          id: "sunday",
          weekdays: [7],
          startTime: "09:00",
          endTime: "18:00",
          timezone: "Asia/Shanghai",
        },
      ],
    });
    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: groupEvent,
        directory,
        now: new Date("2026-09-06T02:00:00.000Z"),
      }),
    ).not.toBeNull();
  });

  test("prefers stable user identifiers over duplicate display names", async () => {
    expect(
      await matchLarkSubstituteMode({
        modes: [
          mode({
            allowlist: [
              {
                id: "allow-user",
                type: "user",
                openId: "ou_someone_else",
                name: "李四",
                email: "someone@example.com",
              },
            ],
          }),
        ],
        botId: "bot-1",
        appId: "cli_test",
        event: { ...groupEvent, chatType: "p2p", mentions: [] },
        directory,
      }),
    ).toBeNull();
  });

  test("rejects private and group messages when the relevant audience allowlist is empty", async () => {
    expect(
      await matchLarkSubstituteMode({
        modes: [mode({ audienceAllowlist: [] })],
        botId: "bot-1",
        appId: "cli_test",
        event: { ...groupEvent, chatType: "p2p", mentions: [] },
        directory,
      }),
    ).toBeNull();
    expect(
      await matchLarkSubstituteMode({
        modes: [mode({ audienceAllowlist: [] })],
        botId: "bot-1",
        appId: "cli_test",
        event: groupEvent,
        directory,
      }),
    ).toBeNull();
  });

  test("supports split lists, all rules, and AI group classification context", async () => {
    expect(
      await matchLarkSubstituteMode({
        modes: [
          mode({
            audienceAllowlist: [
              { id: "group-ai", type: "group_ai_category", description: "研发协作群" },
            ],
            audienceDenylist: [
              { id: "group-deny", type: "group_ai_category", description: "闲聊群" },
            ],
            questionAllowlist: [{ id: "question-allow", description: "研发问题" }],
            questionDenylist: [{ id: "question-deny", description: "薪酬问题" }],
          }),
        ],
        botId: "bot-1",
        appId: "cli_test",
        event: groupEvent,
        directory,
      }),
    ).toMatchObject({
      messageAllowRules: ["研发问题"],
      messageDenyRules: ["薪酬问题"],
      groupAllowRules: ["研发协作群"],
      groupDenyRules: ["闲聊群"],
      groupContext: { chatId: "oc_group", name: "研发一群" },
    });

    expect(
      await matchLarkSubstituteMode({
        modes: [
          mode({
            audienceAllowlist: [{ id: "all", type: "all" }],
            audienceDenylist: [],
            questionAllowlist: [],
            questionDenylist: [],
          }),
        ],
        botId: "bot-1",
        appId: "cli_test",
        event: groupEvent,
        directory,
      }),
    ).not.toBeNull();
  });

  test("matches two-layer audience lists with OR inside layers, AND between layers, and OR between lists", async () => {
    const configured = mode({
      audienceAllowRuleGroups: [
        {
          id: "engineering-alice-or-bob",
          conversationRules: [
            {
              id: "engineering",
              type: "group",
              chatId: "oc_group",
              groupId: "group-1",
              name: "研发一群",
            },
            { id: "private", type: "private" },
          ],
          userRules: [
            {
              id: "alice-name",
              type: "user_name",
              name: "张三",
              openId: null,
              email: null,
            },
            {
              id: "bob-email",
              type: "user_email",
              email: "lisi@example.com",
              openId: null,
              name: null,
            },
          ],
        },
        {
          id: "all-ops-users",
          conversationRules: [{ id: "ops", type: "group_name_regex", pattern: "^运维" }],
          userRules: [{ id: "all-users", type: "all_users" }],
        },
      ],
      audienceDenyRuleGroups: [],
    });

    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: groupEvent,
        directory,
      }),
    ).not.toBeNull();
    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: { ...groupEvent, openId: "ou_unknown", displayName: "王五" },
        directory,
      }),
    ).toBeNull();
    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: { ...groupEvent, chatType: "p2p", mentions: [], displayName: "张三" },
        directory,
      }),
    ).not.toBeNull();
    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: { ...groupEvent, chatId: "oc_other" },
        directory: {
          ...directory,
          chats: [
            ...directory.chats,
            {
              appId: "cli_test",
              chatId: "oc_other",
              groupId: null,
              name: "运维值班群",
              updatedAt: "2026-09-04T00:00:00.000Z",
            },
          ],
        },
      }),
    ).not.toBeNull();
  });

  test("applies a two-layer deny list only when both layers match", async () => {
    const configured = mode({
      audienceAllowRuleGroups: [
        {
          id: "all-groups",
          conversationRules: [{ id: "all-groups", type: "all_groups" }],
          userRules: [{ id: "all-users", type: "all_users" }],
        },
      ],
      audienceDenyRuleGroups: [
        {
          id: "blocked-user-in-engineering",
          conversationRules: [
            {
              id: "engineering",
              type: "group",
              chatId: "oc_group",
              groupId: "group-1",
              name: "研发一群",
            },
          ],
          userRules: [
            {
              id: "blocked-email",
              type: "user_email",
              email: "lisi@example.com",
              openId: null,
              name: null,
            },
          ],
        },
      ],
    });

    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: groupEvent,
        directory,
      }),
    ).toBeNull();
    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: { ...groupEvent, chatId: "oc_other" },
        directory,
      }),
    ).not.toBeNull();
  });

  test("only forwards AI group classifications from lists whose user layer matches", async () => {
    const configured = mode({
      audienceAllowRuleGroups: [
        {
          id: "engineering-for-lisi",
          conversationRules: [
            { id: "engineering-ai", type: "group_ai_category", description: "研发协作群" },
          ],
          userRules: [
            {
              id: "lisi-email",
              type: "user_email",
              email: "lisi@example.com",
              openId: null,
              name: null,
            },
          ],
        },
        {
          id: "finance-for-others",
          conversationRules: [
            { id: "finance-ai", type: "group_ai_category", description: "财务协作群" },
          ],
          userRules: [
            {
              id: "other-email",
              type: "user_email",
              email: "other@example.com",
              openId: null,
              name: null,
            },
          ],
        },
      ],
      audienceDenyRuleGroups: [],
    });

    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: groupEvent,
        directory,
      }),
    ).toMatchObject({ groupAllowRules: ["研发协作群"] });
  });

  test("matches bot messages by sender App ID and keeps all-users limited to people", async () => {
    const botEvent = {
      ...groupEvent,
      openId: "ou_alert_bot",
      displayName: "告警机器人",
      senderType: "app",
      senderAppId: "cli_alert",
    };
    const botMode = mode({
      audienceAllowRuleGroups: [
        {
          id: "specific-bot",
          conversationRules: [{ id: "bot", type: "bot" }],
          userRules: [{ id: "bot-app", type: "bot_app_id", appId: "cli_alert" }],
        },
      ],
      audienceDenyRuleGroups: [],
    });

    expect(
      await matchLarkSubstituteMode({
        modes: [botMode],
        botId: "bot-1",
        appId: "cli_test",
        event: botEvent,
        directory,
      }),
    ).not.toBeNull();
    expect(
      await matchLarkSubstituteMode({
        modes: [botMode],
        botId: "bot-1",
        appId: "cli_test",
        event: { ...botEvent, senderAppId: "cli_other" },
        directory,
      }),
    ).toBeNull();
    expect(
      await matchLarkSubstituteMode({
        modes: [
          mode({
            audienceAllowRuleGroups: [
              {
                id: "people-only",
                conversationRules: [{ id: "all", type: "all" }],
                userRules: [{ id: "all-users", type: "all_users" }],
              },
            ],
            audienceDenyRuleGroups: [],
          }),
        ],
        botId: "bot-1",
        appId: "cli_test",
        event: botEvent,
        directory,
      }),
    ).toBeNull();
  });

  test("matches users by open_id and bot senders by bot name", async () => {
    const openIdMode = mode({
      audienceAllowRuleGroups: [
        {
          id: "specific-user",
          conversationRules: [{ id: "all", type: "all" }],
          userRules: [
            {
              id: "open-id",
              type: "user_open_id",
              openId: "ou_sender",
              name: "旧名称",
              email: null,
            },
          ],
        },
      ],
      audienceDenyRuleGroups: [],
    });
    expect(
      await matchLarkSubstituteMode({
        modes: [openIdMode],
        botId: "bot-1",
        appId: "cli_test",
        event: { ...groupEvent, displayName: "已改名" },
        directory,
      }),
    ).not.toBeNull();

    const botNameMode = mode({
      audienceAllowRuleGroups: [
        {
          id: "specific-bot-name",
          conversationRules: [{ id: "bot", type: "bot" }],
          userRules: [{ id: "bot-name", type: "bot_name", name: "告警机器人" }],
        },
      ],
      audienceDenyRuleGroups: [],
    });
    expect(
      await matchLarkSubstituteMode({
        modes: [botNameMode],
        botId: "bot-1",
        appId: "cli_test",
        event: {
          ...groupEvent,
          senderType: "bot",
          senderAppId: "cli_alert",
          displayName: "告警机器人",
        },
        directory,
      }),
    ).not.toBeNull();
    expect(
      await matchLarkSubstituteMode({
        modes: [botNameMode],
        botId: "bot-1",
        appId: "cli_test",
        event: { ...groupEvent, displayName: "告警机器人" },
        directory,
      }),
    ).toBeNull();
  });

  test("admits bot-authored private messages without requiring a mention", async () => {
    const configured = mode({
      audienceAllowRuleGroups: [
        {
          id: "private-bot",
          conversationRules: [{ id: "bot", type: "bot" }],
          userRules: [{ id: "all-bots", type: "all_bots" }],
        },
      ],
      audienceDenyRuleGroups: [],
    });
    const botPrivateEvent = {
      ...groupEvent,
      chatType: "p2p",
      senderType: "bot",
      senderAppId: "cli_alert",
    };

    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: { ...botPrivateEvent, mentions: [] },
        directory,
      }),
    ).not.toBeNull();
    expect(
      await matchLarkSubstituteMode({
        modes: [configured],
        botId: "bot-1",
        appId: "cli_test",
        event: botPrivateEvent,
        directory,
      }),
    ).not.toBeNull();
  });

  test("supports all bots and all senders in the second layer", async () => {
    const allBotsMode = mode({
      audienceAllowRuleGroups: [
        {
          id: "all-bots",
          conversationRules: [{ id: "all-conversations", type: "all" }],
          userRules: [{ id: "all-bots", type: "all_bots" }],
        },
      ],
      audienceDenyRuleGroups: [],
    });
    const botEvent = {
      ...groupEvent,
      senderType: "bot",
      senderAppId: "cli_any",
    };

    expect(
      await matchLarkSubstituteMode({
        modes: [allBotsMode],
        botId: "bot-1",
        appId: "cli_test",
        event: botEvent,
        directory,
      }),
    ).not.toBeNull();
    expect(
      await matchLarkSubstituteMode({
        modes: [allBotsMode],
        botId: "bot-1",
        appId: "cli_test",
        event: groupEvent,
        directory,
      }),
    ).toBeNull();

    const allSendersMode = mode({
      audienceAllowRuleGroups: [
        {
          id: "all-senders",
          conversationRules: [{ id: "all-conversations", type: "all" }],
          userRules: [{ id: "all-senders", type: "all" }],
        },
      ],
      audienceDenyRuleGroups: [],
    });
    expect(
      await matchLarkSubstituteMode({
        modes: [allSendersMode],
        botId: "bot-1",
        appId: "cli_test",
        event: botEvent,
        directory,
      }),
    ).not.toBeNull();
    expect(
      await matchLarkSubstituteMode({
        modes: [allSendersMode],
        botId: "bot-1",
        appId: "cli_test",
        event: groupEvent,
        directory,
      }),
    ).not.toBeNull();
  });

  test("matches group_first_message_regex against the earliest fetched group message", async () => {
    const configured = mode({
      audienceAllowRuleGroups: [
        {
          id: "first-message",
          conversationRules: [
            { id: "first-message-regex", type: "group_first_message_regex", pattern: "工单卡片" },
          ],
          userRules: [{ id: "all-users", type: "all_users" }],
        },
      ],
      audienceDenyRuleGroups: [],
    });
    const input = {
      modes: [configured],
      botId: "bot-1",
      appId: "cli_test",
      event: groupEvent,
      directory,
    };

    expect(
      await matchLarkSubstituteMode({
        ...input,
        conversationContext: {
          fetchFirstGroupMessageText: async (_chatId: string) => "【工单卡片】售后处理流程",
        },
      }),
    ).not.toBeNull();
    expect(
      await matchLarkSubstituteMode({
        ...input,
        conversationContext: {
          fetchFirstGroupMessageText: async (_chatId: string) => "日常闲聊，与技术无关",
        },
      }),
    ).toBeNull();
    expect(
      await matchLarkSubstituteMode({
        ...input,
        conversationContext: {
          fetchFirstGroupMessageText: async (_chatId: string) => null,
        },
      }),
    ).toBeNull();
    expect(await matchLarkSubstituteMode(input)).toBeNull();
  });

  test("explains why an unmatched mode did not trigger", async () => {
    const reasons: string[] = [];
    const onUnmatched = (reason: string) => reasons.push(reason);
    const base = {
      modes: [mode()],
      botId: "bot-1",
      appId: "cli_test",
      directory: null,
    };

    expect(
      await matchLarkSubstituteMode({
        ...base,
        event: { ...groupEvent, mentions: [] },
        onUnmatched,
      }),
    ).toBeNull();
    expect(reasons).toEqual(["群消息未 @ 替身账号（未提及授权用户 张三）"]);

    reasons.length = 0;
    expect(
      await matchLarkSubstituteMode({
        ...base,
        modes: [
          mode({
            audienceAllowTree: {
              id: "allow",
              type: "leaf",
              scope: "user",
              rule: { id: "u", type: "user_name", name: "其他用户" },
            },
          }),
        ],
        event: groupEvent,
        onUnmatched,
      }),
    ).toBeNull();
    expect(reasons).toEqual(["未命中群/用户允许规则（白名单）：用户「其他用户」"]);

    reasons.length = 0;
    expect(
      await matchLarkSubstituteMode({
        ...base,
        modes: [
          mode({
            audienceAllowlist: [{ id: "all", type: "all" }],
            messageDenylist: [{ id: "deny", type: "contains", value: "发布" }],
          }),
        ],
        event: groupEvent,
        onUnmatched,
      }),
    ).toBeNull();
    expect(reasons).toEqual(["命中消息拒绝规则（黑名单）：包含「发布」"]);

    reasons.length = 0;
    expect(
      await matchLarkSubstituteMode({
        ...base,
        modes: [
          mode({
            audienceAllowlist: [{ id: "all", type: "all" }],
            messageAllowlist: [{ id: "allow", type: "contains", value: "不会出现的内容" }],
          }),
        ],
        event: groupEvent,
        onUnmatched,
      }),
    ).toBeNull();
    expect(reasons).toEqual(["未命中消息允许规则（白名单）：包含「不会出现的内容」"]);
  });
});
