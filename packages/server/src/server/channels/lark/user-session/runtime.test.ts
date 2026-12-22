import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LarkUserModeInputSchema } from "@getpaseo/protocol/channel/lark/user-identity";
import { LarkUserStore } from "./store.js";
import { LarkUserRuntime, personalEvent } from "./runtime.js";
import { decodeMessage } from "./protocol/proto.js";
import type {
  LarkGroupSearchResult,
  LarkProtocolClientHandlers,
  LarkProtocolClientLike,
} from "./protocol/client.js";
import type { LarkChatInfo, LarkContactInfo, LarkIncomingMessage } from "./protocol/proto.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
const message = (id: string, chatId = "10", fromId = "2"): LarkIncomingMessage => ({
  messageId: id,
  chatId,
  fromId,
  type: 4,
  chatType: 1,
  content: "/ai 问题",
  createTime: Date.now(),
  position: +id,
  cid: "",
  atUserIds: [],
  atMe: false,
  rootId: "",
  parentId: "",
  threadId: "",
  raw: {},
});
it("workbench observes original attachments, outbound and deleted messages before task filters", async () => {
  const s = await setup();
  const observed: string[] = [];
  s.runtime.observeWorkbench(async (input) => {
    observed.push(input.message.messageId);
  });
  await s.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("101"), type: 5 },
    "realtime",
  );
  await s.runtime.receive(
    s.account.id,
    s.account.version,
    { ...message("102", "10", "1"), raw: { status: 2 } },
    "realtime",
  );
  await s.runtime.receive(s.account.id, s.account.version + 1, message("103"), "realtime");
  expect(observed).toEqual(["101", "102"]);
  expect(s.run).not.toHaveBeenCalled();
});
it("direct group searches share concurrent requests, cache empty results and never read the feed", async () => {
  const s = await setup();
  const groups = [{ id: "10", name: "袁的群", type: "group" as const, memberCount: 0 }];
  s.client.searchGroups = vi.fn(async (query) => ({
    chats: query === "袁" ? groups : [],
    complete: true,
  }));
  s.client.listChats = vi.fn(async () => []);
  const results = await Promise.all([
    s.runtime.chats(s.account.id, { query: " 袁 " }),
    s.runtime.chats(s.account.id, { query: "袁" }),
  ]);
  expect(results[0]).toEqual({
    chats: groups,
    chatQuery: { complete: true, missingTimeCount: 0, groupsOnly: true },
  });
  expect(results[1]).toEqual(results[0]);
  await s.runtime.chats(s.account.id, { query: "袁" });
  expect(s.client.searchGroups).toHaveBeenCalledTimes(1);
  await s.runtime.chats(s.account.id, { query: "无结果" });
  await s.runtime.chats(s.account.id, { query: "无结果" });
  expect(s.client.searchGroups).toHaveBeenCalledTimes(2);
  expect(s.client.listChats).not.toHaveBeenCalled();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300_001);
  try {
    await s.runtime.chats(s.account.id, { query: "袁" });
  } finally {
    clock.mockRestore();
  }
  expect(s.client.searchGroups).toHaveBeenCalledTimes(3);
  expect(s.sendText).not.toHaveBeenCalled();
});
it("direct group failures can retry and replaced connections reject late results", async () => {
  const s = await setup();
  s.client.searchGroups = vi
    .fn()
    .mockRejectedValueOnce(new Error("failed"))
    .mockResolvedValue({ chats: [], complete: true });
  await expect(s.runtime.chats(s.account.id, { query: "袁" })).rejects.toThrow();
  await s.runtime.chats(s.account.id, { query: "袁" });
  expect(s.client.searchGroups).toHaveBeenCalledTimes(2);
  let finish!: (value: LarkGroupSearchResult) => void;
  s.client.searchGroups = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = s.runtime.chats(s.account.id, { query: "李" });
  await s.runtime.stop();
  await s.runtime.start();
  finish({ chats: [], complete: true });
  await expect(pending).rejects.toThrow("连接已变化");
  s.client.searchGroups = vi.fn(async () => ({ chats: [], complete: true }));
  await s.runtime.chats(s.account.id, { query: "袁" });
});
it("propagates partial group search results as incomplete queries", async () => {
  const s = await setup();
  const groups = [{ id: "10", name: "袁的群", type: "group" as const, memberCount: 0 }];
  s.client.searchGroups = vi.fn(async () => ({ chats: groups, complete: false }));
  expect(await s.runtime.chats(s.account.id, { query: "袁昌旺" })).toEqual({
    chats: groups,
    chatQuery: { complete: false, missingTimeCount: 0, groupsOnly: true },
  });
});
it("caches only unrestricted group queries and keeps full-directory and time-range reads independent", async () => {
  const s = await setup();
  const lookup = vi.fn(async () => [
    {
      id: "10",
      name: "测试群",
      type: 2,
      memberCount: 2,
      userCount: 2,
      chatMode: 1,
      lastMessagePosition: 1,
      avatarUrl: "",
      updateTime: Date.now(),
    },
  ]);
  s.client.listChats = lookup;
  const group = await s.runtime.chats(s.account.id, { groupsOnly: true });
  expect(group.chatQuery).toMatchObject({ groupsOnly: true, complete: true });
  expect(await s.runtime.chats(s.account.id, { groupsOnly: true, background: true })).toEqual(
    group,
  );
  expect(lookup).toHaveBeenCalledTimes(1);
  await s.runtime.chats(s.account.id);
  await s.runtime.chats(s.account.id, { groupsOnly: true, startTime: "2026-12-01T00:00:00Z" });
  expect(lookup).toHaveBeenCalledTimes(3);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 300_001);
  try {
    await s.runtime.chats(s.account.id, { groupsOnly: true });
    expect(lookup).toHaveBeenCalledTimes(4);
  } finally {
    clock.mockRestore();
  }
  await s.runtime.stop();
  await s.runtime.start();
  await s.runtime.chats(s.account.id, { groupsOnly: true });
  expect(lookup).toHaveBeenCalledTimes(5);
});

