import { expect, it } from "vitest";
import type { LarkRuleTree } from "@getpaseo/protocol/channel/lark/rule-tree";
import type { LarkAvailableChat } from "./user-session/protocol/client.js";
import { personalScanChatMayMatch } from "./lark-personal-scan-scope.js";

const leaf = (type: string, values: Record<string, unknown> = {}, scope = "conversation") =>
  ({ id: type, type: "leaf", scope, rule: { id: type, type, ...values } }) as LarkRuleTree;
const chat = (values: Partial<LarkAvailableChat> = {}) =>
  ({ id: "10", type: 1, name: "peer", updateTime: 1, ...values }) as LarkAvailableChat;

it("filters a private user whitelist before reading unrelated message histories", () => {
  const tree: LarkRuleTree = {
    id: "and",
    type: "and",
    children: [
      leaf("private"),
      {
        id: "users",
        type: "or",
        children: [
          leaf("user_name", { name: "Alice", openId: "2" }, "user"),
          leaf("user_open_id", { openId: "3" }, "user"),
        ],
      },
    ],
  };
  expect(personalScanChatMayMatch(tree, null, chat({ counterpartId: "4" }))).toBe(false);
  expect(personalScanChatMayMatch(tree, null, chat({ counterpartId: "2" }))).toBe(true);
  expect(personalScanChatMayMatch(tree, null, chat())).toBe(true);
  expect(personalScanChatMayMatch(tree, null, chat({ type: 2 }))).toBe(false);
});

it("preserves OR branches and unknown script/category/first-message conditions", () => {
  const tree: LarkRuleTree = {
    id: "or",
    type: "or",
    children: [leaf("private"), leaf("group_name_regex", { pattern: "P[0123]" })],
  };
  expect(personalScanChatMayMatch(tree, null, chat({ type: 2, name: "P1 oncall" }))).toBe(true);
  expect(personalScanChatMayMatch(tree, null, chat({ type: 2, name: "other" }))).toBe(false);
  expect(personalScanChatMayMatch(tree, null, chat({ type: 2, name: "" }))).toBe(true);
  for (const rule of [
    leaf("python", { script: "result = True" }),
    leaf("group_first_message_regex", { pattern: "label" }),
    leaf("group_ai_category", { description: "oncall" }),
  ])
    expect(personalScanChatMayMatch(rule, null, chat({ type: 2 }))).toBe(true);
});

it("rejects only proven deny matches, and preserves unresolved group membership", () => {
  expect(
    personalScanChatMayMatch(
      leaf("all"),
      leaf("user_open_id", { openId: "2" }, "user"),
      chat({ counterpartId: "2" }),
    ),
  ).toBe(false);
  expect(
    personalScanChatMayMatch(leaf("all"), leaf("user_open_id", { openId: "2" }, "user"), chat()),
  ).toBe(true);
  expect(
    personalScanChatMayMatch(
      leaf("group", { chatId: "11", groupId: "directory-group" }),
      null,
      chat({ type: 2 }),
    ),
  ).toBe(true);
  expect(
    personalScanChatMayMatch(
      leaf("group", { chatId: "11", groupId: null }),
      null,
      chat({ type: 2 }),
    ),
  ).toBe(false);
  expect(personalScanChatMayMatch(null, null, chat())).toBe(false);
});
