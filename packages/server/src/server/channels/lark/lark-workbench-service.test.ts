import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LarkUserIdentityService } from "./user-session/service.js";
import { LarkWorkbenchService } from "./lark-workbench-service.js";
import { LarkWorkbenchStore } from "./lark-workbench-store.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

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
async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-service-"));
  const sendText = vi.fn<LarkProtocolClientLike["sendText"]>(async () => ({ messageId: "999" }));
  const client: LarkProtocolClientLike = {
    start: (h) => h.onStatus({ state: "connected" }),
    stop: () => {},
    reconnect: () => {},
    sendText,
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
  const runAI = vi.fn(async () => ({ agentId: "agent-1", summary: "summary" }));
  const service = new LarkWorkbenchService(home, {
    identity,
    runAI,
    bindConversation: async () => ({}),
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
  return { service, identity, account, client, sendText, runAI, home };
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
    { ...message("105"), chatType: 2 },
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
