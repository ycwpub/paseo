import { describe, expect, it } from "vitest";
import type {
  LarkWorkbenchCategory,
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import {
  MATTER_SUMMARY_FALLBACK_RECENT,
  buildChatMatter,
  rebuildMattersFromMessages,
  selectMatterSummaryContext,
  syncMatterCompletion,
} from "./lark-workbench-matters.js";

const base = 1_760_000_000_000;
const message = (
  overrides: Partial<LarkWorkbenchMessage> & { categories?: LarkWorkbenchCategory[] } = {},
): LarkWorkbenchMessage => ({
  id: "index",
  accountId: "account",
  accountVersion: 1,
  messageId: "message",
  chatId: "chat",
  chatType: "group",
  senderId: "person",
  content: "消息",
  createTime: base,
  outbound: false,
  source: "realtime",
  categories: ["mention"],
  completed: false,
  ...overrides,
});

function rebuild(messages: LarkWorkbenchMessage[], existing?: LarkWorkbenchMatter[]) {
  return rebuildMattersFromMessages(messages, existing);
}

describe("飞书工作台会话级事项", () => {
  it("同一群聊跨时间、跨话题的命中消息与出站回复归入同一个事项，普通噪声不进入事项", () => {
    const messages = [
      message({ id: "i1", messageId: "m1", createTime: base }),
      message({
        id: "i2",
        messageId: "m2",
        createTime: base + 3 * 60 * 60_000,
        threadId: "thread-a",
        categories: ["mention", "meeting"],
      }),
      message({
        id: "i3",
        messageId: "m3",
        createTime: base + 4 * 60 * 60_000,
        content: "普通上下文",
        categories: [],
      }),
      message({
        id: "i4",
        messageId: "m4",
        createTime: base + 5 * 60 * 60_000,
        outbound: true,
        source: "outbound",
        content: "本人回复",
        categories: [],
      }),
    ];
    const matters = rebuild(messages);
    expect(matters).toHaveLength(1);
    expect(matters[0]).toMatchObject({
      chatId: "chat",
      messageCount: 3,
      messageIds: ["m1", "m2", "m4"],
      categories: ["mention", "meeting"],
      preview: "消息",
      summary: "",
      summaryStatus: "pending",
      subMatters: [],
      completed: false,
    });
  });
  it("不同会话分别建立事项，未命中规则的会话不建立事项", () => {
    const messages = [
      message({ id: "i1", messageId: "m1", chatId: "group-a", chatType: "group" }),
      message({
        id: "i2",
        messageId: "m2",
        chatId: "private-a",
        chatType: "private",
        categories: ["private"],
      }),
      message({
        id: "i3",
        messageId: "m3",
        chatId: "noise",
        chatType: "group",
        categories: [],
      }),
      message({
        id: "i4",
        messageId: "m4",
        chatId: "self",
        outbound: true,
        categories: [],
      }),
      message({
        id: "i5",
        messageId: "m5",
        chatId: "noise",
        chatType: "group",
        content: "普通群聊",
        categories: [],
      }),
    ];
    const matters = rebuild(messages);
    expect(matters.map((matter) => matter.chatId).sort()).toEqual(["group-a", "private-a"]);
  });
  it("先有普通消息不落缓存，命中规则后只为命中消息建立事项", () => {
    const first = message({ id: "i1", messageId: "m1", content: "背景", categories: [] });
    expect(rebuild([first])).toHaveLength(0);
    const matters = rebuild([
      first,
      message({ id: "i2", messageId: "m2", content: "@我处理", createTime: base + 60_000 }),
    ]);
    expect(matters[0]!.messageIds).toEqual(["m2"]);
    expect(matters[0]!.preview).toBe("@我处理");
  });
  it("新消息会更新原事项、递增总结版本并重新打开已完成事项", () => {
    const first = message({ id: "i1", messageId: "m1" });
    let matters = rebuild([first]);
    matters = syncMatterCompletion(matters, [{ ...first, completed: true }]);
    expect(matters[0]!.completed).toBe(true);
    const existing: LarkWorkbenchMatter = {
      ...matters[0]!,
      summary: "旧总结",
      summaryStatus: "ready",
      summaryUpdatedAt: "2026-12-19T00:00:00.000Z",
      summaryRevision: 3,
      subMatters: [
        {
          id: "sub-1",
          title: "子事项",
          summary: "说明",
          status: "open",
          messageIds: ["m1"],
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
      ],
    };
    const second = message({
      id: "i2",
      messageId: "m2",
      content: "新消息",
      createTime: base + 60_000,
    });
    const updated = buildChatMatter({
      accountId: "account",
      chatId: "chat",
      messages: [first, second],
      existing,
      reopen: true,
    })!;
    expect(updated.id).toBe(existing.id);
    expect(updated.completed).toBe(false);
    expect(updated.summaryRevision).toBe(4);
    expect(updated.summaryStatus).toBe("pending");
    expect(updated.summary).toBe("旧总结");
    expect(updated.subMatters[0]!.id).toBe("sub-1");
    expect(updated.messageIds).toEqual(["m1", "m2"]);
  });
  it("相同消息重放保持总结状态和版本不变", () => {
    const first = message({ id: "i1", messageId: "m1" });
    const existing: LarkWorkbenchMatter = {
      ...buildChatMatter({ accountId: "account", chatId: "chat", messages: [first] })!,
      summary: "总结",
      summaryStatus: "ready",
      summaryRevision: 2,
    };
    const unchanged = buildChatMatter({
      accountId: "account",
      chatId: "chat",
      messages: [first],
      existing,
      reopen: false,
    })!;
    expect(unchanged.summaryStatus).toBe("ready");
    expect(unchanged.summaryRevision).toBe(2);
    expect(unchanged.summary).toBe("总结");
  });
  it("汇总某条消息时取所有 @ 消息前后各 3 条，去重后保持顺序", () => {
    const messages = Array.from({ length: 12 }, (_, index) =>
      message({
        id: `i${index}`,
        messageId: `m${index}`,
        createTime: base + index * 1000,
        content: String(index),
        categories: index === 5 || index === 6 ? ["mention"] : [],
      }),
    );
    const context = selectMatterSummaryContext(messages);
    expect(context.sourceMessageIds).toEqual(["m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9"]);
    expect(context.mentionMessageIds).toEqual(["m5", "m6"]);
    expect(context.radius).toEqual({ before: 3, after: 3 });
    expect(context.totalMessages).toBe(12);
  });
  it("支持模型要求的上下文扩展，私聊取全部消息，群聊无 @ 时取最近消息", () => {
    const group = Array.from({ length: 10 }, (_, index) =>
      message({
        id: `i${index}`,
        messageId: `m${index}`,
        createTime: base + index * 1000,
        categories: index === 5 ? ["mention"] : [],
      }),
    );
    const expanded = selectMatterSummaryContext(group, { before: 5, after: 0 });
    expect(expanded.sourceMessageIds).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"]);
    const privateMessages = Array.from({ length: 4 }, (_, index) =>
      message({
        id: `p${index}`,
        messageId: `pm${index}`,
        chatType: "private",
        categories: ["private"],
        createTime: base + index * 1000,
      }),
    );
    expect(selectMatterSummaryContext(privateMessages).sourceMessageIds).toEqual([
      "pm0",
      "pm1",
      "pm2",
      "pm3",
    ]);
    const watched = Array.from({ length: MATTER_SUMMARY_FALLBACK_RECENT + 5 }, (_, index) =>
      message({
        id: `w${index}`,
        messageId: `wm${index}`,
        categories: ["watched_group"],
        createTime: base + index * 1000,
      }),
    );
    const fallback = selectMatterSummaryContext(watched);
    expect(fallback.sourceMessageIds).toHaveLength(MATTER_SUMMARY_FALLBACK_RECENT);
    expect(fallback.sourceMessageIds[0]).toBe("wm5");
  });
});
