import { describe, expect, it } from "vitest";
import {
  buildWorkbenchContacts,
  isBlockedWorkbenchMatter,
  isBlockedWorkbenchMessage,
  isFollowedWorkbenchMatter,
  isFollowedWorkbenchMessage,
  isWatchedWorkbenchGroup,
} from "./lark-workbench-contacts.js";
import type {
  LarkWorkbenchConfig,
  LarkWorkbenchConversation,
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
} from "@getpaseo/protocol/channel/lark/workbench-types";

const config = (overrides: Partial<LarkWorkbenchConfig> = {}): LarkWorkbenchConfig => ({
  accountId: "account",
  enabled: true,
  ...overrides,
});
const conversation = (
  overrides: Partial<LarkWorkbenchConversation> = {},
): LarkWorkbenchConversation => ({
  accountId: "account",
  chatId: "group-1",
  chatType: "group",
  name: "项目群",
  ...overrides,
});
const message = (overrides: Partial<LarkWorkbenchMessage> = {}): LarkWorkbenchMessage => ({
  id: "message",
  accountId: "account",
  accountVersion: 1,
  messageId: "message",
  chatId: "group-1",
  chatType: "group",
  senderId: "person-1",
  content: "内容",
  createTime: 1,
  outbound: false,
  source: "realtime",
  categories: ["mention"],
  completed: false,
  ...overrides,
});
const matter = (overrides: Partial<LarkWorkbenchMatter> = {}): LarkWorkbenchMatter => ({
  id: "matter",
  accountId: "account",
  accountVersion: 1,
  chatId: "group-1",
  chatType: "group",
  categories: ["mention"],
  messageIds: ["message"],
  messageCount: 1,
  senderIds: ["person-1"],
  preview: "内容",
  firstMessageAt: 1,
  lastMessageAt: 2,
  completed: false,
  summary: "",
  summaryStatus: "pending",
  summarySourceMessageIds: [],
  summaryRevision: 0,
  subMatters: [],
  ...overrides,
});