it("does not cache an aborted group query even if the client completes late", async () => {
  const s = await setup();
  let finish!: () => void;
  s.client.listChats = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = () => resolve([]);
      }),
  );
  const query = await s.runtime.chats(s.account.id, { groupsOnly: true, background: true });
  await s.runtime.chats(s.account.id, {
    groupsOnly: true,
    queryId: query.chatQuery.queryId,
    cancel: true,
  });
  finish();
  await new Promise<void>((resolve) => setImmediate(resolve));
  s.client.listChats = vi.fn(async () => []);
  await s.runtime.chats(s.account.id, { groupsOnly: true });
  expect(s.client.listChats).toHaveBeenCalledTimes(1);
});
it("queries users through the selected personal connection and refuses unavailable accounts", async () => {
  const s = await setup();
  s.client.resolveUsers = vi.fn(async () => [
    { id: "2", name: "张同学" },
    { id: "3", name: "另一用户" },
  ]);
  expect(await s.runtime.users(s.account.id, ["2", "2"])).toEqual([{ id: "2", name: "张同学" }]);
  expect(s.client.resolveUsers).toHaveBeenCalledWith(["2"]);
  await expect(s.runtime.users("other-account", ["2"])).rejects.toThrow("请先登录");
  expect(s.sendText).not.toHaveBeenCalled();
});
it("resolves group members in bounded batches for notification mentions", async () => {
  const s = await setup();
  const ids = Array.from({ length: 55 }, (_, index) => String(index + 1));
  s.client.listChatMembers = vi.fn(async () => ({
    memberIds: ids,
    memberCount: ids.length,
    complete: true,
  }));
  s.client.resolveUsers = vi.fn(async (batch) => batch.map((id) => ({ id, name: `用户${id}` })));
  const members = await s.runtime.chatMembers(s.account.id, "880");
  expect(members).toHaveLength(55);
  expect(members[0]).toEqual({ id: "1", name: "用户1" });
  expect(s.client.listChatMembers).toHaveBeenCalledWith("880");
  expect(s.client.resolveUsers).toHaveBeenCalledTimes(2);
  await expect(s.runtime.chatMembers("other-account", "880")).rejects.toThrow("请重新登录");
});

