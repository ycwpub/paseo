import { describe, expect, it } from "vitest";
import type {
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import {
  contactConfigPatch,
  contactRelationOf,
  draftKey,
  filterWorkbenchMatters,
  filterWorkbenchMessages,
  mergeWorkbenchMatters,
  mergeWorkbenchMessages,
  navigationItems,
} from "./model";

const message = (overrides: Partial<LarkWorkbenchMessage> = {}): LarkWorkbenchMessage => ({
  id: "item",
  accountId: "account",
  accountVersion: 1,
  messageId: "message",
  chatId: "chat",
  chatType: "private",
  senderId: "person",
  content: "会议邀请",
  createTime: 1,
  outbound: false,
  source: "realtime",
  categories: ["private", "meeting"],
  completed: false,
  ...overrides,
});

describe("飞书工作台状态", () => {
  it("保留会议事项、机器人私聊、事项看板与联系人导航", () => {
    expect(navigationItems.map((item) => item.label)).toContain("会议事项");
    expect(navigationItems.map((item) => item.label)).toContain("机器人私聊消息");
    expect(navigationItems.map((item) => item.label)).toContain("历史事项");
    expect(navigationItems.map((item) => item.label)).toContain("事项看板");
    expect(navigationItems.map((item) => item.label)).toContain("联系人");
    expect(navigationItems.map((item) => item.label)).toContain("AI 助理");
    expect(navigationItems).toHaveLength(12);
  });
  it("合并重复分类消息为同一个事项并采用服务端最新完成状态", () => {
    const merged = mergeWorkbenchMessages([message()], [message({ completed: true })]);
    expect(merged).toHaveLength(1);
    expect(merged[0].completed).toBe(true);
  });
  it("搜索按当前用户和会话筛选，不把其他身份消息带入", () => {
    expect(
      filterWorkbenchMessages(
        [
          message(),
          message({ id: "foreign", accountId: "other" }),
          message({ id: "another", chatId: "else" }),
        ],
        { accountId: "account", chatId: "chat", search: "邀请" },
      ).map((item) => item.id),
    ).toEqual(["item"]);
  });
  it("联系人分组优先拉黑，并生成群、机器人、人的配置补丁", () => {
    expect(
      contactRelationOf({
        accountId: "account",
        kind: "group",
        id: "group",
        name: "群",
        followed: true,
        blocked: true,
      }),
    ).toBe("blocked");
    const config = {
      accountId: "account",
      enabled: true,
      watchedChatIds: ["group"],
      blockedChatIds: ["old"],
      watchedBotIds: ["bot"],
      watchedUserIds: ["person"],
    };
    const group = {
      accountId: "account",
      kind: "group" as const,
      id: "group",
      chatId: "group",
      name: "群",
      followed: true,
      blocked: false,
    };
    expect(contactConfigPatch(group, config, "block")).toEqual({
      watchedChatIds: [],
      excludedWatchedChatIds: ["group"],
      blockedChatIds: ["old", "group"],
    });
    expect(contactConfigPatch(group, config, "unblock")).toEqual({
      blockedChatIds: ["old"],
    });
    expect(
      contactConfigPatch(
        { ...group, id: "other", chatId: "other", followed: false },
        { ...config, excludedWatchedChatIds: ["other"] },
        "follow",
      ),
    ).toEqual({
      watchedChatIds: ["group", "other"],
      excludedWatchedChatIds: [],
      blockedChatIds: ["old"],
    });
    const bot = {
      accountId: "account",
      kind: "bot" as const,
      id: "bot",
      name: "机器人",
      followed: true,
      blocked: false,
    };
    expect(contactConfigPatch(bot, { ...config, blockedBotIds: ["bot"] }, "follow")).toEqual({
      watchedBotIds: ["bot"],
      blockedBotIds: [],
    });
    expect(contactConfigPatch(bot, config, "block")).toEqual({
      watchedBotIds: [],
      watchedUserIds: ["person"],
      blockedBotIds: ["bot"],
    });
    const person = {
      accountId: "account",
      kind: "person" as const,
      id: "person",
      name: "小王",
      followed: true,
      blocked: false,
    };
    expect(contactConfigPatch(person, config, "unfollow")).toEqual({ watchedUserIds: [] });
    expect(contactConfigPatch({ ...group, followed: false }, config, "add")).toEqual({
      contactChatIds: ["group"],
    });
    expect(contactConfigPatch({ ...person, followed: false }, config, "add")).toEqual({
      contactUserIds: ["person"],
    });
    expect(contactConfigPatch(bot, config, "add")).toEqual({ contactBotIds: ["bot"] });
    expect(
      contactConfigPatch(
        { ...group, blocked: true },
        { ...config, contactChatIds: ["group"], blockedChatIds: ["old", "group"] },
        "remove",
      ),
    ).toEqual({
      contactChatIds: [],
      watchedChatIds: [],
      excludedWatchedChatIds: [],
      blockedChatIds: ["old"],
    });
    expect(
      contactConfigPatch(
        { ...person, followed: true },
        { ...config, contactUserIds: ["person"] },
        "remove",
      ),
    ).toEqual({ contactUserIds: [], watchedUserIds: [] });
  });
  it("飞书和 AI 草稿按主机、账号、会话和话题独立保存", () => {
    const base = draftKey("host", "account", "chat", "topic", "lark");
    expect(base).not.toBe(draftKey("host", "other", "chat", "topic", "lark"));
    expect(base).not.toBe(draftKey("host", "account", "chat", "topic", "ai"));
    expect(base).not.toBe(draftKey("other", "account", "chat", "topic", "lark"));
  });
  it("搜索可见资料名称，不借其它账号资料", () => {
    const items = [message({ senderName: undefined, chatName: undefined })];
    const scope = {
      accountId: "account",
      profiles: [
        { accountId: "account", userId: "person", name: "小王" },
        { accountId: "other", userId: "person", name: "其他资料" },
      ],
      conversations: [
        {
          accountId: "account",
          chatId: "chat",
          chatType: "private" as const,
          name: "研发会话",
          counterpartId: "person",
        },
      ],
    };
    expect(filterWorkbenchMessages(items, { ...scope, search: "小王" })).toEqual(items);
    expect(filterWorkbenchMessages(items, { ...scope, search: "研发" })).toEqual(items);
    expect(filterWorkbenchMessages(items, { ...scope, search: "其他资料" })).toEqual([]);
  });
  it("合并事项分页并按账号、会话和发送者筛选", () => {
    const matter = (overrides: Partial<LarkWorkbenchMatter> = {}): LarkWorkbenchMatter => ({
      id: "matter",
      accountId: "account",
      accountVersion: 1,
      chatId: "chat",
      chatType: "group",
      categories: ["mention"],
      messageIds: ["m1", "m2"],
      messageCount: 2,
      senderIds: ["person"],
      preview: "补充说明",
      previewSenderId: "person",
      previewSenderName: "小王",
      firstMessageAt: 1,
      lastMessageAt: 2,
      completed: false,
      summary: "",
      summaryStatus: "pending",
      summarySourceMessageIds: [],
      summaryRevision: 1,
      subMatters: [],
      ...overrides,
    });
    const merged = mergeWorkbenchMatters(
      [matter()],
      [matter({ completed: true, lastMessageAt: 3 })],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].completed).toBe(true);
    expect(
      filterWorkbenchMatters(
        [
          matter(),
          matter({ id: "foreign", accountId: "other" }),
          matter({ id: "another", chatId: "else" }),
        ],
        { accountId: "account", chatId: "chat", senderId: "person" },
      ).map((item) => item.id),
    ).toEqual(["matter"]);
  });
});
