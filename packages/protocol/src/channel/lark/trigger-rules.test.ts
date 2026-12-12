import { expect, test } from "vitest";
import { getLarkRuleTreeChatIds, migrateLarkTriggerRules } from "./trigger-rules.js";
import type { LarkRuleTree } from "./rule-tree.js";

const all: LarkRuleTree = {
  id: "all",
  type: "leaf",
  scope: "conversation",
  rule: { id: "all", type: "all" },
};
const chat = (id: string): LarkRuleTree => ({
  id,
  type: "leaf",
  scope: "conversation",
  rule: { id, type: "group", chatId: id, groupId: null, name: null },
});

test("moves constraints once and migrates inactive account bindings", () => {
  const config = {
    audienceAllowTree: all,
    listenChats: ["100", "100"],
    triggerPrefix: '/ai"\\中文',
    identityBindings: [
      {
        identity: { type: "user", accountId: "other" },
        audienceAllowTree: all,
        listenChats: ["200"],
      },
    ],
  };
  const migrated = migrateLarkTriggerRules(config);
  expect(getLarkRuleTreeChatIds(migrated.audienceAllowTree)).toEqual(["100"]);
  expect(getLarkRuleTreeChatIds(migrated.identityBindings[0]!.audienceAllowTree)).toEqual(["200"]);
  expect(migrated.identityBindings[0]).toHaveProperty("messageAllowTree");
  expect(migrateLarkTriggerRules(migrated)).toEqual(migrated);
  expect(config.listenChats).toEqual(["100", "100"]);
});

test("keeps active account constraints when prefix migration creates top-level trees", () => {
  const identity = { type: "user" as const, accountId: "active" };
  const message: LarkRuleTree = {
    id: "work",
    type: "leaf",
    scope: "message",
    rule: { id: "work", type: "contains", value: "工作" },
  };
  const migrated = migrateLarkTriggerRules({
    readIdentity: identity,
    triggerPrefix: "/ai",
    identityBindings: [{ identity, audienceAllowTree: all, messageAllowTree: message }],
  });
  expect(migrated).toMatchObject({
    messageAllowTree: {
      type: "and",
      children: [message, { scope: "message", rule: { type: "python" } }],
    },
  });
  expect(migrateLarkTriggerRules(migrated)).toEqual(migrated);
});

test.each([
  { audienceAllowTree: null },
  { audienceAllowRuleGroups: [] },
  { audienceAllowlist: [] },
])("keeps explicit empty audience whitelist closed: %j", (config) => {
  expect(migrateLarkTriggerRules({ ...config, listenChats: ["100"] }).audienceAllowTree).toBeNull();
});

test("keeps legacy default group eligibility and deny predicates", () => {
  const config = {
    listenChats: ["oc-a"],
    audienceDenyTree: chat("blocked"),
    messageDenyTree: null,
  };
  const migrated = migrateLarkTriggerRules(config);
  expect(JSON.stringify(migrated)).toContain("all_groups");
  expect(migrated.audienceDenyTree).toEqual(config.audienceDenyTree);
  expect(migrated.messageDenyTree).toBeNull();
});

test("plans finite ranges conservatively across AND/OR and unknown scripts", () => {
  expect(getLarkRuleTreeChatIds(null)).toEqual([]);
  expect(getLarkRuleTreeChatIds(all)).toBeNull();
  const finite: LarkRuleTree = { id: "or", type: "or", children: [chat("a"), chat("b")] };
  expect(getLarkRuleTreeChatIds(finite)).toEqual(["a", "b"]);
  expect(
    getLarkRuleTreeChatIds({ id: "and", type: "and", children: [finite, chat("b"), all] }),
  ).toEqual(["b"]);
  expect(getLarkRuleTreeChatIds({ id: "or", type: "or", children: [finite, all] })).toBeNull();
  for (const script of [
    'result = value in ["a"] or True',
    "result = value in [1]",
    "result = value in [invalid]",
  ])
    expect(
      getLarkRuleTreeChatIds({
        id: "p",
        type: "leaf",
        scope: "conversation",
        rule: { id: "p", type: "python", script },
      }),
    ).toBeNull();
});

test("rejects over-limit migration without altering original rules", () => {
  const tree: LarkRuleTree = {
    id: "root",
    type: "and",
    children: Array.from({ length: 127 }, (_, n) => chat(String(n))),
  };
  const config = { audienceAllowTree: tree, listenChats: ["oc-a"] };
  expect(() => migrateLarkTriggerRules(config)).toThrow("原配置未保存");
  expect(config.listenChats).toEqual(["oc-a"]);
  expect(tree.children).toHaveLength(127);
  let deep: LarkRuleTree = all;
  for (let n = 0; n < 7; n++) deep = { id: `or-${n}`, type: "or", children: [deep] };
  expect(() => migrateLarkTriggerRules({ audienceAllowTree: deep, listenChats: ["a"] })).toThrow(
    "8 层",
  );
});

test("avoids collisions with authored migration node IDs", () => {
  const original = { ...all, id: "legacy-listen-chats" };
  const migrated = migrateLarkTriggerRules({ audienceAllowTree: original, listenChats: ["a"] });
  expect(migrated.audienceAllowTree).toMatchObject({
    children: [{ id: "legacy-listen-chats" }, { id: "legacy-listen-chats-1" }],
  });
});
