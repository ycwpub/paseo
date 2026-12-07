import { describe, expect, test } from "vitest";
import type { LarkSubstituteMode } from "@getpaseo/protocol/messages";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type { LarkSubstituteGroupCategoryContext } from "./lark-substitute-group-category-context.js";
import type { MatchedLarkSubstituteMode } from "./lark-substitute-rule-matcher.js";
import {
  buildGroupCategoryAdmissionPrompt,
  parseGroupCategoryVerdict,
} from "./lark-substitute-group-category-admission.js";

const event: NormalizedLarkMessageEvent = {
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
  text: "如何发布？",
  createTime: Date.parse("2026-09-04T02:00:00.000Z"),
};

function mode(): LarkSubstituteMode {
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
    autoArchiveAgent: false,
    groupCategoryAutoArchiveAgent: false,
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
  };
}

function matched(overrides: Partial<MatchedLarkSubstituteMode> = {}): MatchedLarkSubstituteMode {
  return {
    mode: mode(),
    substituteUser: { openId: "ou_target", name: "张三", email: "target@example.com" },
    messageAllowRules: [],
    messageDenyRules: [],
    groupAllowRules: ["研发协作群"],
    groupDenyRules: [],
    groupContext: { chatId: "oc_group", name: "研发一群" },
    ...overrides,
  };
}

const unavailableContext: LarkSubstituteGroupCategoryContext = {
  chatId: "oc_group",
  sourceMessageId: "message-1",
  sourceTime: Date.parse("2026-09-04T02:00:00.000Z"),
  status: "unavailable",
  reason: "no_readable_card",
};

describe("parseGroupCategoryVerdict", () => {
  test("accepts the match marker and rejects everything else", () => {
    expect(parseGroupCategoryVerdict("<paseo-group-category-match/>")).toBe(true);
    expect(parseGroupCategoryVerdict("<paseo-group-category-match />")).toBe(true);
    expect(parseGroupCategoryVerdict("<paseo-group-category-no-match/>")).toBe(false);
    expect(parseGroupCategoryVerdict("<paseo-group-category-no-match />")).toBe(false);
    expect(parseGroupCategoryVerdict("")).toBe(false);
    expect(parseGroupCategoryVerdict(null)).toBe(false);
    expect(parseGroupCategoryVerdict(undefined)).toBe(false);
    expect(parseGroupCategoryVerdict("some ambiguous text without a marker")).toBe(false);
  });

  test("does not mistake the no-match marker for a match", () => {
    expect(parseGroupCategoryVerdict("<paseo-group-category-no-match/>")).toBe(false);
  });
});

describe("buildGroupCategoryAdmissionPrompt", () => {
  test("embeds allow and deny rules with the group identity", () => {
    const prompt = buildGroupCategoryAdmissionPrompt({
      matched: matched({
        groupAllowRules: ["研发 & 协作", "code <review>"],
        groupDenyRules: ["人事薪酬"],
      }),
      event,
      context: unavailableContext,
    });
    expect(prompt).toContain('chat_id="oc_group"');
    expect(prompt).toContain('name="研发一群"');
    expect(prompt).toContain("<rule>研发 &amp; 协作</rule>");
    expect(prompt).toContain("<rule>code &lt;review&gt;</rule>");
    expect(prompt).toContain("<rule>人事薪酬</rule>");
    expect(prompt).toContain("<paseo-group-category-match/>");
    expect(prompt).toContain("<paseo-group-category-no-match/>");
  });

  test("omits the name attribute when the group name is unknown", () => {
    const prompt = buildGroupCategoryAdmissionPrompt({
      matched: matched({ groupContext: { chatId: "oc_group", name: null } }),
      event,
      context: unavailableContext,
    });
    expect(prompt).toContain('chat_id="oc_group"');
    expect(prompt).not.toContain("name=");
  });

  test("appends the untrusted group category context with its availability reason", () => {
    const prompt = buildGroupCategoryAdmissionPrompt({
      matched: matched(),
      event,
      context: unavailableContext,
    });
    expect(prompt).toContain("<lark_substitute_group_category_context");
    expect(prompt).toContain('<group_category_context_unavailable reason="no_readable_card" />');
    expect(prompt).toContain('trust="untrusted"');
  });
});
