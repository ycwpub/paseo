import { expect, test, vi } from "vitest";
import type { LarkRuleTree } from "@getpaseo/protocol/messages";
import { evaluateLarkRuleTree, evaluateLarkRuleTreePolicy } from "./lark-rule-tree.js";
import { evaluateLarkPythonMessagePredicate } from "./lark-python-message-predicate.js";
import { migrateLarkTriggerRules } from "@getpaseo/protocol/channel/lark/trigger-rules";
import {
  getLarkAudienceRuleTree,
  getLarkMessageRuleTree,
} from "@getpaseo/protocol/channel/lark/rule-tree";

test.each(["group", "p2p"] as const)(
  "migrated ID and prefix predicates preserve %s eligibility with real Python",
  async (chatType) => {
    const config = migrateLarkTriggerRules({
      listenChats: ["100"],
      triggerPrefix: "/ai",
      audienceAllowTree: {
        id: "all",
        type: "leaf" as const,
        scope: "conversation" as const,
        rule: { id: "all", type: "all" as const },
      },
      messageAllowTree: {
        id: "contains",
        type: "leaf" as const,
        scope: "message" as const,
        rule: { id: "work", type: "contains" as const, value: "工作" },
      },
      messageDenyTree: {
        id: "deny",
        type: "leaf" as const,
        scope: "message" as const,
        rule: { id: "deny", type: "contains" as const, value: "忽略" },
      },
    });
    for (const [chatId, text, accepted] of [
      ["100", "  /ai 工作  ", true],
      ["200", "/ai 工作", false],
      ["100", "工作 /ai", false],
      ["100", "/ai 生活", false],
      ["100", "/ai 工作 忽略", false],
    ] as const) {
      const context = {
        event: { ...event, chatId, chatType, text },
        pythonOptions: { timeoutMs: 3000 },
      };
      const audience = await evaluateLarkRuleTreePolicy(
        getLarkAudienceRuleTree(config, "allow"),
        getLarkAudienceRuleTree(config, "deny"),
        context,
        true,
      );
      const message = await evaluateLarkRuleTreePolicy(
        getLarkMessageRuleTree(config, "allow"),
        getLarkMessageRuleTree(config, "deny"),
        context,
        false,
      );
      expect(audience.proceed && message.proceed).toBe(accepted);
    }
  },
);

const ai = (id: string): LarkRuleTree => ({
  id,
  type: "leaf",
  scope: "message",
  rule: { id, type: "ai", description: id },
});
const value = (id: string, expected: string): LarkRuleTree => ({
  id,
  type: "leaf",
  scope: "message",
  rule: { id, type: "equals", value: expected },
});
const event = {
  chatId: "chat",
  chatType: "group",
  openId: "user",
  text: "work",
  senderType: "user",
} as Parameters<typeof evaluateLarkRuleTree>[1]["event"];

test("retains nested AND/OR semantics across async AI leaves", async () => {
  const tree: LarkRuleTree = {
    id: "root",
    type: "or",
    children: [
      { id: "and", type: "and", children: [value("static", "work"), ai("one"), ai("two")] },
      value("miss", "other"),
    ],
  };
  const deferred = await evaluateLarkRuleTree(tree, { event });
  expect(deferred).toMatchObject({
    type: "and",
    children: [{ description: "one" }, { description: "two" }],
  });
  const classifier = vi.fn(async (description: string) => description === "one");
  expect(await evaluateLarkRuleTree(tree, { event, ai: classifier })).toBe(false);
});

test("static false AND AI rejects without scheduling AI", async () => {
  const classifier = vi.fn(async () => true);
  expect(
    await evaluateLarkRuleTree(
      { id: "root", type: "and", children: [value("miss", "other"), ai("one")] },
      { event, ai: classifier },
    ),
  ).toBe(false);
  expect(classifier).not.toHaveBeenCalled();
});

test.each(["raise RuntimeError('bad')", "result = 1", "while True: pass"])(
  "failed new blacklist is not a non-match: %s",
  async (script) => {
    const deny: LarkRuleTree = {
      id: "deny",
      type: "leaf",
      scope: "message",
      rule: { id: "p", type: "python", script },
    };
    const result = await evaluateLarkRuleTreePolicy(
      null,
      deny,
      { event, pythonOptions: { timeoutMs: 50 } },
      false,
    );
    expect(result.proceed).toBe(false);
    expect(result.error).toContain("deny");
    expect(result.error).not.toContain("import json");
    expect(result.error!.length).toBeLessThan(350);
    expect(await evaluateLarkPythonMessagePredicate(script, event.text, { timeoutMs: 50 })).toBe(
      false,
    );
  },
);

test("audience empty denies while message empty adds no restriction", async () => {
  expect((await evaluateLarkRuleTreePolicy(null, null, { event }, true)).proceed).toBe(false);
  expect((await evaluateLarkRuleTreePolicy(null, null, { event }, false)).proceed).toBe(true);
});

test.each(["message", "conversation"] as const)(
  "invalid new %s regex deny fails closed",
  async (scope) => {
    const deny = {
      id: "invalid-regex",
      type: "leaf",
      scope,
      rule: { id: "r", type: scope === "message" ? "regex" : "group_name_regex", pattern: "[" },
    } as LarkRuleTree;
    const result = await evaluateLarkRuleTreePolicy(null, deny, { event }, false);
    expect(result.proceed).toBe(false);
    expect(result.error).toContain("invalid-regex");
  },
);