it("searches personal contacts without reading chats, shares concurrent queries and preserves emails", async () => {
  const s = await setup();
  const users = [{ id: "2", name: "张同学", email: "zhang@example.com" }];
  s.client.searchUsers = vi.fn(async () => users);
  s.client.listChats = vi.fn(async () => []);
  expect(
    await Promise.all([
      s.runtime.searchUsers(s.account.id, [" 张同学 ", "张同学"]),
      s.runtime.searchUsers(s.account.id, ["张同学"]),
    ]),
  ).toEqual([users, users]);
  await s.runtime.searchUsers(s.account.id, ["张同学"]);
  expect(s.client.searchUsers).toHaveBeenCalledTimes(1);
  expect(s.client.listChats).not.toHaveBeenCalled();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300_001);
  try {
    await s.runtime.searchUsers(s.account.id, ["张同学"]);
  } finally {
    clock.mockRestore();
  }
  expect(s.client.searchUsers).toHaveBeenCalledTimes(2);
  await s.runtime.stop();
  await s.runtime.start();
  await s.runtime.searchUsers(s.account.id, ["张同学"]);
  expect(s.client.searchUsers).toHaveBeenCalledTimes(3);
  expect(s.sendText).not.toHaveBeenCalled();
});
it("opens a P2P chat through the selected connection and rejects stale results", async () => {
  const s = await setup();
  const chat = (id: string): LarkChatInfo => ({
    id,
    name: "",
    type: 1,
    chatMode: 1,
    userCount: 2,
    memberCount: 2,
    lastMessagePosition: 0,
    avatarUrl: "",
  });
  s.client.createP2PChat = vi.fn(async () => chat("100"));
  expect(await s.runtime.p2pChat(s.account.id, "2")).toEqual({
    id: "100",
    name: "",
    type: "private",
    memberCount: 2,
    nameResolved: false,
    counterpartId: "2",
  });
  expect(s.client.createP2PChat).toHaveBeenCalledWith("2");
  await expect(s.runtime.p2pChat("other-account", "2")).rejects.toThrow("请重新登录");
  let finish!: (value: LarkChatInfo) => void;
  s.client.createP2PChat = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = s.runtime.p2pChat(s.account.id, "2");
  await s.runtime.stop();
  await s.runtime.start();
  finish(chat("101"));
  await expect(pending).rejects.toThrow("连接已变化");
});
it("rejects contacts from a replaced connection and never caches failures", async () => {
  const s = await setup();
  s.client.searchUsers = vi.fn().mockRejectedValueOnce(new Error("failed")).mockResolvedValue([]);
  await expect(s.runtime.searchUsers(s.account.id, ["张"])).rejects.toThrow();
  await s.runtime.searchUsers(s.account.id, ["张"]);
  expect(s.client.searchUsers).toHaveBeenCalledTimes(2);
  let finish!: (value: LarkContactInfo[]) => void;
  s.client.searchUsers = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = s.runtime.searchUsers(s.account.id, ["李"]);
  await s.runtime.stop();
  await s.runtime.start();
  finish([{ id: "2", name: "李", email: "li@example.com" }]);
  await expect(pending).rejects.toThrow("连接已变化");
});
it("persists edited drafts and hides deleted tasks without readmitting their source", async () => {
  const s = await setup();
  await s.receive(message("711"));
  await s.runtime.drain();
  const task = s.store.tasks()[0]!;
  await s.runtime.saveDraft(task.id, "持久草稿");
  const reopened = new LarkUserStore(s.home);
  await reopened.initialize();
  expect(reopened.task(task.id)?.draft).toBe("持久草稿");
  await s.runtime.manageTasks(s.mode.id, [task.id], "delete");
  expect(s.store.tasks()).toHaveLength(0);
  await s.receive(message("711"));
  await s.runtime.drain();
  expect(s.run).toHaveBeenCalledTimes(1);
  const again = new LarkUserStore(s.home);
  await again.initialize();
  expect(again.tasks()).toHaveLength(0);
  expect(await again.admit(task)).toBe(false);
});
it("does not observe or admit a card until its streaming body is final", async () => {
  const s = await setup();
  const observer = vi.fn().mockResolvedValue(false);
  s.runtime.observeMessages(observer, () => false);
  const input = { ...message("716"), type: 14, raw: { cardStreaming: true } };
  expect(await s.receive(input)).toBe(false);
  expect(observer).not.toHaveBeenCalled();
  expect(s.store.tasks()).toEqual([]);
  expect(await s.receive({ ...input, raw: { cardStreaming: false } })).toBe(true);
  await s.runtime.drain();
  expect(observer).toHaveBeenCalledTimes(1);
  expect(s.run).toHaveBeenCalledTimes(1);
});
it("bulk task operations reject foreign tasks before modifying eligible tasks", async () => {
  const s = await setup();
  await s.receive(message("712"));
  await s.runtime.drain();
  const task = s.store.tasks()[0]!;
  await s.store.updateTask(task.id, { status: "pending" });
  await expect(s.runtime.manageTasks(s.mode.id, [task.id, "foreign"], "pause")).rejects.toThrow();
  expect(s.store.task(task.id)?.status).toBe("pending");
  await s.runtime.manageTasks(s.mode.id, [task.id], "pause");
  expect(s.store.task(task.id)?.status).toBe("paused");
  const calls = s.run.mock.calls.length;
  await s.runtime.manageTasks(s.mode.id, [task.id], "resume");
  await s.runtime.drain();
  expect(s.run).toHaveBeenCalledTimes(calls + 1);
  expect(s.store.task(task.id)?.status).toBe("review");
});
it("deleting an in-flight automatic task suppresses its late delivery and retains dedupe", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const run = vi.fn(async () => {
    await gate;
    return { agentId: "agent", text: "迟到回答" };
  });
  const s = await setup(run, "auto");
  await s.receive(message("714"));
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  const task = s.store.tasks()[0]!;
  await s.runtime.manageTasks(s.mode.id, [task.id], "delete");
  release();
  await s.runtime.drain();
  expect(s.sendText).not.toHaveBeenCalled();
  await s.receive(message("714"));
  await s.runtime.drain();
  expect(run).toHaveBeenCalledTimes(1);
  expect(s.store.tasks()).toEqual([]);
});
it("scans only the chosen mode and time window without changing the automatic cursor", async () => {
  const s = await setup();
  const other = await s.store.saveMode({ ...s.mode, name: "另一替身" });
  const cursor = s.store.cursor(s.account.id);
  const now = Date.now();
  s.client.syncRecent = vi.fn(async (_since, options) => {
    for (const [id, age] of [
      ["721", 20],
      ["722", 5],
      ["723", 65],
    ] as const)
      await options?.onMessage?.({ ...message(id), createTime: now - age * 60000 });
    return 1;
  });
  await s.runtime.scan(s.mode.id, 60, 10);
  await s.runtime.drain();
  expect(s.store.tasks(s.mode.id)).toHaveLength(1);
  expect(s.store.tasks(s.mode.id)[0]?.message.messageId).toBe("721");
  expect(s.store.tasks(other.id)).toHaveLength(0);
  expect(s.store.cursor(s.account.id)).toBe(cursor);
  await expect(s.runtime.scan(s.mode.id, 10, 10)).rejects.toThrow();
});
async function setup(
  run = vi.fn(async () => ({ agentId: "agent", text: "回答" })),
  sendMode: "review" | "auto" = "review",
) {
  const home = await mkdtemp(path.join(os.tmpdir(), "personal-runtime-"));
  const store = new LarkUserStore(home);
  await store.initialize();
  const account = await store.connect({
    account: { userId: "1", name: "本人" },
    credentials: {
      region: "feishu",
      userId: "1",
      cookies: { session: "secret" },
      savedAt: 1,
      appKey: "key",
      csrfToken: "csrf",
      deviceId: "d",
      webAppId: "1",
    },
  });
  const mode = await store.saveMode(
    LarkUserModeInputSchema.parse({
      identityType: "user",
      accountId: account.id,
      name: "个人",
      enabled: true,
      sendMode,
      target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
    }),
  );
  let handlers!: LarkProtocolClientHandlers;
  const sendText = vi.fn(async (_: Parameters<LarkProtocolClientLike["sendText"]>[0]) => ({
    messageId: "999",
  }));
  const syncRecent = vi.fn(async () => 0);
  const client: LarkProtocolClientLike = {
    start: (h) => {
      handlers = h;
      h.onStatus({ state: "connected" });
    },
    stop: vi.fn(),
    reconnect: vi.fn(),
    sendText,
    syncRecent,
    lookup: async () => ({ chats: new Map(), chatters: new Map() }),
    history: async () => [],
  };
  const runtime = new LarkUserRuntime({ store, createClient: () => client, run });
  await runtime.start();
  cleanup.push(async () => {
    await runtime.stop();
    await runtime.drain();
    await rm(home, { recursive: true, force: true });
  });
  return {
    home,
    store,
    account,
    mode,
    runtime,
    run,
    sendText,
    syncRecent,
    client,
    receive: (m: LarkIncomingMessage) => handlers.onMessage(m),
  };
}
it("returns background directory progress immediately and cancels its HTTP work", async () => {
  const s = await setup();
  let signal!: AbortSignal;
  s.client.listChats = async (_range, options) => {
    signal = options!.signal!;
    options!.onProgress!({ stage: "feed", pages: 1, discovered: 100, processed: 1, total: 0 });
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
  };
  const pending = await s.runtime.chats(s.account.id, { background: true });
  expect(pending.chatQuery).toMatchObject({
    complete: false,
    progress: { stage: "feed", pages: 1, discovered: 100 },
  });
  expect(pending.chats).toBeUndefined();
  const queryId = pending.chatQuery.queryId;
  expect(typeof queryId).toBe("string");
  const cancelled = await s.runtime.chats(s.account.id, {
    background: true,
    queryId,
    cancel: true,
  });
  expect(cancelled.chatQuery).toMatchObject({ complete: false, progress: { stage: "cancelled" } });
  expect(signal.aborted).toBe(true);
  await s.runtime.stop();
});
it("exposes a checked shared connection and observes enriched inputs without legacy admission", async () => {
  const s = await setup();
  const observed: LarkIncomingMessage[] = [];
  s.runtime.observeMessages(
    async ({ message: incoming }) => {
      observed.push(incoming);
      return true;
    },
    () => true,
  );
  expect(s.runtime.requireConnection(s.account.id, s.account.version).client).toBe(s.client);
  expect(await s.receive(message("11"))).toBe(true);
  expect(await s.receive(message("12", "10", "1"))).toBe(true);
  expect(await s.receive({ ...message("13"), raw: { status: 2 } })).toBe(false);
  await s.runtime.drain();
  expect(observed.map((m) => m.messageId)).toEqual(["11", "12"]);
  expect(s.store.tasks()).toEqual([]);
  await s.store.disconnect(s.account.id);
  expect(() => s.runtime.requireConnection(s.account.id, s.account.version)).toThrow();
});
it("deduplicates realtime/backfill, ignores self echoes and sends an edited reviewed draft once", async () => {
  const s = await setup();
  await s.receive(message("11"));
  await s.receive(message("11"));
  await s.receive(message("12", "10", "1"));
  await s.runtime.drain();
  expect(s.run).toHaveBeenCalledTimes(1);
  expect(s.sendText).not.toHaveBeenCalled();
  const task = s.store.tasks()[0]!;
  expect(task.status).toBe("review");
  await Promise.all([
    s.runtime.review(task.id, "send", "修改后的回答"),
    s.runtime.review(task.id, "send", "修改后的回答"),
  ]);
  expect(s.sendText).toHaveBeenCalledTimes(1);
  expect(s.sendText.mock.calls[0]![0].text).toContain("修改后的回答");
  expect(s.sendText.mock.calls[0]![0].text).toContain("AI 替身自动回复");
  expect(s.store.task(task.id)?.status).toBe("sent");
});
it("admits a robot card body once across realtime and backfill and persists its original type", async () => {
  const s = await setup();
  const card = decodeMessage(
    {
      id: "21",
      type: 14,
      fromId: "2",
      fromType: 2,
      chatId: "10",
      chatType: 2,
      position: 21,
      rootId: "20",
      threadId: "20",
      content: Buffer.from(
        JSON.stringify({
          schema: "2.0",
          body: { elements: [{ tag: "markdown", content: "/ai 你好" }] },
        }),
      ),
    },
    false,
  );
  expect(await s.receive(card)).toBe(true);
  expect(await s.runtime.receive(s.account.id, s.account.version, card, "backfill")).toBe(false);
  await s.runtime.drain();
  expect(s.run).toHaveBeenCalledTimes(1);
  expect(s.sendText).not.toHaveBeenCalled();
  const task = s.store.tasks()[0]!;
  expect(task).toMatchObject({
    status: "review",
    message: { content: "/ai 你好", rootId: "20", threadId: "20", raw: { type: 14 } },
  });
  expect(personalEvent(task)).toMatchObject({ messageType: "interactive", senderType: "app" });
  const reopened = new LarkUserStore(s.home);
  await reopened.initialize();
  expect(reopened.task(task.id)?.message.content).toBe("/ai 你好");
});

