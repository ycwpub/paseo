import { expect, it } from "vitest";
import { evaluateWorkbenchGroupRules } from "./lark-workbench-rules.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

it.each([
  { memberIds: ["1", "2"], memberCount: 2, membersComplete: false },
  { memberIds: undefined, memberCount: 2, membersComplete: true },
  { memberIds: ["1", "1"], memberCount: 2, membersComplete: true },
  { memberIds: ["1", ""], memberCount: 2, membersComplete: true },
  { memberIds: ["1"], memberCount: 2, membersComplete: true },
  { memberIds: [], memberCount: 0, membersComplete: true },
])("requires valid complete membership for the at-all count branch: %j", (members) => {
  const config = {
    accountId: "a",
    enabled: true,
    mentionAllRule: { senderIds: [], maxMemberCount: 10 },
  };
  const message = {
    chatId: "chat",
    fromId: "2",
    atUserIds: ["all"],
    raw: {},
  } as LarkIncomingMessage;
  const conversation = {
    accountId: "a",
    chatId: "chat",
    name: "chat",
    chatType: "group" as const,
    ...members,
  };
  expect(evaluateWorkbenchGroupRules(config, message, conversation).mentionAll).toBe(false);
  expect(
    evaluateWorkbenchGroupRules(
      { ...config, mentionAllRule: { senderIds: ["2"], maxMemberCount: 10 } },
      message,
      conversation,
    ).mentionAll,
  ).toBe(true);
});

it("permits the at-all count branch only with a complete matching unique roster", () => {
  expect(
    evaluateWorkbenchGroupRules(
      { accountId: "a", enabled: true, mentionAllRule: { senderIds: [], maxMemberCount: 3 } },
      { chatId: "chat", fromId: "2", atUserIds: ["all"], raw: {} } as LarkIncomingMessage,
      {
        accountId: "a",
        chatId: "chat",
        name: "chat",
        chatType: "group",
        memberCount: 2,
        memberIds: ["1", "2"],
        membersComplete: true,
      },
    ).mentionAll,
  ).toBe(true);
});

it("recognizes structured content at_all and excludes explicitly unfollowed groups", () => {
  const config = {
    accountId: "a",
    enabled: true,
    watchedGroupRule: { userIds: ["2"], maxMemberCount: 10 },
    excludedWatchedChatIds: ["chat"],
    mentionAllRule: { senderIds: ["2"], maxMemberCount: null },
  };
  const message = {
    chatId: "chat",
    fromId: "2",
    atUserIds: [],
    raw: { content: { at_all: true } },
  } as unknown as LarkIncomingMessage;
  expect(
    evaluateWorkbenchGroupRules(config, message, {
      accountId: "a",
      chatId: "chat",
      chatType: "group",
      name: "chat",
      memberIds: ["2"],
      memberCount: 3,
      membersComplete: true,
    }),
  ).toMatchObject({ mentionAll: true, watched: false });
});
