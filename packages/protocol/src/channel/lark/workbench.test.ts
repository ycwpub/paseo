import { describe, expect, it } from "vitest";
import { findStrictObjectPaths } from "../../validation/wire-schema-audit.js";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../../messages.js";
import { LarkWorkbenchRequestSchema, LarkWorkbenchResponseSchema } from "./workbench.js";

describe("Lark workbench wire contract", () => {
  it("preserves bounded matter and message search on the wire", () => {
    const action = {
      op: "messages",
      accountId: "a",
      filter: "all",
      completed: true,
      search: "历史会议",
    };
    const envelope = { type: "channel.lark.workbench.manage.request", requestId: "search" };
    expect(LarkWorkbenchRequestSchema.parse({ ...envelope, action }).action).toEqual(action);
    expect(
      LarkWorkbenchRequestSchema.safeParse({
        ...envelope,
        action: { ...action, search: "x".repeat(1001) },
      }).success,
    ).toBe(false);
  });
  it("registers a correlated manage request and optional result payload", () => {
    const request = {
      type: "channel.lark.workbench.manage.request",
      requestId: "list-1",
      action: { op: "list" },
    };
    const response = {
      type: "channel.lark.workbench.manage.response",
      payload: { requestId: "list-1", error: null },
    };
    expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
    expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
  });

  it.each([
    { op: "configure", accountId: "a", config: { enabled: true, defaultProjectId: "p" } },
    { op: "messages", accountId: "a", filter: "meeting", cursor: "opaque" },
    { op: "sync", accountId: "a", chatId: "123", threadId: "456", cursor: "older" },
    {
      op: "context",
      accountId: "a",
      chatId: "123",
      messageId: "m1",
      direction: "older",
      limit: 50,
    },
    { op: "complete", accountId: "a", messageIds: ["789"], completed: true },
    { op: "meetings", accountId: "a", search: "周会", status: "upcoming", completed: false },
    { op: "complete_meeting", accountId: "a", meetingIds: ["m1"], completed: true },
    { op: "send", accountId: "a", chatId: "123", text: "hello", clientRequestId: "send-1" },
    {
      op: "conversation",
      accountId: "a",
      chatId: "123",
      settings: {
        projectId: "p",
        summaryProjectId: "sp",
        summaryProvider: "claude",
        summaryModel: "sm",
        summaryModelScenarioId: "ss",
      },
    },
    { op: "ai", accountId: "a", chatId: "123", matterId: "m1", kind: "summary" },
    { op: "ai", accountId: "a", chatId: "123", kind: "summary" },
    { op: "ai", accountId: "a", chatId: "123", kind: "reply", agentId: "agent-handle" },
    { op: "matters", accountId: "a", summarized: true },
    {
      op: "handle_matter",
      accountId: "a",
      matterId: "m1",
      subMatterIds: ["s1", "s2"],
      sendMode: "review",
    },
    { op: "handle_matter", accountId: "a", matterId: "m1", sendMode: "review", detach: true },
    { op: "handoff", accountId: "a", matterId: "m1" },
    { op: "assistant", accountId: "a", action: "status" },
    { op: "assistant", accountId: "a", action: "organize" },
    { op: "assistant", accountId: "a", action: "chat", prompt: "今天要回复谁？" },
    {
      op: "matter_settings",
      accountId: "a",
      matterId: "m1",
      settings: {
        projectId: "mp",
        model: "mm",
        summaryProjectId: "msp",
        summaryModelScenarioId: "mss",
      },
    },
  ])("preserves the $op action without normalization on the wire", (action) => {
    expect(
      LarkWorkbenchRequestSchema.parse({
        type: "channel.lark.workbench.manage.request",
        requestId: "r",
        action,
      }).action,
    ).toEqual(action);
  });

  it("rejects sends without an idempotency key and unbounded message pages", () => {
    const envelope = { type: "channel.lark.workbench.manage.request", requestId: "r" };
    expect(
      LarkWorkbenchRequestSchema.safeParse({
        ...envelope,
        action: { op: "send", accountId: "a", chatId: "123", text: "hello" },
      }).success,
    ).toBe(false);
    expect(
      LarkWorkbenchRequestSchema.safeParse({
        ...envelope,
        action: { op: "messages", accountId: "a", limit: 501 },
      }).success,
    ).toBe(false);
  });
  it("accepts empty rules for clearing and group exclusions", () => {
    const action = {
      op: "configure",
      accountId: "a",
      config: {
        watchedGroupRule: { userIds: [], maxMemberCount: null },
        excludedWatchedChatIds: ["123"],
      },
    };
    expect(
      LarkWorkbenchRequestSchema.parse({
        type: "channel.lark.workbench.manage.request",
        requestId: "r",
        action,
      }).action,
    ).toEqual(action);
  });

  it("preserves meeting list responses and empty-meeting auto completion config", () => {
    const action = {
      op: "configure",
      accountId: "a",
      config: {
        enabled: true,
        autoCompleteEmptyMeetings: true,
        summaryProjectId: "summary-project",
        summaryProvider: "claude",
        summaryModel: "summary-model",
        summaryModelScenarioId: "summary-scenario",
        matterSummaryBackground: false,
      },
    };
    expect(
      LarkWorkbenchRequestSchema.parse({
        type: "channel.lark.workbench.manage.request",
        requestId: "r",
        action,
      }).action,
    ).toEqual(action);
    const response = LarkWorkbenchResponseSchema.parse({
      type: "channel.lark.workbench.manage.response",
      payload: {
        requestId: "r",
        error: null,
        meetings: [
          {
            id: "meeting-id",
            accountId: "a",
            accountVersion: 1,
            title: "周会",
            status: "completed",
            hasMinutes: true,
            minutesUrl: "https://foo.feishu.cn/minutes/abc",
            messageIds: ["m1"],
            lastMessageAt: 1,
            summary: "总结",
            summaryStatus: "ready",
            subMatters: [],
            noMatters: true,
            completed: true,
            autoCompleted: false,
          },
        ],
      },
    });
    expect(response.payload.meetings?.[0]).toMatchObject({
      title: "周会",
      noMatters: true,
      completed: true,
    });
  });

  it("keeps the delegated AI session id optional on handoff responses", () => {
    const response = LarkWorkbenchResponseSchema.parse({
      type: "channel.lark.workbench.manage.response",
      payload: {
        requestId: "r",
        error: null,
        agentId: "agent-handle",
        handoff: {
          matterId: "m1",
          chatId: "c1",
          agentId: "agent-handle",
          text: "",
          sendMode: "review",
          clientRequestId: "handoff-1",
          status: "running",
        },
      },
    });
    expect(response.payload.handoff).toMatchObject({
      agentId: "agent-handle",
      status: "running",
    });
    expect(
      LarkWorkbenchResponseSchema.parse({
        type: "channel.lark.workbench.manage.response",
        payload: {
          requestId: "r",
          error: null,
          handoff: {
            matterId: "m1",
            chatId: "c1",
            text: "处理结果",
            sendMode: "review",
            clientRequestId: "handoff-1",
          },
        },
      }).payload.handoff?.agentId,
    ).toBeUndefined();
  });

  it("preserves assistant digest, status and handoff brief payloads", () => {
    const digest = {
      accountId: "a",
      generatedAt: "2026-12-20T00:00:00.000Z",
      summary: "整理摘要",
      items: [
        {
          id: "assistant-item-1",
          title: "确认发布",
          detail: "回复小王",
          sourceMessageIds: ["m1"],
          sourceMatterIds: ["matter-1"],
          suggestedAction: "回复小王",
        },
      ],
      sourceMessageCount: 3,
      truncated: false,
    };
    const brief = {
      status: "used",
      summary: "小王昨天提到发布时间变化",
      relatedMessageIds: ["m2"],
      relatedMatterIds: ["matter-2"],
    };
    const response = LarkWorkbenchResponseSchema.parse({
      type: "channel.lark.workbench.manage.response",
      payload: {
        requestId: "r",
        error: null,
        assistantStatus: { enabled: true, assistantId: "assistant-1", digest },
        assistantDigest: digest,
        assistantBrief: brief,
        handoff: {
          matterId: "m1",
          chatId: "c1",
          text: "处理结果",
          sendMode: "review",
          clientRequestId: "handoff-1",
          assistantBrief: brief,
        },
      },
    });
    expect(response.payload.assistantStatus).toMatchObject({
      enabled: true,
      assistantId: "assistant-1",
      digest: { summary: "整理摘要" },
    });
    expect(response.payload.assistantDigest?.items[0]).toMatchObject({
      title: "确认发布",
      sourceMessageIds: ["m1"],
    });
    expect(response.payload.handoff?.assistantBrief).toEqual(brief);
  });

  it("accepts unknown object fields for protocol evolution", () => {
    expect(
      LarkWorkbenchResponseSchema.parse({
        type: "channel.lark.workbench.manage.response",
        futureEnvelopeField: true,
        payload: { requestId: "r", error: null, futurePayloadField: true },
      }).payload,
    ).toEqual({ requestId: "r", error: null });
    expect(findStrictObjectPaths(LarkWorkbenchRequestSchema)).toEqual([]);
    expect(findStrictObjectPaths(LarkWorkbenchResponseSchema)).toEqual([]);
  });
});