it("uses chatter BOT identity for a USER-typed personal message and persists it for replay", async () => {
  const s = await setup();
  await s.store.saveMode(
    {
      ...s.mode,
      audienceAllowTree: {
        id: "bots",
        type: "leaf",
        scope: "conversation",
        rule: { id: "bot", type: "bot" },
      },
    },
    s.mode.id,
  );
  s.client.lookup = async () => ({
    chats: new Map(),
    chatters: new Map([
      ["2", { id: "2", name: "袁昌旺的paseo_mac", type: 2, avatarUrl: "", email: "" }],
    ]),
  });
  await s.receive({ ...message("22"), raw: { fromType: 1, type: 4 } });
  await s.runtime.drain();
  expect(s.run).toHaveBeenCalledTimes(1);
  const task = s.store.tasks()[0]!;
  expect(task.status).toBe("review");
  expect(personalEvent(task).senderType).toBe("app");
  const reopened = new LarkUserStore(s.home);
  await reopened.initialize();
  expect(personalEvent(reopened.task(task.id)!).senderType).toBe("app");
  expect(s.sendText).not.toHaveBeenCalled();
});

it.each([1, undefined])(
  "rejects a same-name human or unavailable sender type %s under a bot whitelist",
  async (type) => {
    const s = await setup();
    await s.store.saveMode(
      {
        ...s.mode,
        audienceAllowTree: {
          id: "bots",
          type: "leaf",
          scope: "conversation",
          rule: { id: "bot", type: "bot" },
        },
      },
      s.mode.id,
    );
    s.client.lookup = async () => ({
      chats: new Map(),
      chatters: new Map([
        ["2", { id: "2", name: "袁昌旺的paseo_mac", type, avatarUrl: "", email: "" }],
      ]),
    });
    await s.receive({ ...message("23"), raw: { fromType: 1 } });
    await s.runtime.drain();
    expect(s.store.tasks()[0]?.status).toBe("skipped");
    expect(s.run).not.toHaveBeenCalled();
    expect(s.sendText).not.toHaveBeenCalled();
  },
);

