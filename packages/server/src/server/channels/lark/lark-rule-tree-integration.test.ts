import { expect, test } from "vitest";
import {
  LarkSubstituteModeSchema,
  LarkGroupMessageProcessorSchema,
  type LarkRuleTree,
  getLarkAudienceRuleTree,
} from "@getpaseo/protocol/messages";
import { matchLarkSubstituteMode } from "./lark-substitute-rule-matcher.js";
import {
  evaluateLarkGroupMessageProcessor,
  selectLarkGroupMessageProcessorScanChats,
} from "./lark-group-message-processor-matcher.js";
import { selectLarkSubstituteGroupScanChats } from "./lark-substitute-group-scan-chats.js";
import { buildLarkGroupProcessorRulePrompt } from "./lark-group-processor-rule-agent.js";
import { getLarkGroupMessageProcessorAudience } from "./lark-group-message-processor-matcher.js";
import {
  evaluateLarkMessageRuleConfig,
  resolveLarkMessageRuleDecision,
} from "./lark-message-rule-matcher.js";
import { formatLarkGroupMessageProcessorPrompt } from "./lark-group-message-processor-prompt.js";
import { buildGroupCategoryAdmissionPrompt } from "./lark-substitute-group-category-admission.js";
import { evaluateLarkRuleTree, larkRuleTreeMayMatchChat } from "./lark-rule-tree.js";

const audience: LarkRuleTree = {
  id: "a",
  type: "leaf",
  scope: "conversation",
  rule: { id: "r", type: "all" },
};
const ai: LarkRuleTree = {
  id: "ai",
  type: "leaf",
  scope: "message",
  rule: { id: "r", type: "ai", description: "work" },
};
const miss: LarkRuleTree = {
  id: "miss",
  type: "leaf",
  scope: "message",
  rule: { id: "r", type: "equals", value: "missing" },
};
const base = {
  id: "id",
  name: "test",
  botId: "bot",
  enabled: true,
  target: { kind: "workspace", cwd: "/tmp", workspaceId: null },
  createdAt: "",
  updatedAt: "",
};
const event = {
  messageId: "message",
  createTime: 100,
  chatId: "chat",
  chatType: "group",
  senderType: "user",
  openId: "sender",
  text: "work",
  mentions: [{ openId: "owner" }],
} as Parameters<typeof evaluateLarkGroupMessageProcessor>[0]["event"];
const substitute = (extra = {}) =>
  LarkSubstituteModeSchema.parse({
    ...base,
    disclosure: { enabled: true, prompt: "" },
    audienceAllowTree: audience,
    ...extra,
  });
const processor = (extra = {}) =>
  LarkGroupMessageProcessorSchema.parse({ ...base, audienceAllowTree: audience, ...extra });
const match = (extra = {}) =>
  matchLarkSubstituteMode({
    modes: [substitute(extra)],
    botId: "bot",
    appId: null,
    event,
    directory: null,
    authorizedUser: { openId: "owner", name: null, email: null },
  });

test("both production matchers reject static false AND AI", async () => {
  expect(await match({ messageAllowTree: ai })).not.toBeNull();
  const messageAllowTree: LarkRuleTree = { id: "and", type: "and", children: [miss, ai] };
  expect(await match({ messageAllowTree })).toBeNull();
  expect(
    (
      await evaluateLarkGroupMessageProcessor({
        processor: processor({ messageAllowTree }),
        event,
        chatName: null,
      })
    ).proceed,
  ).toBe(false);
});
test("undefined side retains legacy Python non-match behavior when the other side is a tree", async () => {
  const evaluation = await evaluateLarkMessageRuleConfig(
    {
      messageAllowTree: ai,
      messageDenylist: [{ id: "old", type: "python", script: "result = 1" }],
    },
    event,
  );
  expect(resolveLarkMessageRuleDecision(evaluation).proceed).toBe(true);
  expect(evaluation.error).toBeNull();
});
test("final AI processor prompt and substitute group classifier preserve AND trees", async () => {
  const p = processor({
    messageAllowTree: { id: "and", type: "and", children: [ai, { ...ai, id: "second" }] },
  });
  const prompt = await formatLarkGroupMessageProcessorPrompt({
    processor: p,
    event,
    chatName: null,
    supplementalEvents: [],
    projectVariables: {},
    audience: await getLarkGroupMessageProcessorAudience({ processor: p, event, chatName: null }),
  });
  expect(prompt).toContain("&quot;type&quot;:&quot;and&quot;");
  const groupLeaf = {
    id: "g",
    type: "leaf",
    scope: "conversation",
    rule: { id: "r", type: "group_ai_category", description: "group work" },
  } as LarkRuleTree;
  const matched = await match({
    audienceAllowTree: {
      id: "and",
      type: "and",
      children: [groupLeaf, { ...groupLeaf, id: "second" }],
    },
  });
  expect(matched).not.toBeNull();
  const classifierPrompt = buildGroupCategoryAdmissionPrompt({
    matched: matched!,
    event,
    context: {
      status: "unavailable",
      reason: "reader_unavailable",
      chatId: "chat",
      sourceMessageId: "message",
      sourceTime: 100000,
    },
  });
  expect(classifierPrompt).toContain("&quot;type&quot;:&quot;and&quot;");
});
test("explicit null audience rejects despite legacy all", async () => {
  expect(
    await match({ audienceAllowTree: null, allowlist: [{ id: "old", type: "all" }] }),
  ).toBeNull();
});
test("bad deny expression rejects with observable node reason", async () => {
  const messageDenyTree: LarkRuleTree = {
    id: "broken",
    type: "leaf",
    scope: "message",
    rule: { id: "p", type: "python", script: "result = 1" },
  };
  const decision = await evaluateLarkGroupMessageProcessor({
    processor: processor({ messageDenyTree }),
    event,
    chatName: null,
  });
  expect(decision.proceed).toBe(false);
  expect(decision.reason).toContain("broken");
});
test("AI prompt retains two nested required leaves", async () => {
  const p = processor({
    messageAllowTree: { id: "and", type: "and", children: [ai, { ...ai, id: "second" }] },
  });
  const prompt = await buildLarkGroupProcessorRulePrompt({
    processor: p,
    event,
    chatName: null,
    supplementalEvents: [],
    audience: await getLarkGroupMessageProcessorAudience({ processor: p, event, chatName: null }),
  });
  expect(prompt).toContain('\\"type\\":\\"and\\"');
});
test("scans conservatively include unknown Python branches and explicit group ids", () => {
  const tree: LarkRuleTree = {
    id: "or",
    type: "or",
    children: [
      {
        id: "p",
        type: "leaf",
        scope: "conversation",
        rule: { id: "r", type: "python", script: "result = True" },
      },
      {
        id: "g",
        type: "leaf",
        scope: "conversation",
        rule: { id: "r", type: "group", chatId: "unknown", name: null, groupId: null },
      },
    ],
  };
  expect(
    selectLarkSubstituteGroupScanChats(substitute({ audienceAllowTree: tree }), "app", [
      { appId: "app", chatId: "known", name: "known", groupId: "known", updatedAt: "" },
    ]).map((c) => c.chatId),
  ).toEqual(expect.arrayContaining(["known", "unknown"]));
  expect(
    selectLarkGroupMessageProcessorScanChats(processor({ audienceAllowTree: tree }), [
      { chatId: "known", name: null },
    ]),
  ).toHaveLength(1);
});

