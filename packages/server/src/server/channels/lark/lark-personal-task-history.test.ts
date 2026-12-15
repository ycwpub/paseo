import { test, expect } from "vitest";
import {
  assertPersonalTaskHistoryAuthority,
  personalTaskHistoryBinding,
} from "./lark-personal-task-history.js";

const identity = {
  read: { type: "user" as const, accountId: "account" },
  reply: { type: "bot" as const, botId: "answer-bot" },
  configUpdatedAt: "revision",
  readAccountVersion: 2,
  readUserId: "owner",
  readRegion: "feishu" as const,
};
const task = {
  id: "task",
  modeId: "mode",
  agentId: "agent",
  status: "running",
  chatId: "group",
  messageId: "other-person-message",
  identity,
  rawMessage: { paseoSourceRevision: 1 },
};
const config = { id: "mode", enabled: true, updatedAt: "revision" };
const account = {
  id: "account",
  version: 2,
  userId: "owner",
  region: "feishu",
  state: "connected",
};

test("substitute reads with the task's personal account even when another user triggered it", () => {
  const binding = personalTaskHistoryBinding("substitute", task);
  expect(binding.accountId).toBe("account");
  expect(() =>
    assertPersonalTaskHistoryAuthority(binding, task, config, account, {
      agentId: "agent",
      chatId: "group",
      messageId: task.messageId,
    }),
  ).not.toThrow();
});

test.each([
  { ...task, status: "cancelled" },
  { ...task, hidden: true },
  { ...task, agentId: "other" },
  { ...task, chatId: "foreign" },
  { ...task, rawMessage: { paseoSourceRevision: 2 } },
])("revoked task binding is rejected: %j", (changed) => {
  expect(() =>
    assertPersonalTaskHistoryAuthority(
      personalTaskHistoryBinding("substitute", task),
      changed,
      config,
      account,
      { agentId: "agent", chatId: "group", messageId: task.messageId },
    ),
  ).toThrow();
});

test.each([
  { ...account, version: 3 },
  { ...account, state: "disconnected" },
  { ...account, userId: "other" },
])("account changes are rejected: %j", (changed) => {
  expect(() =>
    assertPersonalTaskHistoryAuthority(
      personalTaskHistoryBinding("substitute", task),
      task,
      config,
      changed,
      { agentId: "agent", chatId: "group", messageId: task.messageId },
    ),
  ).toThrow();
});