it("does not run or send when sender lookup fails", async () => {
  const s = await setup();
  s.client.lookup = async () => {
    throw new Error("lookup unavailable");
  };
  await s.receive({ ...message("24"), raw: { fromType: 1 } });
  await s.runtime.drain();
  expect(s.store.tasks()[0]?.status).toBe("failed");
  expect(s.run).not.toHaveBeenCalled();
  expect(s.sendText).not.toHaveBeenCalled();
});

it("observes manual self messages without admitting them or sent echoes to the task queue", async () => {
  const s = await setup(undefined, "auto");
  await s.receive(message("31"));
  await s.runtime.drain();
  const observer = vi.fn(async () => true);
  s.runtime.observeMessages(observer, () => false);
  const manual = message("32", "10", "1");
  expect(await s.receive(manual)).toBe(true);
  expect(observer).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: manual, source: "realtime" }),
  );
  expect(await s.receive({ ...manual, messageId: "999" })).toBe(false);
  expect(observer).toHaveBeenCalledTimes(1);
  expect(s.store.tasks()).toHaveLength(1);
  expect(s.run).toHaveBeenCalledTimes(1);
});

it("keeps self, sent echoes, non-prefix and empty card messages out of the task queue", async () => {
  const s = await setup(undefined, "auto");
  const card = { ...message("31"), type: 14, raw: { type: 14, fromType: 2 } };
  await s.receive(card);
  await s.runtime.drain();
  expect(s.store.tasks()).toHaveLength(1);
  expect(s.store.tasks()[0]?.status).toBe("sent");
  expect(await s.receive({ ...card, messageId: "32", fromId: "1" })).toBe(false);
  expect(await s.receive({ ...card, messageId: "999" })).toBe(false);
  expect(await s.receive({ ...card, messageId: "33", content: "你好 /ai" })).toBe(false);
  expect(await s.receive({ ...card, messageId: "34", content: "" })).toBe(false);
  expect(await s.receive({ ...card, messageId: "35", raw: { status: 2 } })).toBe(false);
  await s.runtime.drain();
  expect(s.run).toHaveBeenCalledTimes(1);
  expect(s.sendText).toHaveBeenCalledTimes(1);
});