test.each(["conversation", "user"] as const)(
  "migration preserves legacy %s Python eligibility",
  async (scope) => {
    const groups = [
      {
        id: "legacy",
        conversationRules:
          scope === "conversation"
            ? [{ id: "c", type: "python" as const, script: "result = True" }]
            : [{ id: "c", type: "all_groups" as const }],
        userRules:
          scope === "user"
            ? [{ id: "u", type: "python" as const, script: "result = True" }]
            : [{ id: "u", type: "all_users" as const }],
      },
    ];
    const e =
      scope === "conversation"
        ? { ...event, chatType: "p2p" }
        : { ...event, senderType: "app", senderAppId: "other-app" };
    const legacy = substitute({ audienceAllowTree: undefined, audienceAllowRuleGroups: groups });
    const migrated = { ...legacy, audienceAllowTree: getLarkAudienceRuleTree(legacy, "allow") };
    const run = (mode: typeof legacy) =>
      matchLarkSubstituteMode({
        modes: [mode],
        event: e,
        botId: "bot",
        appId: null,
        directory: null,
        authorizedUser: { openId: "owner", name: null, email: null },
      });
    expect(await run(legacy)).toBeNull();
    expect(await run(migrated)).toBeNull();
    const p = processor({ audienceAllowTree: undefined, audienceAllowRuleGroups: groups });
    const before = await evaluateLarkGroupMessageProcessor({
      processor: p,
      event: e,
      chatName: null,
    });
    const after = await evaluateLarkGroupMessageProcessor({
      processor: { ...p, audienceAllowTree: getLarkAudienceRuleTree(p, "allow") },
      event: e,
      chatName: null,
    });
    expect(before.proceed).toBe(false);
    expect(after.proceed).toBe(before.proceed);
  },
);

test("group-ID aliases and unknown aliases remain scan candidates for full tree matching", async () => {
  const tree: LarkRuleTree = {
    id: "t",
    type: "leaf",
    scope: "conversation",
    rule: { id: "r", type: "group", chatId: "old-chat", groupId: "stable-group", name: null },
  };
  const chat = {
    appId: "app",
    chatId: "new-chat",
    groupId: "stable-group",
    name: "group",
    updatedAt: "",
  };
  expect(
    await evaluateLarkRuleTree(tree, {
      event: { ...event, chatId: chat.chatId },
      directory: { users: [], chats: [chat] },
      appId: "app",
    }),
  ).toBe(true);
  expect(larkRuleTreeMayMatchChat(tree, chat)).toBe(true);
  expect(larkRuleTreeMayMatchChat(tree, { chatId: "unknown-chat", name: null })).toBe(true);
  expect(
    selectLarkSubstituteGroupScanChats(substitute({ audienceAllowTree: tree }), "app", [chat]).map(
      (entry) => entry.chatId,
    ),
  ).toContain("new-chat");
  expect(
    selectLarkGroupMessageProcessorScanChats(processor({ audienceAllowTree: tree }), [chat]),
  ).toEqual([chat]);
});
