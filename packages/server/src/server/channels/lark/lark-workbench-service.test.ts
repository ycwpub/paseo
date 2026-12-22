import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { LarkUserIdentityService } from "./user-session/service.js";
import { LarkWorkbenchService, type WorkbenchAIInput } from "./lark-workbench-service.js";
import { LarkWorkbenchStore } from "./lark-workbench-store.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import type { LarkWorkbenchResponse } from "@getpaseo/protocol/channel/lark/workbench-types";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
const message = (id: string): LarkIncomingMessage => ({
  messageId: id,
  type: 2,
  chatId: "10",
  chatType: 1,
  fromId: "2",
  content: "original",
  rootId: "",
  parentId: "",
  threadId: "",
  createTime: Date.now(),
  position: +id,
  cid: "",
  atUserIds: [],
  atMe: false,
  raw: {},
});
interface ClearMatterUnreadInput {
  accountId: string;
  chatIds: string[];
  agentIds: string[];
}
type MarkReadInput = Parameters<NonNullable<LarkProtocolClientLike["markRead"]>>[0];
type MarkReadResult = Awaited<ReturnType<NonNullable<LarkProtocolClientLike["markRead"]>>>;
async function setup(
  options: {
    debounceMs?: number;
    organizeDebounceMs?: number;
    runAI?: (input: WorkbenchAIInput) => Promise<{ agentId: string; summary?: string }>;
    tasks?: (accountId?: string) => NonNullable<LarkWorkbenchResponse["tasks"]>;
    clearMatterUnread?: (input: ClearMatterUnreadInput) => Promise<void> | void;
    markRead?: (input: MarkReadInput) => Promise<MarkReadResult>;
    assistant?: {
      ensure: (existingId: string | null | undefined) => Promise<{ id: string; name?: string }>;
    };
  } = {},
) {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-service-"));
  const sendText = vi.fn<LarkProtocolClientLike["sendText"]>(async () => ({ messageId: "999" }));
  const markRead = vi.fn<NonNullable<LarkProtocolClientLike["markRead"]>>(
    options.markRead ?? (async () => ({ lastMessagePosition: 0, newMessageCount: 0 })),
  );
  const client: LarkProtocolClientLike = {
    start: (h) => h.onStatus({ state: "connected" }),
    stop: () => {},
    reconnect: () => {},
    sendText,
    markRead,
    groupHistoryPage: vi.fn(async (input) => ({
      messages: [message(input.token ? "101" : "102")],
      nextToken: input.token ? null : "older",
    })),
    threadHistoryPage: vi.fn(async () => ({
      messages: [{ ...message("103"), threadId: "50", rootId: "50" }],
      nextToken: null,
    })),
    listChats: async () => [
      {
        id: "10",
        name: "Private",
        type: 1,
        memberCount: 2,
        userCount: 2,
        chatMode: 1,
        lastMessagePosition: 102,
        avatarUrl: "",
        updateTime: Date.now(),
      },
    ],
    recentHistory: async () => [message("104")],
  };
  const identity = new LarkUserIdentityService(home, {
    createClient: () => client,
    run: async () => {
      throw new Error("Browsing must not run substitute tasks");
    },
  });
  await identity.initialize();
  const account = await identity.store.connect({
    account: { userId: "1", name: "Owner" },
    credentials: {
      region: "feishu",
      userId: "1",
      cookies: { session: "test" },
      savedAt: 1,
      appKey: "key",
      csrfToken: "csrf",
      deviceId: "d",
      webAppId: "1",
    },
  });
  const runAI = vi.fn(options.runAI ?? (async () => ({ agentId: "agent-1", summary: "summary" })));
  const clearMatterUnread = vi.fn<(input: ClearMatterUnreadInput) => Promise<void> | void>(
    options.clearMatterUnread ?? (async () => {}),
  );
  const service = new LarkWorkbenchService(home, {
    identity,
    runAI,
    bindConversation: async () => ({}),
    ...(options.tasks ? { tasks: options.tasks } : {}),
    ...(options.assistant ? { assistant: options.assistant } : {}),
    clearMatterUnread,
    matterSummaryDebounceMs: options.debounceMs ?? 15_000,
    assistantOrganizeDebounceMs: options.organizeDebounceMs ?? 15_000,
  });
  await service.initialize();
  await identity.start();
  await service.manage("r", {
    op: "configure",
    accountId: account.id,
    config: { enabled: true, defaultProjectId: "project-a" },
  });
  cleanup.push(async () => {
    service.stop();
    await identity.stop();
    await rm(home, { recursive: true, force: true });
  });
  return { service, identity, account, client, sendText, markRead, runAI, clearMatterUnread, home };
}
it("persists all visible realtime messages independently of substitute task admission", async () => {
  const s = await setup();
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("105"), type: 5, fromId: "1" },
    "realtime",
  );
  const result = await s.service.manage("r", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(result.error).toBeNull();
  expect(result.messages).toEqual([expect.objectContaining({ messageId: "105", outbound: true })]);
});
it("automatically filters observed messages into persisted matters for the workbench frontend", async () => {
  const s = await setup();
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("201"), fromId: "2", raw: { fromType: 1, senderName: "小王" } },
    "realtime",
  );
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    {
      ...message("202"),
      fromId: "2",
      content: "请确认时间",
      raw: { fromType: 1, senderName: "小王" },
    },
    "realtime",
  );
  const listed = await s.service.manage("matters", {
    op: "matters",
    accountId: s.account.id,
  });
  expect(listed.error).toBeNull();
  expect(listed.matters).toEqual([
    expect.objectContaining({
      messageIds: ["201", "202"],
      messageCount: 2,
      categories: ["private"],
      completed: false,
    }),
  ]);
  expect(listed.counts).toMatchObject({ all: 1, messages: 2, private: 1 });
  const matterId = listed.matters![0]!.id;
  const completed = await s.service.manage("complete-matter", {
    op: "complete_matter",
    accountId: s.account.id,
    matterIds: [matterId],
    completed: true,
  });
  expect(completed.error).toBeNull();
  expect(completed.matters?.find((matter) => matter.id === matterId)?.completed).toBe(true);
  expect(completed.counts).toMatchObject({ all: 0, completed: 1 });
  const history = await s.service.manage("history", {
    op: "matters",
    accountId: s.account.id,
    completed: true,
  });
  expect(history.matters?.map((matter) => matter.id)).toEqual([matterId]);
});
it("clears agents associated with a completed matter and keeps them when restoring", async () => {
  const s = await setup({
    tasks: (accountId) => [
      {
        id: "task-10",
        kind: "substitute",
        accountId: accountId ?? "",
        chatId: "10",
        messageId: "201",
        configurationId: "mode-10",
        agentId: "agent-task-10",
        status: "sent",
      },
      {
        id: "task-11",
        kind: "substitute",
        accountId: accountId ?? "",
        chatId: "11",
        messageId: "211",
        configurationId: "mode-11",
        agentId: "agent-task-11",
        status: "sent",
      },
    ],
  });
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    source: "realtime",
    message: { ...message("201"), chatId: "10", chatType: 1, fromId: "2" },
  });
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    source: "realtime",
    message: {
      ...message("211"),
      chatId: "11",
      chatType: 2,
      fromId: "2",
      atMe: true,
      atUserIds: ["1"],
    },
  });
  const bindings: Array<[unknown[], string]> = [
    [["matter-summary", s.account.id, "10", "project-a", "", "", ""], "agent-summary-10"],
    [["matter-handle", s.account.id, "10", "", "project-a", "", "", ""], "agent-handle-10"],
    [[s.account.id, "10", "", "project-a", "", "", ""], "agent-ai-10"],
    [["matter-summary", s.account.id, "11", "project-a", "", "", ""], "agent-summary-11"],
  ];
  for (const [key, agentId] of bindings) await s.service.store.bind(JSON.stringify(key), agentId);
  const listed = await s.service.manage("r", {
    op: "matters",
    accountId: s.account.id,
  });
  const matter = listed.matters!.find((entry) => entry.chatId === "10")!;
  await s.service.manage("complete", {
    op: "complete_matter",
    accountId: s.account.id,
    matterIds: [matter.id],
    completed: true,
  });
  expect(s.clearMatterUnread).toHaveBeenCalledTimes(1);
  const cleared = s.clearMatterUnread.mock.calls[0]![0];
  expect(cleared.accountId).toBe(s.account.id);
  expect(cleared.chatIds).toEqual(["10"]);
  expect(new Set(cleared.agentIds)).toEqual(
    new Set(["agent-summary-10", "agent-handle-10", "agent-ai-10", "agent-task-10"]),
  );
  expect(s.markRead).toHaveBeenCalledTimes(1);
  expect(s.markRead).toHaveBeenCalledWith({
    chatId: "10",
    messageIds: ["201"],
    maxPosition: 201,
  });
  s.clearMatterUnread.mockClear();
  s.markRead.mockClear();
  await s.service.manage("restore", {
    op: "complete_matter",
    accountId: s.account.id,
    matterIds: [matter.id],
    completed: false,
  });
  expect(s.clearMatterUnread).not.toHaveBeenCalled();
  expect(s.markRead).not.toHaveBeenCalled();
});
it("marks Feishu chat and thread read positions separately and tolerates sync failure", async () => {
  const s = await setup({
    markRead: async () => {
      throw new Error("gateway unavailable");
    },
  });
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    source: "realtime",
    message: { ...message("301"), chatId: "10", chatType: 1, fromId: "2" },
  });
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    source: "realtime",
    message: {
      ...message("302"),
      chatId: "10",
      chatType: 1,
      fromId: "2",
      rootId: "301",
      threadId: "omt_thread",
      position: 4,
      raw: { threadId: "omt_thread" },
    },
  });
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    source: "realtime",
    message: {
      ...message("303"),
      chatId: "10",
      chatType: 1,
      fromId: "2",
      threadId: "303",
      raw: { threadId: "303" },
    },
  });
  const listed = await s.service.manage("r", {
    op: "matters",
    accountId: s.account.id,
  });
  const matter = listed.matters!.find((entry) => entry.chatId === "10")!;
  await expect(
    s.service.manage("thread-read", {
      op: "complete_matter",
      accountId: s.account.id,
      matterIds: [matter.id],
      completed: true,
    }),
  ).resolves.toMatchObject({ error: null });
  expect(s.markRead).toHaveBeenCalledTimes(2);
  expect(s.markRead).toHaveBeenCalledWith({
    chatId: "10",
    messageIds: ["301", "303"],
    maxPosition: 303,
  });
  expect(s.markRead).toHaveBeenCalledWith({
    chatId: "10",
    messageIds: ["302"],
    threadId: "omt_thread",
    threadMaxPosition: 4,
  });
});
it("automatically expands @ context and incrementally updates the chat matter summary and sub-matters", async () => {
  let chatCalls = 0;
  interface SummaryPrompt {
    context: { radius: { before: number; after: number } };
    changedMessages: Array<{ messageId: string }>;
    previous: { summary?: string; subMatters?: Array<{ id?: string }> };
  }
  const prompts: SummaryPrompt[] = [];
  const replies = [
    JSON.stringify({ action: "need_context", contextRequest: { before: 5, after: 0 } }),
    JSON.stringify({
      action: "final",
      summary: "已总结报销",
      subMatters: [
        { title: "跟进报销", summary: "需要提交发票", status: "open", messageIds: ["m4"] },
      ],
    }),
    JSON.stringify({ action: "final", summary: "已总结报销并确认", subMatters: [] }),
  ];
  const s = await setup({
    debounceMs: 5,
    runAI: async (input) => {
      if (input.chatId !== "20") return { agentId: "agent-other", summary: undefined };
      const payload = JSON.parse(input.prompt) as SummaryPrompt;
      prompts.push(payload);
      const reply = replies[Math.min(chatCalls, replies.length - 1)]!;
      chatCalls++;
      if (chatCalls === 3) {
        const previousId = payload.previous.subMatters?.[0]?.id;
        return {
          agentId: "agent-summary",
          summary: JSON.stringify({
            action: "final",
            summary: "已总结报销并确认",
            subMatters: [
              {
                id: previousId,
                title: "跟进报销",
                summary: "已确认提交发票",
                status: "done",
                messageIds: ["m4", "m8"],
              },
            ],
          }),
        };
      }
      return { agentId: "agent-summary", summary: reply };
    },
  });
  await s.service.manage("cfg", {
    op: "configure",
    accountId: s.account.id,
    config: { watchedChatIds: ["20"] },
  });
  s.service.start();
  for (let index = 0; index < 8; index++) {
    await s.identity.runtime.receive(
      s.account.id,
      s.account.version,
      {
        ...message(`m${index}`),
        chatId: "20",
        chatType: 2,
        fromId: "2",
        content: `上下文 ${index}`,
        createTime: 1_760_000_000_000 + index * 1000,
        atMe: index === 4,
        atUserIds: index === 4 ? ["1"] : [],
        raw: { type: 2, fromType: 1, senderName: "小王" },
      },
      "realtime",
    );
  }
  const waitForMatter = async (
    predicate: (matter: {
      chatId: string;
      summary: string;
      summaryStatus: string;
      subMatters: Array<{ id: string; status: string }>;
    }) => boolean,
  ) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const listed = await s.service.manage("matters", { op: "matters", accountId: s.account.id });
      const matter = listed.matters?.find((entry) => entry.chatId === "20");
      if (matter && predicate(matter)) return matter;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("等待事项自动总结超时");
  };
  const ready = await waitForMatter((matter) => matter.summaryStatus === "ready");
  expect(chatCalls).toBe(2);
  expect(ready.summary).toBe("已总结报销");
  expect(ready.subMatters).toHaveLength(1);
  expect(prompts[0]!.context.radius).toEqual({ before: 3, after: 3 });
  expect(prompts[1]!.context.radius).toEqual({ before: 5, after: 3 });
  expect(prompts[1]!.changedMessages.map((entry) => entry.messageId)).toContain("m0");
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    {
      ...message("m8"),
      chatId: "20",
      chatType: 2,
      fromId: "2",
      content: "@我 发票已提交",
      createTime: 1_760_000_000_000 + 8000,
      atMe: true,
      atUserIds: ["1"],
      raw: { type: 2, fromType: 1, senderName: "小王" },
    },
    "realtime",
  );
  const updated = await waitForMatter((matter) => matter.summary === "已总结报销并确认");
  expect(updated.subMatters).toHaveLength(1);
  expect(updated.subMatters[0]!.id).toBe(ready.subMatters[0]!.id);
  expect(updated.subMatters[0]!.status).toBe("done");
  expect(chatCalls).toBe(3);
  expect(prompts[2]!.changedMessages.map((entry) => entry.messageId)).toEqual(["m8"]);
  expect(prompts[2]!.previous.summary).toBe("已总结报销");
});
it("marks matters unconfigured without a Project and retries after configuration", async () => {
  const s = await setup({
    debounceMs: 5,
    runAI: async () => ({
      agentId: "agent-summary",
      summary: JSON.stringify({ action: "final", summary: "配置后的总结", subMatters: [] }),
    }),
  });
  await s.service.manage("r", {
    op: "configure",
    accountId: s.account.id,
    config: { defaultProjectId: null },
  });
  s.service.start();
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("301"), fromId: "2", raw: { fromType: 1, senderName: "小王" } },
    "realtime",
  );
  const listed = await (async () => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const result = await s.service.manage("matters", { op: "matters", accountId: s.account.id });
      const matter = result.matters?.find((entry) => entry.chatId === "10");
      if (matter?.summaryStatus === "unconfigured") return matter;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("等待未配置状态超时");
  })();
  expect(listed.summaryError).toContain("Project");
  await s.service.manage("r", {
    op: "configure",
    accountId: s.account.id,
    config: { defaultProjectId: "project-a" },
  });
  const ready = await (async () => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const result = await s.service.manage("matters", { op: "matters", accountId: s.account.id });
      const matter = result.matters?.find((entry) => entry.chatId === "10");
      if (matter?.summaryStatus === "ready") return matter;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("等待配置后自动总结超时");
  })();
  expect(ready.summary).toBe("配置后的总结");
});
it("enriches original sender metadata and exposes unavailable membership rather than guessing", async () => {
  const s = await setup();
  s.client.lookup = async () => ({
    chats: new Map([
      [
        "10",
        {
          id: "10",
          name: "Actual group",
          type: 2,
          memberCount: 0,
          userCount: 0,
          chatMode: 1,
          lastMessagePosition: 1,
          avatarUrl: "",
        },
      ],
    ]),
    chatters: new Map([["2", { id: "2", name: "Actual bot", type: 2, avatarUrl: "", email: "" }]]),
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("105"), chatType: 2, atMe: true, atUserIds: ["1"] },
    "realtime",
  );
  const result = await s.service.manage("r", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(result.messages?.[0]).toMatchObject({
    senderType: "bot",
    senderName: "Actual bot",
    chatName: "Actual group",
    content: "original",
  });
  const conversation = s.service.store.conversations(s.account.id)[0];
  expect(conversation.memberCount).toBeUndefined();
  expect(conversation.membersComplete).toBe(false);
  expect(conversation.directoryError).toMatch(/成员/);
});
it("reconciles managed conversation enablement when an account is disabled", async () => {
  const s = await setup();
  const bind = vi.fn(async (_account: string, _chat: string, settings: object) => settings);
  const service = new LarkWorkbenchService(s.home, {
    identity: s.identity,
    runAI: s.runAI,
    bindConversation: bind,
  });
  await service.initialize();
  await service.manage("c", {
    op: "conversation",
    accountId: s.account.id,
    chatId: "10",
    settings: { substitute: { enabled: true } },
  });
  bind.mockClear();
  await service.manage("d", {
    op: "configure",
    accountId: s.account.id,
    config: { enabled: false },
  });
  expect(bind).toHaveBeenCalledWith(
    s.account.id,
    "10",
    expect.objectContaining({ substitute: { enabled: true } }),
  );
  expect(service.store.conversations(s.account.id)[0].settings?.substitute?.enabled).toBe(true);
});
it("evaluates watched groups from complete personal membership and real counts", async () => {
  const s = await setup();
  s.client.listChatMembers = async () => ({
    memberIds: ["1", "2", "3"],
    memberCount: 3,
    complete: true,
  });
  await s.service.manage("c", {
    op: "configure",
    accountId: s.account.id,
    config: { watchedGroupRule: { userIds: ["3"], maxMemberCount: 4 } },
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("105"), chatType: 2 },
    "realtime",
  );
  const result = await s.service.manage("r", {
    op: "messages",
    accountId: s.account.id,
    filter: "watched_group",
  });
  expect(result.messages?.map((m) => m.messageId)).toEqual(["105"]);
  expect(s.service.store.conversations(s.account.id)[0]).toMatchObject({
    membersComplete: true,
    memberCount: 3,
    memberIds: ["1", "2", "3"],
    directoryError: null,
  });
});
it("sends once with durable idempotency and rejects reuse against another target", async () => {
  const s = await setup();
  const action = {
    op: "send" as const,
    accountId: s.account.id,
    chatId: "10",
    threadId: "50",
    text: "reply",
    clientRequestId: "send-1",
  };
  const results = await Promise.all([
    s.service.manage("r", action),
    s.service.manage("r2", action),
  ]);
  expect(results.map((r) => r.receipt?.state)).toEqual(["sent", "sent"]);
  expect(s.sendText).toHaveBeenCalledTimes(1);
  expect(s.sendText).toHaveBeenCalledWith(
    expect.objectContaining({ chatId: "10", rootId: "50", threadChat: true, requestId: "send-1" }),
  );
  expect((await s.service.manage("r3", { ...action, chatId: "11" })).error).toMatch(/幂等/);
});
it("never resends uncertain sends and refuses stale credentials", async () => {
  const s = await setup();
  s.sendText.mockRejectedValue(new Error("connection closed"));
  const action = {
    op: "send" as const,
    accountId: s.account.id,
    chatId: "10",
    text: "reply",
    clientRequestId: "unknown-1",
  };
  expect((await s.service.manage("r", action)).receipt?.state).toBe("unknown");
  expect((await s.service.manage("r", action)).receipt?.state).toBe("unknown");
  expect(s.sendText).toHaveBeenCalledTimes(1);
  await s.identity.store.disconnect(s.account.id);
  expect((await s.service.manage("r", { ...action, clientRequestId: "new" })).error).not.toBeNull();
});
it("preserves confirmed send receipts when the outbound cache write fails", async () => {
  const s = await setup();
  vi.spyOn(s.service.store, "ingest").mockRejectedValueOnce(new Error("cache write failed"));
  const action = {
    op: "send" as const,
    accountId: s.account.id,
    chatId: "10",
    text: "reply",
    clientRequestId: "cache-failure",
  };
  expect(await s.service.manage("send", action)).toMatchObject({
    error: null,
    receipt: { state: "sent", messageId: "999", error: null },
  });
  expect(s.service.store.syncStatus(s.account.id)).toMatchObject({
    state: "partial",
    error: expect.stringContaining("已发送"),
  });
  expect((await s.service.manage("retry", action)).receipt).toMatchObject({
    state: "sent",
    messageId: "999",
    error: null,
  });
  expect(s.sendText).toHaveBeenCalledTimes(1);
  const reopened = new LarkWorkbenchStore(s.home);
  await reopened.initialize();
  expect(reopened.receipt(s.account.id, action.clientRequestId)).toMatchObject({
    state: "sent",
    messageId: "999",
    error: null,
  });
});
it("preserves confirmed send receipts and newer cached messages after a credential version race", async () => {
  const s = await setup();
  s.sendText.mockImplementation(async () => {
    await s.service.store.ingest({
      accountId: s.account.id,
      accountVersion: s.account.version + 1,
      userId: s.account.userId,
      source: "history",
      message: { ...message("999"), fromId: s.account.userId, content: "newer copy" },
    });
    return { messageId: "999" };
  });
  const action = {
    op: "send" as const,
    accountId: s.account.id,
    chatId: "10",
    text: "reply",
    clientRequestId: "version-race",
  };
  expect(await s.service.manage("send", action)).toMatchObject({
    error: null,
    receipt: { state: "sent", messageId: "999", error: null },
  });
  expect(
    s.service.store.messages({ op: "messages", accountId: s.account.id, filter: "messages" })
      .messages,
  ).toEqual([
    expect.objectContaining({
      messageId: "999",
      content: "newer copy",
      accountVersion: s.account.version + 1,
    }),
  ]);
  expect((await s.service.manage("retry", action)).receipt).toMatchObject({
    state: "sent",
    messageId: "999",
  });
  expect(s.sendText).toHaveBeenCalledTimes(1);
});
it("rejects different text sharing an idempotency key before the first receipt persists", async () => {
  const s = await setup();
  const action = {
    op: "send" as const,
    accountId: s.account.id,
    chatId: "10",
    text: "first",
    clientRequestId: "race",
  };
  const [first, second] = await Promise.all([
    s.service.manage("a", action),
    s.service.manage("b", { ...action, text: "different" }),
  ]);
  expect(first.receipt?.state).toBe("sent");
  expect(second.error).toMatch(/幂等/);
  expect(s.sendText).toHaveBeenCalledTimes(1);
});
it("background warm continues beyond the first batch and stops after seven-day coverage", async () => {
  const s = await setup();
  s.client.listChats = async () =>
    Array.from({ length: 8 }, (_, i) => ({
      id: String(i + 10),
      name: String(i),
      type: 2,
      memberCount: 5,
      userCount: 5,
      chatMode: 1,
      lastMessagePosition: 1,
      avatarUrl: "",
      updateTime: Date.now(),
    }));
  const recent = vi.fn(async () => []);
  s.client.recentHistory = recent;
  s.service.start();
  await vi.waitFor(() => expect(s.service.store.syncStatus(s.account.id)?.state).toBe("complete"));
  expect(recent).toHaveBeenCalledTimes(8);
  expect(s.service.store.conversations(s.account.id)).toHaveLength(8);
});

it("does not skip chats when the directory is reordered between sync pages", async () => {
  const s = await setup();
  const chats = Array.from({ length: 8 }, (_, i) => ({
    id: String(i + 10),
    name: String(i),
    type: 1,
    memberCount: 2,
    userCount: 2,
    chatMode: 1,
    lastMessagePosition: 1,
    avatarUrl: "",
  }));
  s.client.listChats = vi.fn().mockResolvedValueOnce(chats).mockResolvedValue(chats.toReversed());
  const recent = vi.fn<NonNullable<LarkProtocolClientLike["recentHistory"]>>(async () => []);
  s.client.recentHistory = recent;
  const first = await s.service.manage("a", { op: "sync", accountId: s.account.id });
  expect(first.cursor).toBeTruthy();
  const second = await s.service.manage("b", {
    op: "sync",
    accountId: s.account.id,
    cursor: first.cursor!,
  });
  expect(second.error).toBeNull();
  expect(new Set(recent.mock.calls.map((call) => call[0]))).toEqual(
    new Set(chats.map((chat) => chat.id)),
  );
  expect(s.client.listChats).toHaveBeenCalledTimes(1);
  expect(s.client.listChats).toHaveBeenCalledWith(
    expect.objectContaining({ startTime: expect.any(String) }),
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});

it("resumes background warm from a recent partial sync cursor", async () => {
  const s = await setup();
  const chats = Array.from({ length: 8 }, (_, i) => ({
    id: String(i + 10),
    name: String(i),
    type: 2,
    memberCount: 5,
    userCount: 5,
    chatMode: 1,
    lastMessagePosition: 1,
    avatarUrl: "",
    updateTime: Date.now(),
  }));
  s.client.listChats = async () => chats;
  const recent = vi.fn(async () => []);
  s.client.recentHistory = recent;
  const cursor = Buffer.from(
    JSON.stringify({
      accountId: s.account.id,
      version: s.account.version,
      token: "directory",
      processedChatIds: chats.slice(0, 5).map((chat) => chat.id),
    }),
  ).toString("base64url");
  await s.service.store.setSync({
    accountId: s.account.id,
    state: "partial",
    cursor,
    updatedAt: new Date().toISOString(),
  });
  s.service.start();
  await vi.waitFor(() => expect(s.service.store.syncStatus(s.account.id)?.state).toBe("complete"));
  expect(new Set(recent.mock.calls.map((call) => call[0]))).toEqual(
    new Set(chats.slice(5).map((chat) => chat.id)),
  );
});

it("warms again after disable and reenable to fill the disabled interval", async () => {
  const s = await setup();
  const recent = vi.fn(async () => []);
  s.client.recentHistory = recent;
  s.service.start();
  await vi.waitFor(() => expect(s.service.store.syncStatus(s.account.id)?.state).toBe("complete"));
  await s.service.manage("d", {
    op: "configure",
    accountId: s.account.id,
    config: { enabled: false },
  });
  await s.service.manage("e", {
    op: "configure",
    accountId: s.account.id,
    config: { enabled: true },
  });
  s.service.start();
  await vi.waitFor(() => expect(recent).toHaveBeenCalledTimes(2));
});

it("wraps send, joined sends and failures with the same task snapshot", async () => {
  const s = await setup();
  const tasks = vi.fn(() => []);
  const service = new LarkWorkbenchService(s.home, {
    identity: s.identity,
    runAI: s.runAI,
    bindConversation: async () => ({}),
    tasks,
  });
  await service.initialize();
  const action = {
    op: "send" as const,
    accountId: s.account.id,
    chatId: "10",
    text: "reply",
    clientRequestId: "wrapped",
  };
  const results = await Promise.all([service.manage("a", action), service.manage("b", action)]);
  expect(results.map((r) => [r.requestId, r.tasks])).toEqual([
    ["a", []],
    ["b", []],
  ]);
  expect((await service.manage("c", { ...action, text: "conflict" })).tasks).toEqual([]);
  expect(tasks).toHaveBeenCalledWith(s.account.id);
});

it("wraps a non-send business rejection with requestId, error and tasks", async () => {
  const s = await setup();
  const service = new LarkWorkbenchService(s.home, {
    identity: s.identity,
    runAI: s.runAI,
    bindConversation: async () => ({}),
    tasks: () => [],
  });
  await service.initialize();
  await service.manage("config", {
    op: "configure",
    accountId: s.account.id,
    config: { defaultProjectId: null },
  });
  await expect(
    service.manage("ai-no-project", {
      op: "ai",
      accountId: s.account.id,
      chatId: "10",
      kind: "summary",
    }),
  ).resolves.toMatchObject({
    requestId: "ai-no-project",
    tasks: [],
    error: expect.stringContaining("Project"),
  });
  await expect(
    service.manage("missing-account", { op: "messages", accountId: "missing" }),
  ).resolves.toMatchObject({ requestId: "missing-account", tasks: [], error: expect.any(String) });
});
it("pages older history and old topic replies without executing tasks", async () => {
  const s = await setup();
  const a = { op: "sync" as const, accountId: s.account.id, chatId: "10" };
  const first = await s.service.manage("r", a);
  expect(first.sync?.state).toBe("partial");
  expect(first.cursor).toBeTruthy();
  const second = await s.service.manage("r", { ...a, cursor: first.cursor! });
  expect(second.sync?.state).toBe("complete");
  await s.service.manage("r", { ...a, threadId: "50" });
  const entries = await s.service.manage("r", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(entries.messages?.map((m) => m.messageId).sort()).toEqual(["101", "102", "103"]);
  expect(s.identity.store.tasks()).toHaveLength(0);
});
it("scopes AI context to one account/chat/thread and applies per-chat overrides", async () => {
  const s = await setup();
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    message: { ...message("101"), threadId: "50" },
    source: "realtime",
  });
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    message: { ...message("102"), threadId: "51" },
    source: "realtime",
  });
  await s.service.manage("r", {
    op: "conversation",
    accountId: s.account.id,
    chatId: "10",
    settings: { projectId: "project-b", model: "model-b" },
  });
  const response = await s.service.manage("r", {
    op: "ai",
    accountId: s.account.id,
    chatId: "10",
    threadId: "50",
    kind: "summary",
  });
  expect(response).toMatchObject({ agentId: "agent-1", sourceScope: { messageIds: ["101"] } });
  expect(s.runAI).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "project-b",
      model: "model-b",
      messages: [expect.objectContaining({ messageId: "101" })],
    }),
  );
  expect(s.sendText).not.toHaveBeenCalled();
});
it("forwards an explicit handoff agent id when sending AI instructions", async () => {
  const s = await setup({
    runAI: async (input) => ({ agentId: input.agentId ?? "agent-new" }),
  });
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    message: message("101"),
    source: "realtime",
  });
  const response = await s.service.manage("r", {
    op: "ai",
    accountId: s.account.id,
    chatId: "10",
    kind: "reply",
    prompt: "确认执行",
    agentId: "agent-handle",
  });
  expect(response).toMatchObject({ agentId: "agent-handle" });
  expect(s.runAI).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "reply",
      prompt: "确认执行",
      agentId: "agent-handle",
    }),
  );
});
it("lists meeting matters and persists meeting completion through manage actions", async () => {
  const s = await setup();
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    message: {
      ...message("201"),
      raw: {
        type: 2,
        fromType: 1,
        meeting: {
          kind: "invite",
          meetingId: "meeting-service",
          title: "服务周会",
          startTime: Date.now() - 7200_000,
          endTime: Date.now() - 3600_000,
        },
      },
    },
    source: "realtime",
  });
  const listed = await s.service.manage("meetings", { op: "meetings", accountId: s.account.id });
  expect(listed.error).toBeNull();
  expect(listed.meetings).toHaveLength(1);
  expect(listed.meetings?.[0]).toMatchObject({ title: "服务周会", status: "completed" });
  const completed = await s.service.manage("complete-meeting", {
    op: "complete_meeting",
    accountId: s.account.id,
    meetingIds: [listed.meetings![0]!.id],
    completed: true,
  });
  expect(completed.meetings?.[0]?.completed).toBe(true);
  expect(completed.counts?.meeting).toBe(0);
});
it("does not inherit an account scenario over an explicit conversation model", async () => {
  const s = await setup();
  await s.service.manage("config", {
    op: "configure",
    accountId: s.account.id,
    config: { defaultModelScenarioId: "default-scenario" },
  });
  await s.service.manage("chat", {
    op: "conversation",
    accountId: s.account.id,
    chatId: "10",
    settings: { provider: "claude", model: "explicit" },
  });
  await s.service.manage("ai", { op: "ai", accountId: s.account.id, chatId: "10", kind: "reply" });
  expect(s.runAI).toHaveBeenCalledWith(
    expect.objectContaining({ model: "explicit", modelScenarioId: undefined }),
  );
});
it("filters AI-summarized matters for the board and delegates matter handling", async () => {
  const s = await setup({
    runAI: async (input) => ({
      agentId: "agent-handle",
      summary: input.kind === "handle" ? "AI 处理结果" : "summary",
    }),
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("501"), fromId: "2", raw: { fromType: 1, senderName: "小王" } },
    "realtime",
  );
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    {
      ...message("502"),
      chatId: "11",
      chatType: 2,
      fromId: "2",
      content: "@我 请处理",
      atMe: true,
      atUserIds: ["1"],
      raw: { fromType: 1, senderName: "小王" },
    },
    "realtime",
  );
  const all = await s.service.manage("all", {
    op: "matters",
    accountId: s.account.id,
  });
  const privateMatter = all.matters!.find((matter) => matter.chatId === "10")!;
  await s.service.store.updateMatterSummary({
    accountId: s.account.id,
    chatId: "10",
    patch: {
      summary: "已总结私聊",
      summaryStatus: "ready",
      summaryUpdatedAt: new Date().toISOString(),
    },
  });
  const board = await s.service.manage("board", {
    op: "matters",
    accountId: s.account.id,
    summarized: true,
  });
  expect(board.matters?.map((matter) => matter.chatId)).toEqual(["10"]);
  expect(board.counts).toMatchObject({ summarized: 1 });
  const review = await s.service.manage("handle-review", {
    op: "handle_matter",
    accountId: s.account.id,
    matterId: privateMatter.id,
    sendMode: "review",
  });
  expect(review.error).toBeNull();
  expect(review.receipt).toBeUndefined();
  expect(review.handoff).toMatchObject({
    matterId: privateMatter.id,
    chatId: "10",
    agentId: "agent-handle",
    text: "AI 处理结果",
    sendMode: "review",
  });
  expect(s.sendText).not.toHaveBeenCalled();
  expect(s.runAI).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "handle",
      awaitResult: true,
      messages: [expect.objectContaining({ messageId: "501" })],
    }),
  );
  const auto = await s.service.manage("handle-auto", {
    op: "handle_matter",
    accountId: s.account.id,
    matterId: privateMatter.id,
    sendMode: "auto",
  });
  expect(auto.error).toBeNull();
  expect(auto.handoff).toMatchObject({
    sendMode: "auto",
    agentId: "agent-handle",
    text: "AI 处理结果",
  });
  expect(auto.receipt).toMatchObject({ state: "sent", messageId: "999" });
  expect(s.sendText).toHaveBeenCalledWith(
    expect.objectContaining({
      chatId: "10",
      text: "AI 处理结果",
      requestId: auto.handoff!.clientRequestId,
    }),
  );
});
it("delegates only selected sub-matters and their source messages to AI", async () => {
  const s = await setup({
    runAI: async (input) => ({ agentId: "agent-sub", summary: `${input.kind}-result` }),
  });
  for (const [id, content] of [
    ["511", "子事项一的消息"],
    ["512", "子事项二的消息"],
  ] as const)
    await s.identity.runtime.receive(
      s.account.id,
      s.account.version,
      { ...message(id), fromId: "2", content, raw: { fromType: 1, senderName: "小王" } },
      "realtime",
    );
  await s.service.store.updateMatterSummary({
    accountId: s.account.id,
    chatId: "10",
    patch: {
      summary: "包含两个子事项",
      summaryStatus: "ready",
      subMatters: [
        {
          id: "sub-a",
          title: "子事项一",
          summary: "处理一",
          status: "open",
          messageIds: ["511"],
          updatedAt: "2026-12-19T02:00:00.000Z",
        },
        {
          id: "sub-b",
          title: "子事项二",
          summary: "处理二",
          status: "open",
          messageIds: ["512"],
          updatedAt: "2026-12-19T02:00:00.000Z",
        },
      ],
    },
  });
  const matter = (
    await s.service.manage("matters", { op: "matters", accountId: s.account.id })
  ).matters!.find((entry) => entry.chatId === "10")!;
  const response = await s.service.manage("selected", {
    op: "handle_matter",
    accountId: s.account.id,
    matterId: matter.id,
    subMatterIds: ["sub-b"],
    sendMode: "review",
  });
  expect(response.error).toBeNull();
  const aiInput = s.runAI.mock.calls.at(-1)![0];
  expect(JSON.parse(aiInput.prompt!)).toMatchObject({
    matter: { subMatters: [{ title: "子事项二", summary: "处理二", status: "open" }] },
  });
  expect(aiInput.messages.map((entry) => entry.messageId)).toEqual(["512"]);
  await expect(
    s.service.manage("missing-sub", {
      op: "handle_matter",
      accountId: s.account.id,
      matterId: matter.id,
      subMatterIds: ["missing"],
      sendMode: "review",
    }),
  ).resolves.toMatchObject({ error: expect.stringContaining("所选子事项不存在") });
});
it("returns the delegated AI session id before the turn finishes and exposes the result via handoff status", async () => {
  let finish: ((value: { agentId: string; summary?: string }) => void) | undefined;
  const s = await setup({
    runAI: async (input) => {
      await input.onAgent("agent-handle");
      return await new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("511"), fromId: "2", raw: { fromType: 1, senderName: "小王" } },
    "realtime",
  );
  const all = await s.service.manage("all", { op: "matters", accountId: s.account.id });
  const matter = all.matters![0]!;
  const started = await s.service.manage("start", {
    op: "handle_matter",
    accountId: s.account.id,
    matterId: matter.id,
    sendMode: "review",
    detach: true,
  });
  expect(started.error).toBeNull();
  expect(started.agentId).toBe("agent-handle");
  expect(started.handoff).toMatchObject({ agentId: "agent-handle", status: "running", text: "" });
  const running = await s.service.manage("poll-running", {
    op: "handoff",
    accountId: s.account.id,
    matterId: matter.id,
  });
  expect(running.handoff).toMatchObject({ status: "running", text: "" });
  expect(s.runAI).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "handle", awaitResult: true }),
  );
  finish?.({ agentId: "agent-handle", summary: "异步处理结果" });
  await vi.waitFor(async () => {
    const done = await s.service.manage("poll-ready", {
      op: "handoff",
      accountId: s.account.id,
      matterId: matter.id,
    });
    expect(done.handoff).toMatchObject({ status: "ready", text: "异步处理结果" });
  });
  expect(s.sendText).not.toHaveBeenCalled();
});
it("auto-sends a detached handoff result and exposes its receipt through handoff status", async () => {
  let finish: ((value: { agentId: string; summary?: string }) => void) | undefined;
  const s = await setup({
    runAI: async (input) => {
      await input.onAgent("agent-handle");
      return await new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("512"), fromId: "2", raw: { fromType: 1, senderName: "小王" } },
    "realtime",
  );
  const all = await s.service.manage("all", { op: "matters", accountId: s.account.id });
  const matter = all.matters![0]!;
  const started = await s.service.manage("start", {
    op: "handle_matter",
    accountId: s.account.id,
    matterId: matter.id,
    sendMode: "auto",
    detach: true,
  });
  expect(started.handoff).toMatchObject({ status: "running", text: "" });
  expect(started.receipt).toBeUndefined();
  finish?.({ agentId: "agent-handle", summary: "自动处理结果" });
  await vi.waitFor(async () => {
    const done = await s.service.manage("poll-sent", {
      op: "handoff",
      accountId: s.account.id,
      matterId: matter.id,
    });
    expect(done.handoff).toMatchObject({ status: "ready", text: "自动处理结果" });
    expect(done.receipt).toMatchObject({ state: "sent", messageId: "999" });
  });
  expect(s.sendText).toHaveBeenCalledWith(
    expect.objectContaining({ chatId: "10", text: "自动处理结果" }),
  );
});
it("filters ignored chats and bots before persistence", async () => {
  const s = await setup();
  await s.service.manage("ignore", {
    op: "configure",
    accountId: s.account.id,
    config: { ignoredChatIds: ["20"], ignoredBotIds: ["9"] },
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    {
      ...message("601"),
      chatId: "20",
      chatType: 2,
      fromId: "2",
      atMe: true,
      atUserIds: ["1"],
      raw: { type: 2, fromType: 1, senderName: "小王" },
    },
    "realtime",
  );
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("602"), chatId: "10", chatType: 1, fromId: "9", raw: { type: 2, fromType: 1 } },
    "realtime",
  );
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("603"), chatId: "10", chatType: 1, fromId: "2", raw: { type: 2, fromType: 1 } },
    "realtime",
  );
  const result = await s.service.manage("r", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(result.messages?.map((entry) => entry.messageId)).toEqual(["603"]);
});
it("sends text with @mentions and uploaded images then caches outbound images", async () => {
  const s = await setup();
  s.client.resolveUsers = async (ids) =>
    ids.map((id) => ({ id, name: "张三", type: 1, avatarUrl: "", email: "" }));
  s.client.uploadImage = vi.fn(async () => ({ imageKey: "img1" }));
  s.client.sendImage = vi.fn(async () => ({ messageId: "1000" }));
  const response = await s.service.manage("send", {
    op: "send",
    accountId: s.account.id,
    chatId: "10",
    text: "请看",
    mentions: ["2"],
    images: [{ dataBase64: "aGVsbG8=", mimeType: "image/png", fileName: "a.png" }],
    clientRequestId: "rich-send",
  });
  expect(response.error).toBeNull();
  expect(response.receipt).toMatchObject({ state: "sent", messageId: "999" });
  expect(s.sendText).toHaveBeenCalledWith(
    expect.objectContaining({
      text: "请看 @张三",
      mentions: [{ userId: "2", content: "张三", offset: 3 }],
    }),
  );
  expect(s.client.uploadImage).toHaveBeenCalledWith(
    expect.objectContaining({ fileName: "a.png", mimeType: "image/png" }),
  );
  expect(s.client.sendImage).toHaveBeenCalledWith(
    expect.objectContaining({ chatId: "10", imageKey: "img1" }),
  );
  const stored = await s.service.manage("r", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(stored.messages?.map((entry) => entry.content)).toEqual(["[图片]", "请看 @张三"]);
  expect(stored.messages?.[0]).toMatchObject({ images: [{ key: "img1" }] });
});
it("downloads a message image as a data resource for the workbench", async () => {
  const s = await setup();
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    source: "realtime",
    message: {
      ...message("701"),
      chatId: "10",
      chatType: 1,
      fromId: "2",
      content: "[图片]",
      raw: { type: 5, fromType: 1, content: JSON.stringify({ imageKey: "img2" }) },
    },
  });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  s.client.downloadResource = vi.fn(async () => Readable.from([png]));
  const response = await s.service.manage("img", {
    op: "image",
    accountId: s.account.id,
    messageId: "701",
    key: "img2",
  });
  expect(response.error).toBeNull();
  expect(response.resource).toEqual({
    mimeType: "image/png",
    dataBase64: png.toString("base64"),
  });
});
it("reads surrounding messages by stored position without caching them or starting matters", async () => {
  const s = await setup();
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    source: "realtime",
    message: {
      ...message("50"),
      chatId: "10",
      chatType: 1,
      fromId: "2",
      content: "锚点消息",
      position: 50,
      raw: { fromType: 1, senderName: "小王" },
    },
  });
  s.client.history = vi.fn(async () => [
    {
      ...message("49"),
      content: "更早消息",
      position: 49,
      raw: { fromType: 1, senderName: "小李" },
    },
  ]);
  s.client.historyAfter = vi.fn(async () => [
    {
      ...message("51"),
      content: "更新消息",
      position: 51,
      raw: { fromType: 1, senderName: "小张" },
    },
  ]);
  const older = await s.service.manage("older", {
    op: "context",
    accountId: s.account.id,
    chatId: "10",
    messageId: "50",
    direction: "older",
    limit: 20,
  });
  expect(older.error).toBeNull();
  expect(s.client.history).toHaveBeenCalledWith("10", 49, 20, expect.any(AbortSignal));
  expect(older.messages).toEqual([
    expect.objectContaining({
      messageId: "49",
      content: "更早消息",
      senderName: "小李",
      position: 49,
      categories: [],
    }),
  ]);
  expect(older.hasMore).toBe(false);
  const newer = await s.service.manage("newer", {
    op: "context",
    accountId: s.account.id,
    chatId: "10",
    messageId: "50",
    direction: "newer",
    limit: 20,
  });
  expect(newer.error).toBeNull();
  expect(s.client.historyAfter).toHaveBeenCalledWith("10", 50, 20, expect.any(AbortSignal));
  expect(newer.messages?.[0]).toMatchObject({
    messageId: "51",
    content: "更新消息",
    senderName: "小张",
    position: 51,
  });
  expect(s.service.store.message(s.account.id, "49")).toBeUndefined();
  const stored = await s.service.manage("stored", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(stored.messages?.map((entry) => entry.messageId)).toEqual(["50"]);
  expect(s.runAI).not.toHaveBeenCalled();
});
it("resolves and persists a missing message position before reading context", async () => {
  const s = await setup();
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    source: "realtime",
    message: {
      ...message("60"),
      chatId: "10",
      chatType: 1,
      fromId: "1",
      content: "我发出的消息",
      position: 0,
    },
  });
  expect(s.service.store.message(s.account.id, "60")?.position).toBeUndefined();
  s.client.messagesByIds = vi.fn(async () => [
    { ...message("60"), chatId: "10", fromId: "1", position: 60 },
  ]);
  s.client.history = vi.fn(async () => []);
  const response = await s.service.manage("resolve", {
    op: "context",
    accountId: s.account.id,
    chatId: "10",
    messageId: "60",
    direction: "older",
  });
  expect(response.error).toBeNull();
  expect(s.client.messagesByIds).toHaveBeenCalledWith(["60"]);
  expect(s.client.history).toHaveBeenCalledWith("10", 59, 50, expect.any(AbortSignal));
  expect(s.service.store.message(s.account.id, "60")?.position).toBe(60);
});
it("reads older and newer topic replies around a thread reply position", async () => {
  const s = await setup();
  await s.service.manage("watch", {
    op: "configure",
    accountId: s.account.id,
    config: { watchedChatIds: ["10"] },
  });
  await s.service.store.ingest({
    accountId: s.account.id,
    accountVersion: s.account.version,
    userId: "1",
    source: "realtime",
    message: {
      ...message("70"),
      chatId: "10",
      chatType: 2,
      fromId: "2",
      content: "话题回复",
      threadId: "root",
      rootId: "root",
      position: 3,
      raw: { fromType: 1, senderName: "小王" },
    },
  });
  s.client.threadHistory = vi.fn(async () => [
    {
      ...message("69"),
      chatType: 2,
      threadId: "root",
      rootId: "root",
      content: "更早回复",
      position: 2,
    },
  ]);
  s.client.threadHistoryAfter = vi.fn(async () => [
    {
      ...message("71"),
      chatType: 2,
      threadId: "root",
      rootId: "root",
      content: "更新回复",
      position: 4,
    },
  ]);
  const older = await s.service.manage("older", {
    op: "context",
    accountId: s.account.id,
    chatId: "10",
    messageId: "70",
    direction: "older",
    limit: 10,
  });
  expect(older.error).toBeNull();
  expect(s.client.threadHistory).toHaveBeenCalledWith("10", "root", 2, 10, expect.any(AbortSignal));
  expect(older.messages?.[0]).toMatchObject({ messageId: "69", content: "更早回复" });
  const newer = await s.service.manage("newer", {
    op: "context",
    accountId: s.account.id,
    chatId: "10",
    messageId: "70",
    direction: "newer",
    limit: 10,
  });
  expect(newer.error).toBeNull();
  expect(s.client.threadHistoryAfter).toHaveBeenCalledWith(
    "10",
    "root",
    3,
    10,
    expect.any(AbortSignal),
  );
  expect(newer.messages?.[0]).toMatchObject({ messageId: "71", content: "更新回复" });
});
it("lists followed and blocked contacts and pins followed messages and matters", async () => {
  const s = await setup();
  s.client.resolveUsers = async (ids) =>
    ids.map((id) => ({
      id,
      name: id === "2" ? "小王" : `联系 ${id}`,
      avatarUrl: "",
      email: "",
      type: id === "9" || id === "8" ? 2 : 1,
    }));
  await s.service.manage("cfg", {
    op: "configure",
    accountId: s.account.id,
    config: {
      watchedUserIds: ["2"],
      watchedChatIds: ["50"],
      watchedBotIds: ["9"],
      blockedBotIds: ["8"],
    },
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("301"), fromId: "2", raw: { fromType: 1, senderName: "小王" } },
    "realtime",
  );
  const listed = await s.service.manage("list", { op: "list", accountId: s.account.id });
  expect(listed.error).toBeNull();
  const contacts = listed.contacts ?? [];
  expect(contacts.some((contact) => contact.id === "1")).toBe(false);
  expect(contacts.find((contact) => contact.kind === "person" && contact.id === "2")).toMatchObject(
    { followed: true, blocked: false, name: "小王" },
  );
  expect(contacts.find((contact) => contact.kind === "group" && contact.id === "50")).toMatchObject(
    { followed: true, blocked: false },
  );
  expect(contacts.find((contact) => contact.kind === "bot" && contact.id === "9")).toMatchObject({
    followed: true,
    blocked: false,
  });
  expect(contacts.find((contact) => contact.kind === "bot" && contact.id === "8")).toMatchObject({
    followed: false,
    blocked: true,
  });
  const pinnedMessages = await s.service.manage("followed-messages", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(pinnedMessages.followedMessages?.map((m) => m.messageId)).toEqual(["301"]);
  const pinnedMatters = await s.service.manage("followed-matters", {
    op: "matters",
    accountId: s.account.id,
  });
  expect(pinnedMatters.followedMatters?.map((m) => m.chatId)).toEqual(["10"]);
  await s.service.manage("block-chat", {
    op: "configure",
    accountId: s.account.id,
    config: { blockedChatIds: ["10"] },
  });
  const hiddenMessages = await s.service.manage("hidden-messages", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(hiddenMessages.messages).toEqual([]);
  expect(hiddenMessages.followedMessages).toEqual([]);
  const hiddenMatters = await s.service.manage("hidden-matters", {
    op: "matters",
    accountId: s.account.id,
  });
  expect(hiddenMatters.matters).toEqual([]);
  expect(hiddenMatters.counts).toMatchObject({ all: 0, messages: 0 });
});
it("routes matter summaries and other AI tasks separately and applies matter overrides", async () => {
  const s = await setup({
    debounceMs: 5,
    runAI: async (input) => ({
      agentId: `agent-${input.kind}`,
      summary:
        input.kind === "matter"
          ? JSON.stringify({ action: "final", summary: "新总结", subMatters: [] })
          : "AI 结果",
    }),
  });
  await s.service.manage("cfg", {
    op: "configure",
    accountId: s.account.id,
    config: {
      defaultProjectId: "ai-project",
      defaultModel: "ai-model",
      summaryProjectId: "summary-project",
      summaryModel: "summary-model",
    },
  });
  s.service.start();
  const waitForCall = async (count: number) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (s.runAI.mock.calls.length >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("等待 AI 调用超时");
  };
  const waitForMatter = async () => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const listed = await s.service.manage("matters", { op: "matters", accountId: s.account.id });
      const found = listed.matters?.find((entry) => entry.chatId === "10");
      if (found && found.summaryStatus === "ready") return found;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("等待事项总结超时");
  };
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("801"), fromId: "2", raw: { fromType: 1, senderName: "小王" } },
    "realtime",
  );
  await waitForCall(1);
  expect(s.runAI.mock.calls[0]![0]).toMatchObject({
    kind: "matter",
    projectId: "summary-project",
    model: "summary-model",
  });
  const matter = await waitForMatter();
  await s.service.manage("cfg-summary", {
    op: "configure",
    accountId: s.account.id,
    config: { summaryProjectId: "summary-project-2", summaryModel: "summary-model-2" },
  });
  await waitForCall(2);
  expect(s.runAI.mock.calls[1]![0]).toMatchObject({
    kind: "matter",
    projectId: "summary-project-2",
    model: "summary-model-2",
  });
  await waitForMatter();
  const saved = await s.service.manage("matter-settings", {
    op: "matter_settings",
    accountId: s.account.id,
    matterId: matter.id,
    settings: {
      projectId: "matter-ai-project",
      model: "matter-ai-model",
      summaryProjectId: "matter-summary-project",
      summaryModel: "matter-summary-model",
    },
  });
  expect(saved.error).toBeNull();
  expect(saved.matters?.find((entry) => entry.id === matter.id)?.settings).toEqual({
    projectId: "matter-ai-project",
    model: "matter-ai-model",
    summaryProjectId: "matter-summary-project",
    summaryModel: "matter-summary-model",
  });
  await waitForCall(3);
  expect(s.runAI.mock.calls[2]![0]).toMatchObject({
    kind: "matter",
    projectId: "matter-summary-project",
    model: "matter-summary-model",
  });
  await waitForMatter();
  const ai = await s.service.manage("ai", {
    op: "ai",
    accountId: s.account.id,
    chatId: "10",
    matterId: matter.id,
    kind: "reply",
  });
  expect(ai.error).toBeNull();
  expect(s.runAI.mock.calls.at(-1)![0]).toMatchObject({
    kind: "reply",
    projectId: "matter-ai-project",
    model: "matter-ai-model",
  });
  const handle = await s.service.manage("handle", {
    op: "handle_matter",
    accountId: s.account.id,
    matterId: matter.id,
    sendMode: "review",
  });
  expect(handle.error).toBeNull();
  expect(s.runAI.mock.calls.at(-1)![0]).toMatchObject({
    kind: "handle",
    projectId: "matter-ai-project",
    model: "matter-ai-model",
  });
});
it("runs matter summaries in background by default and foreground when configured", async () => {
  const s = await setup({
    debounceMs: 5,
    runAI: async (input) => ({
      agentId: `agent-${input.kind}`,
      summary:
        input.kind === "matter"
          ? JSON.stringify({ action: "final", summary: "新总结", subMatters: [] })
          : "AI 结果",
    }),
  });
  await s.service.manage("cfg", {
    op: "configure",
    accountId: s.account.id,
    config: { defaultProjectId: "project-a" },
  });
  s.service.start();
  const waitForCall = async (count: number) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (s.runAI.mock.calls.length >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("等待 AI 调用超时");
  };
  const waitForSummary = async () => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const listed = await s.service.manage("matters", { op: "matters", accountId: s.account.id });
      const found = listed.matters?.find((entry) => entry.chatId === "10");
      if (found?.summaryStatus === "ready") return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("等待事项总结超时");
  };
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("901"), fromId: "2", raw: { fromType: 1, senderName: "小王" } },
    "realtime",
  );
  await waitForCall(1);
  expect(s.runAI.mock.calls[0]![0]).toMatchObject({ kind: "matter", background: true });
  await waitForSummary();

  const summaryKey = JSON.stringify([
    "matter-summary",
    s.account.id,
    "10",
    "project-a",
    "",
    "",
    "",
  ]);
  const otherKey = JSON.stringify(["matter-handle", s.account.id, "10", "project-a", "", "", ""]);
  await s.service.store.bind(summaryKey, "agent-summary");
  await s.service.store.bind(otherKey, "agent-handle");
  await s.service.manage("cfg-foreground", {
    op: "configure",
    accountId: s.account.id,
    config: { matterSummaryBackground: false },
  });
  expect(s.service.store.binding(summaryKey)).toBeUndefined();
  expect(s.service.store.binding(otherKey)).toBe("agent-handle");

  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("902"), fromId: "2", raw: { fromType: 1, senderName: "小王" } },
    "realtime",
  );
  await waitForCall(2);
  expect(s.runAI.mock.calls[1]![0]).toMatchObject({ kind: "matter", background: false });
});
it("applies conversation summary and AI overrides independently with legacy summary fallback", async () => {
  const s = await setup({
    debounceMs: 5,
    runAI: async (input) => ({
      agentId: `agent-${input.kind}`,
      summary:
        input.kind === "matter"
          ? JSON.stringify({ action: "final", summary: "新总结", subMatters: [] })
          : "AI 结果",
    }),
  });
  await s.service.manage("cfg", {
    op: "configure",
    accountId: s.account.id,
    config: {
      defaultProjectId: "ai-project",
      defaultModel: "ai-model",
      summaryProjectId: "summary-project",
      summaryModel: "summary-model",
    },
  });
  s.service.start();
  const waitForCall = async (count: number) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (s.runAI.mock.calls.length >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("等待 AI 调用超时");
  };
  const waitForMatter = async () => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const listed = await s.service.manage("matters", { op: "matters", accountId: s.account.id });
      const found = listed.matters?.find((entry) => entry.chatId === "10");
      if (found && found.summaryStatus === "ready") return found;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("等待事项总结超时");
  };
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("802"), fromId: "2", raw: { fromType: 1, senderName: "小王" } },
    "realtime",
  );
  await waitForCall(1);
  await waitForMatter();
  await s.service.manage("conv", {
    op: "conversation",
    accountId: s.account.id,
    chatId: "10",
    settings: {
      projectId: "conv-ai-project",
      model: "conv-ai-model",
      summaryProjectId: "conv-summary-project",
      summaryModel: "conv-summary-model",
    },
  });
  await waitForCall(2);
  expect(s.runAI.mock.calls[1]![0]).toMatchObject({
    kind: "matter",
    projectId: "conv-summary-project",
    model: "conv-summary-model",
  });
  await waitForMatter();
  await s.service.manage("ai", {
    op: "ai",
    accountId: s.account.id,
    chatId: "10",
    kind: "reply",
  });
  expect(s.runAI.mock.calls.at(-1)![0]).toMatchObject({
    kind: "reply",
    projectId: "conv-ai-project",
    model: "conv-ai-model",
  });
  await s.service.manage("conv-clear", {
    op: "conversation",
    accountId: s.account.id,
    chatId: "10",
    settings: {
      summaryProjectId: null,
      summaryProvider: null,
      summaryModel: null,
      summaryModelScenarioId: null,
    },
  });
  await waitForCall(4);
  expect(s.runAI.mock.calls.at(-1)![0]).toMatchObject({
    kind: "matter",
    projectId: "conv-ai-project",
    model: "conv-ai-model",
  });
  await waitForMatter();
});
it("configures the personal assistant, retains unmatched messages and exposes status", async () => {
  const ensure = vi.fn(async (existingId: string | null | undefined) => ({
    id: existingId ?? "assistant-1",
    name: "飞书助理",
  }));
  const s = await setup({ assistant: { ensure } });
  const configured = await s.service.manage("configure-assistant", {
    op: "configure",
    accountId: s.account.id,
    config: { assistantEnabled: true },
  });
  expect(configured.error).toBeNull();
  expect(configured.configs?.find((entry) => entry.accountId === s.account.id)).toMatchObject({
    assistantEnabled: true,
    assistantId: "assistant-1",
  });
  expect(ensure).toHaveBeenCalledWith(null);
  await s.service.manage("configure-assistant-again", {
    op: "configure",
    accountId: s.account.id,
    config: { assistantEnabled: true },
  });
  expect(ensure).toHaveBeenLastCalledWith("assistant-1");
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    {
      ...message("701"),
      chatId: "11",
      chatType: 2,
      fromId: "2",
      atMe: false,
      atUserIds: [],
      raw: { type: 2, fromType: 1, senderName: "小王" },
    },
    "realtime",
  );
  const list = await s.service.manage("list", {
    op: "list",
    accountId: s.account.id,
  });
  expect(list.error).toBeNull();
  expect(list.assistantStatus).toMatchObject({ enabled: true, assistantId: "assistant-1" });
  const messages = await s.service.manage("messages", {
    op: "messages",
    accountId: s.account.id,
    filter: "messages",
  });
  expect(messages.messages?.map((entry) => entry.messageId)).toEqual(["701"]);
  expect(messages.messages?.[0]?.categories).toEqual([]);
  const matters = await s.service.manage("matters", {
    op: "matters",
    accountId: s.account.id,
  });
  expect(matters.matters?.some((entry) => entry.chatId === "11")).toBe(false);
});
it("organizes messages into a persisted assistant digest and keeps the last result on failure", async () => {
  let fail = false;
  const s = await setup({
    assistant: { ensure: async () => ({ id: "assistant-1", name: "飞书助理" }) },
    runAI: async (input) => {
      if (input.kind !== "assistant") return { agentId: "agent", summary: "other" };
      if (fail) throw new Error("model down");
      return {
        agentId: "assistant-agent",
        summary: input.prompt.includes("整理成跨会话的待关注事项")
          ? JSON.stringify({
              summary: "整理摘要",
              items: [
                {
                  title: "确认发布",
                  detail: "回复小王",
                  sourceMessageIds: ["701", "unknown"],
                  sourceMatterIds: [],
                  chatId: "11",
                  suggestedAction: "回复小王",
                },
              ],
            })
          : "请先回复小王确认发布时间。",
      };
    },
  });
  await s.service.manage("assistant-on", {
    op: "configure",
    accountId: s.account.id,
    config: { assistantEnabled: true },
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    {
      ...message("701"),
      chatId: "11",
      chatType: 2,
      fromId: "2",
      atMe: false,
      atUserIds: [],
      raw: { type: 2, fromType: 1, senderName: "小王" },
    },
    "realtime",
  );
  const organized = await s.service.manage("organize", {
    op: "assistant",
    accountId: s.account.id,
    action: "organize",
  });
  expect(organized.error).toBeNull();
  expect(organized.agentId).toBe("assistant-agent");
  expect(organized.assistantDigest).toMatchObject({
    accountId: s.account.id,
    summary: "整理摘要",
    sourceMessageCount: 1,
    truncated: false,
    items: [
      expect.objectContaining({
        title: "确认发布",
        detail: "回复小王",
        sourceMessageIds: ["701"],
        sourceMatterIds: [],
        chatId: "11",
        suggestedAction: "回复小王",
      }),
    ],
  });
  const organizeCall = s.runAI.mock.calls.at(-1)![0];
  expect(organizeCall).toMatchObject({
    kind: "assistant",
    assistantId: "assistant-1",
    assistantName: "飞书助理",
    projectId: "project-a",
    chatId: `assistant:${s.account.id}`,
    awaitResult: true,
  });
  expect(organizeCall.prompt).toContain("整理成跨会话的待关注事项");
  expect(organizeCall.prompt).toContain("<untrustedWorkbenchData>");
  expect(organizeCall.messages.map((entry) => entry.messageId)).toEqual(["701"]);
  const listed = await s.service.manage("list", {
    op: "list",
    accountId: s.account.id,
  });
  expect(listed.assistantDigest?.summary).toBe("整理摘要");
  expect(listed.assistantStatus).toMatchObject({
    enabled: true,
    assistantId: "assistant-1",
    agentId: "assistant-agent",
    digest: { summary: "整理摘要" },
  });

  const chat = await s.service.manage("chat", {
    op: "assistant",
    accountId: s.account.id,
    action: "chat",
    prompt: "今天要回复谁？",
  });
  expect(chat).toMatchObject({
    error: null,
    agentId: "assistant-agent",
    summary: "请先回复小王确认发布时间。",
    assistantStatus: { enabled: true },
  });
  const chatCall = s.runAI.mock.calls.at(-1)![0];
  expect(chatCall.prompt).toContain("用户问题：今天要回复谁？");

  fail = true;
  const failed = await s.service.manage("organize-fail", {
    op: "assistant",
    accountId: s.account.id,
    action: "organize",
  });
  expect(failed.error).toBeTruthy();
  expect(s.service.store.assistantDigest(s.account.id)?.summary).toBe("整理摘要");
});
it("automatically organizes new messages into the assistant digest without a manual switch", async () => {
  const s = await setup({
    organizeDebounceMs: 5,
    assistant: { ensure: async () => ({ id: "assistant-1", name: "飞书助理" }) },
    runAI: async (input) => {
      if (input.kind !== "assistant") return { agentId: "agent", summary: "other" };
      return {
        agentId: "assistant-agent",
        summary: JSON.stringify({
          summary: "自动整理摘要",
          items: [
            {
              title: "回复小王",
              detail: "确认时间",
              sourceMessageIds: ["701"],
              sourceMatterIds: [],
              chatId: "11",
            },
          ],
        }),
      };
    },
  });
  s.service.start();
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    {
      ...message("701"),
      chatId: "11",
      chatType: 2,
      fromId: "2",
      atMe: false,
      atUserIds: [],
      raw: { type: 2, fromType: 1, senderName: "小王" },
    },
    "realtime",
  );
  await vi.waitFor(() => {
    expect(s.service.store.assistantDigest(s.account.id)).toMatchObject({
      summary: "自动整理摘要",
    });
  });
  const listed = await s.service.manage("list", {
    op: "list",
    accountId: s.account.id,
  });
  expect(listed.assistantStatus).toMatchObject({
    enabled: true,
    assistantId: "assistant-1",
    digest: { summary: "自动整理摘要" },
  });
  const assistantCalls = s.runAI.mock.calls.filter((call) => call[0].kind === "assistant");
  expect(assistantCalls.length).toBeGreaterThan(0);
  expect(assistantCalls[0]![0].prompt).toContain("整理成跨会话的待关注事项");
});
it("enriches delegated matters through the assistant and attaches related messages", async () => {
  const s = await setup({
    assistant: { ensure: async () => ({ id: "assistant-1", name: "飞书助理" }) },
    runAI: async (input) => {
      if (input.kind === "assistant") {
        return {
          agentId: "assistant-agent",
          summary: JSON.stringify({
            summary: "小王昨天提到发布可能改到周一",
            relatedMessageIds: ["702", "unknown"],
            relatedMatterIds: [],
            notes: "回复前先确认时间",
          }),
        };
      }
      return { agentId: "handle-agent", summary: "处理结果" };
    },
  });
  await s.service.manage("assistant-on", {
    op: "configure",
    accountId: s.account.id,
    config: { assistantEnabled: true },
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("701"), fromId: "2", raw: { fromType: 1, senderName: "小王" } },
    "realtime",
  );
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    {
      ...message("702"),
      chatId: "11",
      chatType: 2,
      fromId: "2",
      atMe: false,
      atUserIds: [],
      content: "发布可能改到周一",
      raw: { type: 2, fromType: 1, senderName: "小王" },
    },
    "realtime",
  );
  const matter = (
    await s.service.manage("matters", { op: "matters", accountId: s.account.id })
  ).matters!.find((entry) => entry.chatId === "10")!;
  const response = await s.service.manage("handle", {
    op: "handle_matter",
    accountId: s.account.id,
    matterId: matter.id,
    sendMode: "review",
  });
  expect(response.error).toBeNull();
  expect(response.summary).toBe("处理结果");
  expect(response.assistantBrief).toEqual({
    status: "used",
    summary: "小王昨天提到发布可能改到周一",
    relatedMessageIds: ["702"],
    relatedMatterIds: [],
    notes: "回复前先确认时间",
  });
  expect(response.handoff?.assistantBrief).toEqual(response.assistantBrief);
  const calls = s.runAI.mock.calls.map((call) => call[0]);
  expect(calls.map((entry) => entry.kind)).toEqual(["assistant", "handle"]);
  expect(calls[0]).toMatchObject({
    kind: "assistant",
    assistantId: "assistant-1",
    projectId: "project-a",
  });
  expect(calls[0]!.prompt).toContain("补充执行所需的上下文");
  expect(calls[0]!.prompt).toContain("发布可能改到周一");
  expect(calls[1]!.contextMessages?.map((entry) => entry.messageId)).toEqual(["702"]);
  expect(JSON.parse(calls[1]!.prompt)).toMatchObject({
    assistantContext: {
      summary: "小王昨天提到发布可能改到周一",
      relatedMessageIds: ["702"],
      notes: "回复前先确认时间",
    },
  });
});
it("continues delegating when assistant enrichment fails", async () => {
  const s = await setup({
    assistant: { ensure: async () => ({ id: "assistant-1", name: "飞书助理" }) },
    runAI: async (input) => {
      if (input.kind === "assistant") throw new Error("assistant unavailable");
      return { agentId: "handle-agent", summary: "处理结果" };
    },
  });
  await s.service.manage("assistant-on", {
    op: "configure",
    accountId: s.account.id,
    config: { assistantEnabled: true },
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("701"), fromId: "2", raw: { fromType: 1, senderName: "小王" } },
    "realtime",
  );
  const matter = (await s.service.manage("matters", { op: "matters", accountId: s.account.id }))
    .matters![0]!;
  const response = await s.service.manage("handle-fail", {
    op: "handle_matter",
    accountId: s.account.id,
    matterId: matter.id,
    sendMode: "review",
  });
  expect(response.error).toBeNull();
  expect(response.summary).toBe("处理结果");
  expect(response.assistantBrief).toMatchObject({
    status: "error",
    error: expect.stringContaining("assistant unavailable"),
  });
  expect(response.handoff?.assistantBrief?.status).toBe("error");
  const calls = s.runAI.mock.calls.map((call) => call[0]);
  expect(calls.map((entry) => entry.kind)).toEqual(["assistant", "handle"]);
  expect(calls[1]!.contextMessages).toBeUndefined();
  expect(JSON.parse(calls[1]!.prompt)).not.toHaveProperty("assistantContext");
});
it("serializes assistant calls per account", async () => {
  let active = 0;
  let maxActive = 0;
  const s = await setup({
    assistant: { ensure: async () => ({ id: "assistant-1", name: "飞书助理" }) },
    runAI: async (input) => {
      if (input.kind !== "assistant") return { agentId: "other", summary: "other" };
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return {
        agentId: "assistant-agent",
        summary: input.prompt.includes("整理成跨会话的待关注事项")
          ? JSON.stringify({ summary: "整理摘要", items: [] })
          : "助理回复",
      };
    },
  });
  await s.service.manage("assistant-on", {
    op: "configure",
    accountId: s.account.id,
    config: { assistantEnabled: true },
  });
  await s.identity.runtime.receive(
    s.account.id,
    s.account.version,
    {
      ...message("703"),
      chatId: "11",
      chatType: 2,
      fromId: "2",
      atMe: false,
      atUserIds: [],
      raw: { type: 2, fromType: 1, senderName: "小王" },
    },
    "realtime",
  );
  const [organized, chat] = await Promise.all([
    s.service.manage("organize", {
      op: "assistant",
      accountId: s.account.id,
      action: "organize",
    }),
    s.service.manage("chat", {
      op: "assistant",
      accountId: s.account.id,
      action: "chat",
      prompt: "总结一下",
    }),
  ]);
  expect(organized.error).toBeNull();
  expect(chat.error).toBeNull();
  expect(maxActive).toBe(1);
});