it("applies the configured chat and listen scope to card triggers", async () => {
  const s = await setup();
  await s.store.saveMode({ ...s.mode, listenScope: "group", listenChats: ["10"] }, s.mode.id);
  const card = { ...message("41"), type: 14, chatType: 2, raw: { type: 14, fromType: 2 } };
  expect(await s.receive({ ...card, chatId: "20" })).toBe(false);
  expect(await s.receive({ ...card, chatType: 1 })).toBe(false);
  expect(await s.receive(card)).toBe(true);
  await s.runtime.drain();
  expect(s.store.tasks()).toHaveLength(1);
  expect(s.run).toHaveBeenCalledTimes(1);
});

it("serializes one chat while a blocked Agent does not stop another chat", async () => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const run = vi.fn(async (input: { task: { message: { messageId: string } } }) => {
    if (input.task.message.messageId === "11") await blocked;
    return { agentId: "agent", text: "回答" };
  });
  const s = await setup(run);
  await s.receive(message("11"));
  await s.receive(message("12"));
  await s.receive(message("13", "20"));
  await vi.waitFor(() =>
    expect(s.store.tasks().find((t) => t.message.messageId === "13")?.status).toBe("review"),
  );
  expect(run.mock.calls.some(([i]) => i.task.message.messageId === "12")).toBe(false);
  release();
  await s.runtime.drain();
  expect(run).toHaveBeenCalledTimes(3);
});
it("does not advance a failed backfill cursor and uses a 30 second overlap", async () => {
  const s = await setup();
  await s.runtime.drain();
  await s.store.setCursor(s.account.id, 100000, s.account.version);
  s.syncRecent.mockRejectedValueOnce(new Error("Cookie secret"));
  await expect(s.runtime.sync(s.account.id)).rejects.toThrow();
  expect(s.store.cursor(s.account.id)).toBe(100000);
  expect(s.store.account(s.account.id)).toMatchObject({
    state: "connected",
    error: "补拉消息失败，将从原游标重试。",
  });
  await s.runtime.sync(s.account.id);
  expect(s.syncRecent).toHaveBeenLastCalledWith(70000, { backfill: true });
  expect(s.store.account(s.account.id)).toMatchObject({ state: "connected", error: null });
});
it("does not let a late backfill result overwrite an expired connection", async () => {
  const s = await setup();
  await s.runtime.drain();
  let reject!: (error: Error) => void;
  s.syncRecent.mockImplementationOnce(
    () =>
      new Promise<number>((_resolve, fail) => {
        reject = fail;
      }),
  );
  const syncing = s.runtime.sync(s.account.id);
  await vi.waitFor(() => expect(reject).toBeDefined());
  await s.store.setStatus(s.account.id, s.account.version, "expired", "登录已失效");
  reject(new Error("late failure"));
  await expect(syncing).rejects.toThrow("late failure");
  expect(s.store.account(s.account.id)).toMatchObject({ state: "expired", error: "登录已失效" });
});
it("does not clear a reconnect error when an earlier backfill succeeds late", async () => {
  const s = await setup();
  await s.runtime.drain();
  let resolve!: (count: number) => void;
  s.syncRecent.mockImplementationOnce(
    () =>
      new Promise<number>((done) => {
        resolve = done;
      }),
  );
  const syncing = s.runtime.sync(s.account.id);
  await vi.waitFor(() => expect(resolve).toBeDefined());
  await s.store.setStatus(s.account.id, s.account.version, "reconnecting", "连接已断开");
  resolve(0);
  await syncing;
  expect(s.store.account(s.account.id)).toMatchObject({
    state: "reconnecting",
    error: "连接已断开",
  });
  await s.store.disconnect(s.account.id);
  await s.store.setSyncError(s.account.id, s.account.version, "late stale error");
  expect(s.store.account(s.account.id)).toMatchObject({ state: "disconnected", error: null });
});
it("syncs explicitly listened chats even when their feed timestamp is old", async () => {
  const s = await setup();
  await s.runtime.drain();
  await s.store.saveMode({ ...s.mode, listenChats: ["10", "20"] }, s.mode.id);
  await s.runtime.sync(s.account.id);
  expect(s.syncRecent).toHaveBeenLastCalledWith(expect.any(Number), {
    backfill: true,
    chatIds: ["10", "20"],
  });
});
it("reads context from the thread sequence and durably admits a reply only once", async () => {
  const s = await setup();
  const threadHistory = vi.fn(async () => []);
  s.client.threadHistory = threadHistory;
  const reply = {
    ...message("11"),
    chatType: 2,
    threadId: "old-root",
    rootId: "old-root",
    position: 3,
  };
  expect(await s.receive(reply)).toBe(true);
  expect(await s.receive(reply)).toBe(false);
  await s.runtime.drain();
  expect(threadHistory).toHaveBeenCalledWith("10", "old-root", 2, s.mode.contextMessages);
  expect(s.run).toHaveBeenCalledTimes(1);
  const reopened = new LarkUserStore(s.home);
  await reopened.initialize();
  expect(reopened.tasks()).toHaveLength(1);
  expect(reopened.tasks()[0]).toMatchObject({
    status: "review",
    message: { messageId: "11", threadId: "old-root", rootId: "old-root", position: 3 },
  });
});
it("does not include the first thread reply as its own context", async () => {
  const s = await setup();
  const threadHistory = vi.fn(async () => []);
  const history = vi.fn(async () => []);
  s.client.threadHistory = threadHistory;
  s.client.history = history;
  await s.receive({ ...message("11"), threadId: "root", rootId: "root", position: 0 });
  await s.runtime.drain();
  expect(threadHistory).not.toHaveBeenCalled();
  expect(history).not.toHaveBeenCalled();
  expect(s.run).toHaveBeenCalledTimes(1);
  expect(s.run.mock.calls[0]).toEqual([
    expect.objectContaining({ prompt: expect.stringContaining('"context":[]') }),
  ]);
});
it("blocks stale drafts after logout and never automatically retries an ambiguous send", async () => {
  const s = await setup();
  await s.receive(message("11"));
  await s.runtime.drain();
  const first = s.store.tasks()[0]!;
  s.sendText.mockRejectedValueOnce(new Error("timeout cookie secret"));
  await s.runtime.review(first.id, "send");
  expect(s.store.task(first.id)?.status).toBe("unknown");
  await expect(s.runtime.retry(first.id)).rejects.toThrow("核对");
  expect(JSON.stringify(s.store.tasks())).not.toContain("secret");
  await s.receive(message("12"));
  await s.runtime.drain();
  await s.store.disconnect(s.account.id);
  await expect(s.runtime.review(s.store.tasks()[0]!.id, "send")).rejects.toThrow();
  expect(s.sendText).toHaveBeenCalledTimes(1);
});
it("applies personal directory rules and scope before running an Agent", async () => {
  const s = await setup();
  const { id, revision: _r, createdAt: _c, updatedAt: _u, ...input } = s.mode;
  await s.store.saveMode(
    {
      ...input,
      listenScope: "group",
      audienceAllowTree: {
        id: "allow",
        type: "leaf",
        scope: "conversation",
        rule: { id: "rule", type: "group_name_regex", pattern: "P[0123]" },
      },
    },
    id,
  );
  s.client.lookup = async () => ({
    chats: new Map([
      [
        "20",
        {
          id: "20",
          name: "P1 报警",
          type: 2,
          chatMode: 0,
          memberCount: 2,
          userCount: 2,
          lastMessagePosition: 1,
          avatarUrl: "",
        },
      ],
    ]),
    chatters: new Map(),
  });
  await s.receive(message("11"));
  await s.receive({ ...message("12", "20"), chatType: 2 });
  await s.runtime.drain();
  expect(s.run).toHaveBeenCalledTimes(1);
});
it("automatically replies in the original topic and excludes stored delivery echoes", async () => {
  const s = await setup(undefined, "auto");
  await s.receive({ ...message("11"), rootId: "5", threadId: "7" });
  await s.runtime.drain();
  expect(s.sendText).toHaveBeenCalledWith(
    expect.objectContaining({ rootId: "5", threadChat: false, quote: false }),
  );
  const sent = s.store.tasks()[0]!;
  expect(sent.status).toBe("sent");
  await s.receive({ ...message("999"), cid: sent.delivery!.requestId });
  await s.runtime.drain();
  expect(s.run).toHaveBeenCalledTimes(1);
});
it("invalidates an in-flight draft when its configuration changes", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const run = vi.fn(async () => {
    await gate;
    return { agentId: "agent", text: "回答" };
  });
  const s = await setup(run, "auto");
  await s.receive(message("11"));
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  await s.store.setEnabled(s.mode.id, false);
  release();
  await s.runtime.drain();
  expect(s.store.tasks()[0]?.status).toBe("failed");
  expect(s.sendText).not.toHaveBeenCalled();
});

