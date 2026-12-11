import { expect, test, vi } from "vitest";
import type { LarkRuleTree } from "@getpaseo/protocol/messages";
import { evaluateLarkRuleTree, evaluateLarkRuleTreePolicy } from "./lark-rule-tree.js";
import { evaluateLarkPythonMessagePredicate } from "./lark-python-message-predicate.js";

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