describe("飞书工作台联系人构建", () => {
  it("按人、群、机器人拆分关注、仅联系人和拉黑，并排除本人", () => {
    const contacts = buildWorkbenchContacts({
      accountId: "account",
      selfUserId: "self",
      config: config({
        watchedUserIds: ["person-1", "self"],
        contactUserIds: ["person-2"],
        watchedBotIds: ["bot-1"],
        watchedChatIds: ["group-1"],
        contactChatIds: ["group-3"],
        blockedChatIds: ["group-2"],
        blockedBotIds: ["bot-2"],
      }),
      conversations: [
        conversation(),
        conversation({ chatId: "group-2", name: "已拉黑群" }),
        conversation({
          chatId: "dm-1",
          chatType: "private",
          name: "张三",
          counterpartId: "person-1",
        }),
        conversation({
          chatId: "dm-2",
          chatType: "private",
          name: "李四",
          counterpartId: "person-2",
        }),
        conversation({
          chatId: "bot-dm-1",
          chatType: "private",
          name: "机器人甲",
          counterpartId: "bot-1",
        }),
        conversation({
          chatId: "bot-dm-2",
          chatType: "private",
          name: "机器人乙",
          counterpartId: "bot-2",
        }),
        conversation({ chatId: "group-3", name: "仅联系人群" }),
        conversation({
          chatId: "dm-3",
          chatType: "private",
          name: "王五",
          counterpartId: "person-3",
        }),
      ],
      profiles: [
        { userId: "person-1", name: "张三" },
        { userId: "person-2", name: "李四" },
        { userId: "person-3", name: "王五" },
        { userId: "bot-1", name: "机器人甲", chatterType: 2 },
        { userId: "bot-2", name: "机器人乙", chatterType: 2 },
        { userId: "self", name: "本人" },
      ],
    });
    expect(
      Object.fromEntries(
        contacts.map((contact) => [
          `${contact.kind}:${contact.id}`,
          contact.followed && !contact.blocked,
        ]),
      ),
    ).toEqual({
      "person:person-1": true,
      "person:person-2": false,
      "group:group-1": true,
      "group:group-3": false,
      "group:group-2": false,
      "bot:bot-1": true,
      "bot:bot-2": false,
    });
    expect(contacts.some((contact) => contact.id === "person-3")).toBe(false);
    expect(
      contacts
        .filter((contact) => contact.blocked)
        .map((contact) => `${contact.kind}:${contact.id}`),
    ).toEqual(["group:group-2", "bot:bot-2"]);
    expect(contacts.find((contact) => contact.id === "bot-1")?.chatId).toBe("bot-dm-1");
    expect(contacts.some((contact) => contact.id === "self")).toBe(false);
  });

  it("只展示主动添加、关注或拉黑的联系人，不默认纳入所有会话参与者", () => {
    const contacts = buildWorkbenchContacts({
      accountId: "account",
      config: config({
        watchedGroupRule: { userIds: ["member-1"], maxMemberCount: 3 },
        watchedChatIds: ["group-1", "group-missing"],
        blockedChatIds: ["group-1", "blocked-missing"],
        blockedBotIds: ["bot-missing"],
      }),
      conversations: [
        conversation({
          chatId: "group-1",
          membersComplete: true,
          memberCount: 2,
          memberIds: ["self", "member-1"],
        }),
        conversation({
          chatId: "group-2",
          name: "大群",
          membersComplete: true,
          memberCount: 3,
          memberIds: ["self", "member-1", "member-2"],
        }),
      ],
      profiles: [],
    });
    expect(contacts.find((contact) => contact.id === "group-1")).toMatchObject({
      followed: false,
      blocked: true,
    });
    expect(contacts.some((contact) => contact.id === "group-2")).toBe(false);
    expect(contacts.find((contact) => contact.id === "group-missing")).toMatchObject({
      followed: true,
      blocked: false,
    });
    expect(contacts.find((contact) => contact.id === "blocked-missing")).toMatchObject({
      kind: "group",
      blocked: true,
      followed: false,
    });
    expect(contacts.find((contact) => contact.id === "bot-missing")).toMatchObject({
      kind: "bot",
      blocked: true,
      followed: false,
    });
  });

  it("拉黑群、拉黑机器人及其私聊会话的消息和事项均被隐藏", () => {
    const chats = new Map<string, LarkWorkbenchConversation>([
      ["group-1", conversation()],
      ["bot-dm", conversation({ chatId: "bot-dm", chatType: "private", counterpartId: "bot-2" })],
    ]);
    const blocked = config({ blockedChatIds: ["group-1"], blockedBotIds: ["bot-2"] });
    expect(isBlockedWorkbenchMessage(blocked, chats, message())).toBe(true);
    expect(
      isBlockedWorkbenchMessage(
        blocked,
        chats,
        message({ chatId: "bot-dm", chatType: "private", senderId: "bot-2" }),
      ),
    ).toBe(true);
    expect(
      isBlockedWorkbenchMessage(
        blocked,
        chats,
        message({ chatId: "bot-dm", chatType: "private", senderId: "self", outbound: true }),
      ),
    ).toBe(true);
    expect(isBlockedWorkbenchMatter(blocked, chats, matter())).toBe(true);
    expect(
      isBlockedWorkbenchMatter(
        blocked,
        chats,
        matter({ chatId: "bot-dm", chatType: "private", senderIds: ["bot-2"] }),
      ),
    ).toBe(true);
    expect(
      isBlockedWorkbenchMatter(
        blocked,
        chats,
        matter({ chatId: "other-group", senderIds: ["bot-2"] }),
      ),
    ).toBe(true);
    expect(
      isBlockedWorkbenchMatter(
        blocked,
        chats,
        matter({ chatId: "other-group", senderIds: ["bot-2", "person-1"] }),
      ),
    ).toBe(false);
  });

  it("关注消息和关注事项只包含关注联系人，排除本人发出与拉黑项", () => {
    const chats = new Map<string, LarkWorkbenchConversation>([
      ["group-1", conversation()],
      [
        "group-rule",
        conversation({
          chatId: "group-rule",
          membersComplete: true,
          memberCount: 2,
          memberIds: ["self", "person-9"],
        }),
      ],
      ["dm-1", conversation({ chatId: "dm-1", chatType: "private", counterpartId: "person-1" })],
      ["dm-2", conversation({ chatId: "dm-2", chatType: "private", counterpartId: "person-2" })],
      ["bot-dm", conversation({ chatId: "bot-dm", chatType: "private", counterpartId: "bot-1" })],
    ]);
    const watched = config({
      watchedChatIds: ["group-1"],
      watchedGroupRule: { userIds: ["person-9"], maxMemberCount: 3 },
      watchedUserIds: ["person-1"],
      watchedBotIds: ["bot-1"],
      blockedBotIds: ["bot-2"],
    });
    expect(isWatchedWorkbenchGroup(watched, "group-1", chats.get("group-1"))).toBe(true);
    expect(isWatchedWorkbenchGroup(watched, "group-rule", chats.get("group-rule"))).toBe(true);
    expect(isFollowedWorkbenchMessage(watched, chats, message())).toBe(true);
    expect(isFollowedWorkbenchMessage(watched, chats, message({ chatId: "group-rule" }))).toBe(
      true,
    );
    expect(
      isFollowedWorkbenchMessage(
        watched,
        chats,
        message({ chatId: "dm-1", chatType: "private", senderId: "person-1" }),
      ),
    ).toBe(true);
    expect(
      isFollowedWorkbenchMessage(
        watched,
        chats,
        message({ chatId: "dm-1", chatType: "private", senderId: "self", outbound: true }),
      ),
    ).toBe(false);
    expect(
      isFollowedWorkbenchMessage(
        watched,
        chats,
        message({ chatId: "bot-dm", chatType: "private", senderId: "bot-1" }),
      ),
    ).toBe(true);
    expect(
      isFollowedWorkbenchMessage(
        watched,
        chats,
        message({ chatId: "dm-2", chatType: "private", senderId: "person-2" }),
      ),
    ).toBe(false);
    expect(isFollowedWorkbenchMatter(watched, chats, matter())).toBe(true);
    expect(
      isFollowedWorkbenchMatter(
        watched,
        chats,
        matter({ chatId: "dm-2", chatType: "private", senderIds: ["person-2"] }),
      ),
    ).toBe(false);
  });
});