it("filters chat last activity inclusively and reports entries without a known timestamp", async () => {
  const s = await setup();
  const startTime = "2026-12-10T00:00:00.000Z",
    endTime = "2026-12-11T00:00:00.000Z";
  s.client.listChats = async () =>
    [0, Date.parse(startTime), Date.parse(endTime), Date.parse(endTime) + 1].map(
      (updateTime, i) => ({
        id: String(i + 10),
        name: "测试",
        type: 2,
        memberCount: 2,
        userCount: 2,
        chatMode: 1,
        lastMessagePosition: 1,
        avatarUrl: "",
        updateTime,
      }),
    );
  const result = await s.runtime.chats(s.account.id, { startTime, endTime });
  expect(result.chats.map((c) => c.id)).toEqual(["11", "12"]);
  expect(result.chatQuery).toMatchObject({
    complete: true,
    missingTimeCount: 1,
    startTime,
    endTime,
  });
});
it("rejects reversed chat ranges before contacting the personal gateway", async () => {
  const s = await setup();
  s.client.listChats = vi.fn(async () => []);
  await expect(
    s.runtime.chats(s.account.id, {
      startTime: "2026-12-11T00:00:00Z",
      endTime: "2026-12-10T00:00:00Z",
    }),
  ).rejects.toThrow(/开始时间/);
  expect(s.client.listChats).not.toHaveBeenCalled();
});
it("keeps unknown sends unknown after a physical reopen and allows draft discard after logout", async () => {
  const s = await setup();
  await s.receive(message("11"));
  await s.runtime.drain();
  const task = s.store.tasks()[0]!;
  await s.store.updateTask(task.id, {
    status: "sending",
    delivery: { requestId: "123", body: "回答", messageId: null },
  });
  const reopened = new LarkUserStore(path.dirname(path.dirname(path.dirname(s.store.filePath))));
  await reopened.initialize();
  expect(reopened.task(task.id)?.status).toBe("unknown");
  expect(reopened.protectedAgent("agent")).toBe(true);
  expect(reopened.isEcho(s.account.id, "other", "123")).toBe(true);
  await s.store.updateTask(task.id, { status: "review", delivery: null });
  await s.store.disconnect(s.account.id);
  await s.runtime.review(task.id, "discard");
  expect(s.store.task(task.id)?.status).toBe("discarded");
  expect(s.sendText).not.toHaveBeenCalled();
});
it("does not send a draft after the runtime stops while its Agent is working", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const s = await setup(
    vi.fn(async () => {
      await gate;
      return { agentId: "agent", text: "回答" };
    }),
    "auto",
  );
  await s.receive(message("11"));
  await vi.waitFor(() => expect(s.run).toHaveBeenCalledTimes(1));
  await s.runtime.stop();
  release();
  await s.runtime.drain();
  expect(s.sendText).not.toHaveBeenCalled();
  expect(s.store.tasks()[0]?.status).toBe("failed");
});
it("blocks historical review and retry when the migrated shared mode is disabled or deleted", async () => {
  const s = await setup();
  await s.receive(message("11"));
  await s.runtime.drain();
  const task = s.store.tasks()[0]!;
  s.runtime.observeMessages(
    async () => false,
    () => true,
    () => false,
  );
  await expect(s.runtime.review(task.id, "send")).rejects.toThrow("配置");
  await s.store.updateTask(task.id, { status: "failed", delivery: null });
  await expect(s.runtime.retry(task.id)).rejects.toThrow("配置");
  expect(s.sendText).not.toHaveBeenCalled();
});
