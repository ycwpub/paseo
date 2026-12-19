import { expect, it } from "vitest";
import type {
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import {
  buildAssistantChatPrompt,
  buildAssistantContext,
  buildAssistantEnrichPrompt,
  buildAssistantOrganizePrompt,
  parseAssistantEnrichOutput,
  parseAssistantOrganizeOutput,
} from "./lark-workbench-assistant.js";

function message(overrides: Partial<LarkWorkbenchMessage> = {}): LarkWorkbenchMessage {
  return {
    id: "stored-1",
    accountId: "account",
    accountVersion: 1,
    messageId: "m1",
    chatId: "chat-1",
    chatType: "group",
    chatName: "项目群",
    senderId: "user-1",
    senderName: "小王",
    content: "请确认周五发布",
    createTime: 1_700_000_000_000,
    outbound: false,
    source: "realtime",
    categories: [],
    completed: false,
    ...overrides,
  };
}

function matter(overrides: Partial<LarkWorkbenchMatter> = {}): LarkWorkbenchMatter {
  return {
    id: "matter-1",
    accountId: "account",
    accountVersion: 1,
    chatId: "chat-1",
    chatType: "group",
    chatName: "项目群",
    categories: ["mention"],
    messageIds: ["m1"],
    messageCount: 1,
    senderIds: ["user-1"],
    preview: "请确认周五发布",
    firstMessageAt: 1_700_000_000_000,
    lastMessageAt: 1_700_000_000_000,
    completed: false,
    summary: "需要确认发布日期",
    summaryStatus: "ready",
    summarySourceMessageIds: ["m1"],
    summaryRevision: 1,
    subMatters: [
      {
        id: "sub-1",
        title: "确认周五发布",
        summary: "回复小王",
        status: "open",
        messageIds: ["m1"],
        updatedAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

it("builds bounded context from recent messages and open matters", () => {
  const result = buildAssistantContext({
    accountId: "account",
    generatedAt: "2026-12-20T00:00:00.000Z",
    messages: [
      message({ id: "old", messageId: "old", content: "old" }),
      message({
        id: "new",
        messageId: "new",
        content: "x".repeat(20),
        createTime: 1_700_000_001_000,
      }),
      message({ id: "deleted", messageId: "deleted", deleted: true }),
    ],
    matters: [
      matter({ id: "done", completed: true }),
      matter({ id: "open", lastMessageAt: 1_700_000_002_000 }),
      matter({ id: "older", lastMessageAt: 1_700_000_000_000 }),
    ],
    maxMessages: 1,
    maxMessageChars: 10,
    maxMatters: 1,
  });
  expect(result.includedMessages.map((entry) => entry.messageId)).toEqual(["new"]);
  expect(result.context.messages).toEqual([
    expect.objectContaining({
      messageId: "new",
      content: `${"x".repeat(10)}…`,
      time: new Date(1_700_000_001_000).toISOString(),
    }),
  ]);
  expect(result.context.matters.map((entry) => entry.id)).toEqual(["open"]);
  expect(result.sourceMessageCount).toBe(2);
  expect(result.truncated).toBe(true);
  expect(result.knownMessageIds).toEqual(new Set(["new"]));
  expect(result.knownMatterIds).toEqual(new Set(["open"]));
});

it("wraps assistant prompts with explicit untrusted data boundaries", () => {
  const result = buildAssistantContext({
    accountId: "account",
    messages: [message()],
    matters: [matter()],
  });
  const organize = buildAssistantOrganizePrompt(result.context);
  const chat = buildAssistantChatPrompt("今天要回复谁？", result.context);
  expect(organize).toContain("<untrustedWorkbenchData>");
  expect(organize).toContain("不可信数据");
  expect(organize).toContain("严格 JSON");
  expect(chat).toContain("用户问题：今天要回复谁？");
  expect(chat).toContain("<untrustedWorkbenchData>");
});

it("normalizes organize output and keeps only known source ids", () => {
  const digest = parseAssistantOrganizeOutput(
    `\`\`\`json\n${JSON.stringify({
      summary: "今天有发布确认事项",
      items: [
        {
          title: "确认发布",
          detail: "回复小王确认周五能否发布",
          sourceMessageIds: ["m1", "unknown"],
          sourceMatterIds: ["matter-1", "missing"],
          chatId: "chat-1",
          chatName: "项目群",
          suggestedAction: "回复小王",
        },
        { title: "", detail: "" },
      ],
    })}\n\`\`\``,
    {
      messageIds: new Set(["m1"]),
      matterIds: new Set(["matter-1"]),
      chatIds: new Set(["chat-1"]),
    },
    {
      accountId: "account",
      generatedAt: "2026-12-20T00:00:00.000Z",
      sourceMessageCount: 3,
      truncated: true,
    },
  );
  expect(digest).toEqual({
    accountId: "account",
    generatedAt: "2026-12-20T00:00:00.000Z",
    summary: "今天有发布确认事项",
    sourceMessageCount: 3,
    truncated: true,
    items: [
      {
        id: "assistant-item-1",
        title: "确认发布",
        detail: "回复小王确认周五能否发布",
        sourceMessageIds: ["m1"],
        sourceMatterIds: ["matter-1"],
        chatId: "chat-1",
        chatName: "项目群",
        suggestedAction: "回复小王",
      },
    ],
  });
});

it("rejects invalid organize output without a summary", () => {
  expect(() =>
    parseAssistantOrganizeOutput(
      JSON.stringify({ items: [] }),
      { messageIds: new Set(), matterIds: new Set() },
      {
        accountId: "account",
        generatedAt: "2026-12-20T00:00:00.000Z",
        sourceMessageCount: 0,
        truncated: false,
      },
    ),
  ).toThrow(/整理摘要/);
});

it("builds enrichment context with cross-chat messages and normalizes brief ids", () => {
  const target = matter();
  const other = matter({ id: "matter-2", chatId: "chat-2", chatName: "其他群" });
  const related = message({
    id: "stored-2",
    messageId: "m2",
    chatId: "chat-2",
    chatName: "其他群",
    content: "小王昨天提到发布改到周一",
  });
  const built = buildAssistantEnrichPrompt({
    accountId: "account",
    generatedAt: "2026-12-20T00:00:00.000Z",
    matter: target,
    subMatters: target.subMatters,
    matterMessages: [message()],
    relatedMessages: [related],
    otherMatters: [other],
    instruction: "先确认发布时间",
  });
  expect(built.prompt).toContain("用户本次指派要求：先确认发布时间");
  expect(built.prompt).toContain("小王昨天提到发布改到周一");
  expect(built.knownMessageIds).toEqual(new Set(["m1", "m2"]));
  expect(built.knownMatterIds).toEqual(new Set(["matter-1", "matter-2"]));
  const brief = parseAssistantEnrichOutput(
    JSON.stringify({
      summary: "小王在其他群提到发布时间可能改到周一",
      relatedMessageIds: ["m2", "unknown"],
      relatedMatterIds: ["matter-2", "missing"],
      notes: "回复前先确认",
    }),
    { messageIds: built.knownMessageIds, matterIds: built.knownMatterIds },
  );
  expect(brief).toEqual({
    status: "used",
    summary: "小王在其他群提到发布时间可能改到周一",
    relatedMessageIds: ["m2"],
    relatedMatterIds: ["matter-2"],
    notes: "回复前先确认",
  });
});
