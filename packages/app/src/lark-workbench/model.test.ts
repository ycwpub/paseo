import { describe, expect, it } from "vitest";
import type { LarkWorkbenchMessage } from "@getpaseo/protocol/channel/lark/workbench-types";
import {
  draftKey,
  filterWorkbenchMessages,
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
  it("保留会议事项和机器人私聊导航", () => {
    expect(navigationItems.map((item) => item.label)).toContain("会议事项");
    expect(navigationItems.map((item) => item.label)).toContain("机器人私聊消息");
    expect(navigationItems.map((item) => item.label)).toContain("历史事项");
    expect(navigationItems).toHaveLength(9);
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
});
