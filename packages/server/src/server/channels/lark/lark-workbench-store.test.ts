import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import { LarkWorkbenchStore } from "./lark-workbench-store.js";
import * as privateFiles from "../../private-files.js";

const homes: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "paseo-lark-workbench-"));
  homes.push(home);
  const store = new LarkWorkbenchStore(home);
  await store.initialize();
  await store.configure({
    accountId: "account-a",
    enabled: true,
    watchedChatIds: ["100"],
    watchedUserIds: ["200"],
  });
  return { home, store };
}

function journalPath(store: LarkWorkbenchStore) {
  return path.join(path.dirname(store.filePath), "lark-workbench-messages.ndjson");
}

function message(overrides: Partial<LarkIncomingMessage> = {}): LarkIncomingMessage {
  return {
    messageId: "300",
    type: 2,
    fromId: "200",
    chatId: "100",
    chatType: 2,
    createTime: 1760000000000,
    content: "Original message",
    rootId: "",
    parentId: "",
    threadId: "",
    position: 1,
    cid: "",
    atUserIds: ["400"],
    atMe: true,
    raw: { type: 2, fromType: 1, content: { text: "Original message" } },
    ...overrides,
  };
}

function ingest(store: LarkWorkbenchStore, input = message(), accountId = "account-a") {
  return store.ingest({
    accountId,
    accountVersion: 1,
    userId: "400",
    message: input,
    source: "realtime",
  });
}

describe("private Lark workbench inbox persistence", () => {
  it("searches cached messages before pagination and keeps the source unchanged", async () => {
    const { store } = await setup();
    await ingest(
      store,
      message({ messageId: "old-one", content: "Old NEEDLE original", createTime: 1700000000000 }),
    );
    await ingest(
      store,
      message({
        messageId: "old-two",
        content: "Second needle original",
        createTime: 1700000000001,
      }),
    );
    for (let index = 0; index < 105; index++) {
      await ingest(
        store,
        message({
          messageId: `recent-${index}`,
          content: "Unrelated recent message",
          createTime: 1760000000000 + index,
        }),
      );
    }
    const first = store.messages({
      op: "messages",
      accountId: "account-a",
      filter: "messages",
      search: "  NeEdLe  ",
      limit: 1,
    });
    expect(first.messages.map((m) => m.messageId)).toEqual(["old-two"]);
    expect(first.hasMore).toBe(true);
    const second = store.messages({
      op: "messages",
      accountId: "account-a",
      filter: "messages",
      search: "needle",
      limit: 1,
      cursor: first.cursor!,
    });
    expect(second.messages.map((m) => m.content)).toEqual(["Old NEEDLE original"]);
    expect(second.hasMore).toBe(false);
  });
  it("searches historical matters and retains uncategorized messages for the assistant within one account", async () => {
    const { store } = await setup();
    await ingest(store, message({ messageId: "done", content: "查找历史事项" }));
    await store.complete("account-a", ["done"], true);
    await ingest(
      store,
      message({
        messageId: "plain",
        content: "查找普通消息",
        chatId: "101",
        fromId: "201",
        atUserIds: [],
        atMe: false,
      }),
    );
    await ingest(
      store,
      message({ messageId: "foreign", content: "查找其他账号", chatType: 1 }),
      "account-b",
    );
    const history = store.messages({
      op: "messages",
      accountId: "account-a",
      filter: "all",
      completed: true,
      search: "查找",
    });
    expect(history.messages.map((m) => m.messageId)).toEqual(["done"]);
    const messages = store.messages({
      op: "messages",
      accountId: "account-a",
      filter: "messages",
      search: "普通",
    });
    expect(messages.messages.map((m) => m.messageId)).toEqual(["plain"]);
    expect(
      store.messages({
        op: "messages",
        accountId: "account-a",
        filter: "messages",
        search: "其他账号",
      }).messages,
    ).toEqual([]);
    expect(
      store.messages({ op: "messages", accountId: "account-a", filter: "all", search: "   " })
        .messages,
    ).toHaveLength(1);
  });
  it("searches displayed sender, conversation and structured meeting names", async () => {
    const { store } = await setup();
    await store.conversation({
      accountId: "account-a",
      chatId: "100",
      chatType: "group",
      name: "研发项目群",
    });
    await ingest(
      store,
      message({
        content: "没有搜索词的正文",
        raw: { senderName: "小王", meeting: { kind: "invite", title: "年度复盘" } },
      }),
    );
    for (const search of ["小王", "项目群", "年度复盘"]) {
      expect(
        store
          .messages({ op: "messages", accountId: "account-a", filter: "messages", search })
          .messages.map((m) => m.messageId),
      ).toEqual(["300"]);
    }
    expect(
      store.messages({
        op: "messages",
        accountId: "account-a",
        filter: "messages",
        search: "完全不匹配",
      }).messages,
    ).toEqual([]);
  });
  it("filters bot private as messages rather than human matters", async () => {
    const { store } = await setup();
    await ingest(
      store,
      message({ chatId: "101", chatType: 1, fromId: "201", raw: { senderChatterType: 2 } }),
    );
    expect(
      store.messages({ op: "messages", accountId: "account-a", filter: "private" }).messages,
    ).toHaveLength(0);
    expect(
      store.messages({ op: "messages", accountId: "account-a", filter: "all" }).messages,
    ).toHaveLength(0);
    const result = store.messages({
      op: "messages",
      accountId: "account-a",
      filter: "bot_private",
    });
    expect(result.messages).toEqual([expect.objectContaining({ senderType: "bot" })]);
    expect(result.counts.bot_private).toBe(1);
  });
  it("requires known membership plus strictly small group, union explicit groups", async () => {
    const { store } = await setup();
    await store.configure({
      accountId: "account-a",
      enabled: true,
      watchedGroupRule: { userIds: ["500"], maxMemberCount: 5 },
    });
    await store.conversation({
      accountId: "account-a",
      chatId: "101",
      chatType: "group",
      name: "Known",
      memberCount: 4,
      memberIds: ["500"],
      membersComplete: true,
    });
    await ingest(store, message({ chatId: "101", atUserIds: [], atMe: false }));
    await ingest(store, message({ messageId: "301", chatId: "102", atUserIds: [], atMe: false }));
    expect(
      store
        .messages({ op: "messages", accountId: "account-a", filter: "watched_group" })
        .messages.map((m) => m.messageId),
    ).toEqual(["300"]);
    await store.conversation({
      accountId: "account-a",
      chatId: "101",
      chatType: "group",
      name: "Known",
      memberCount: 5,
      memberIds: ["500"],
      membersComplete: true,
    });
    await ingest(store, message({ messageId: "302", chatId: "101", atUserIds: [], atMe: false }));
    expect(
      store
        .messages({ op: "messages", accountId: "account-a", filter: "watched_group" })
        .messages.map((m) => m.messageId),
    ).toEqual(["300"]);
  });
  it("includes configured @all sender or small group without guessing unknown metadata", async () => {
    const { store } = await setup();
    await store.configure({
      accountId: "account-a",
      enabled: true,
      mentionAllRule: { senderIds: ["200"], maxMemberCount: 5 },
    });
    await ingest(store, message({ atUserIds: ["all"], atMe: false }));
    await ingest(
      store,
      message({ messageId: "301", fromId: "201", atUserIds: ["all"], atMe: false }),
    );
    await store.conversation({
      accountId: "account-a",
      chatId: "101",
      chatType: "group",
      name: "Small",
      memberCount: 4,
      memberIds: ["200", "201", "202", "203"],
      membersComplete: true,
    });
    await ingest(
      store,
      message({ messageId: "302", chatId: "101", fromId: "201", atUserIds: ["all"], atMe: false }),
    );
    expect(
      store
        .messages({ op: "messages", accountId: "account-a", filter: "mention" })
        .messages.map((m) => m.messageId)
        .sort(),
    ).toEqual(["300", "302"]);
  });
  it("deduplicates overlapping categories into one matter with original content", async () => {
    const { store } = await setup();
    await ingest(store);
    await ingest(store);
    const result = store.messages({ op: "messages", accountId: "account-a", filter: "all" });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({
      accountId: "account-a",
      messageId: "300",
      content: "Original message",
      raw: { type: 2, fromType: 1 },
      categories: ["mention", "watched_group", "watched_user"],
      completed: false,
    });
    expect(result.counts).toMatchObject({ all: 1, mention: 1, watched_group: 1, watched_user: 1 });
  });

  it("keeps own outbound and uncategorized messages out of matters while retaining them for the assistant", async () => {
    const { store } = await setup();
    await ingest(store, message({ fromId: "400", chatType: 1 }));
    await ingest(
      store,
      message({ messageId: "301", chatId: "101", fromId: "201", atMe: false, atUserIds: [] }),
    );
    expect(
      store.messages({ op: "messages", accountId: "account-a", filter: "all" }).messages,
    ).toHaveLength(0);
    const result = store.messages({ op: "messages", accountId: "account-a", filter: "messages" });
    expect(new Set(result.messages.map((entry) => entry.messageId))).toEqual(
      new Set(["300", "301"]),
    );
    expect(result.messages.find((entry) => entry.messageId === "300")).toMatchObject({
      outbound: true,
      categories: [],
    });
    expect(result.messages.find((entry) => entry.messageId === "301")).toMatchObject({
      categories: [],
    });
  });

  it("preserves explicit completion across edits, replay, and process restart", async () => {
    const { home, store } = await setup();
    await ingest(store);
    await store.complete("account-a", ["300"], true);
    await ingest(store, message({ content: "Edited source" }));
    const reopened = new LarkWorkbenchStore(home);
    await reopened.initialize();
    await ingest(reopened, message({ content: "Edited source" }));
    await ingest(reopened, message({ messageId: "301" }));
    const result = reopened.messages({
      op: "messages",
      accountId: "account-a",
      filter: "messages",
    });
    expect(result.messages.find((entry) => entry.messageId === "300")).toMatchObject({
      content: "Edited source",
      completed: true,
    });
    expect(result.messages.find((entry) => entry.messageId === "301")?.completed).toBe(false);
    expect(result.counts.all).toBe(1);
  });

  it("upgrades placeholder system message text without marking the source edited", async () => {
    const { store } = await setup();
    await ingest(store, message({ type: 6, content: "[系统消息]" }));
    await ingest(store, message({ type: 6, content: "田尧 invited 胡志金 to the group." }));
    const stored = store
      .messages({ op: "messages", accountId: "account-a", filter: "messages" })
      .messages.find((entry) => entry.messageId === "300");
    expect(stored).toMatchObject({
      content: "田尧 invited 胡志金 to the group.",
      edited: false,
    });
  });

  it("isolates identical source message IDs and completion by account", async () => {
    const { store } = await setup();
    await store.configure({ accountId: "account-b", enabled: true });
    await ingest(store);
    await ingest(store, message({ chatType: 1 }), "account-b");
    await store.complete("account-a", ["300"], true);
    const result = store.messages({ op: "messages", accountId: "account-b", filter: "all" });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({ accountId: "account-b", completed: false });
  });

  it("recognizes structured meeting sources but not generic meeting words", async () => {
    const { store } = await setup();
    await ingest(store, message({ content: "We should schedule a meeting about the minutes." }));
    expect(
      store.messages({ op: "messages", accountId: "account-a", filter: "meeting" }).messages,
    ).toHaveLength(0);
    await ingest(
      store,
      message({
        messageId: "301",
        type: 14,
        raw: {
          meeting: { kind: "invite", meetingId: "500", title: "Review", startTime: 1760000000000 },
        },
      }),
    );
    expect(
      store.messages({ op: "messages", accountId: "account-a", filter: "meeting" }).messages,
    ).toEqual([
      expect.objectContaining({
        messageId: "301",
        meeting: expect.objectContaining({ meetingId: "500" }),
      }),
    ]);
  });

  it("does not rewrite the snapshot when replaying unchanged messages or conversations", async () => {
    const { store } = await setup();
    const conversation = {
      accountId: "account-a",
      chatId: "100",
      chatType: "group" as const,
      name: "100",
    };
    await store.conversation(conversation);
    const input = message();
    await ingest(store, input);
    const mainInode = (await stat(store.filePath)).ino;
    const journalSize = (await stat(journalPath(store))).size;

    await ingest(store, input);
    expect((await stat(store.filePath)).ino).toBe(mainInode);
    expect((await stat(journalPath(store))).size).toBe(journalSize);

    await store.conversation(conversation);
    expect((await stat(store.filePath)).ino).toBe(mainInode);

    await ingest(store, message({ messageId: "301" }));
    expect((await stat(store.filePath)).ino).toBe(mainInode);
    expect((await stat(journalPath(store))).size).toBeGreaterThan(journalSize);
  });

  it("does not rewrite replayed history messages after reopening the snapshot", async () => {
    const { home, store } = await setup();
    await store.conversation({
      accountId: "account-a",
      chatId: "100",
      chatType: "group",
      name: "100",
    });
    const input = message();
    await ingest(store, input);

    const reopened = new LarkWorkbenchStore(home);
    await reopened.initialize();
    const before = (await stat(reopened.filePath)).ino;
    const journalSize = (await stat(journalPath(store))).size;
    await ingest(reopened, input);
    expect((await stat(reopened.filePath)).ino).toBe(before);
    expect((await stat(journalPath(store))).size).toBe(journalSize);
  });

  it("persists private atomic snapshots without account credentials", async () => {
    const { home, store } = await setup();
    await Promise.all([ingest(store), ingest(store, message({ messageId: "301" }))]);
    const snapshot = JSON.parse(await readFile(store.filePath, "utf8"));
    expect(snapshot.messages).toEqual([]);
    expect(snapshot).not.toHaveProperty("credentials");
    expect((await stat(store.filePath)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(store.filePath))).mode & 0o777).toBe(0o700);
    expect((await stat(journalPath(store))).mode & 0o777).toBe(0o600);
    const reopened = new LarkWorkbenchStore(home);
    await reopened.initialize();
    expect(
      reopened.messages({ op: "messages", accountId: "account-a", filter: "messages" }).messages,
    ).toHaveLength(2);
  });

  it("drops oversized source payloads but keeps content, metadata and categories", async () => {
    const { home, store } = await setup();
    await ingest(
      store,
      message({
        content: "告警正文",
        raw: {
          type: 14,
          fromType: 1,
          status: 1,
          senderChatterType: 1,
          senderName: "值班机器人",
          cardId: "card-1",
          content: { richText: "x".repeat(100_000) },
        },
      }),
    );
    const reopened = new LarkWorkbenchStore(home);
    await reopened.initialize();
    const stored = reopened.messages({
      op: "messages",
      accountId: "account-a",
      filter: "messages",
    }).messages[0];
    expect(stored.raw).toEqual({
      type: 14,
      fromType: 1,
      status: 1,
      senderChatterType: 1,
      senderName: "值班机器人",
      cardId: "card-1",
    });
    expect(stored.content).toBe("告警正文");
    expect(stored.categories).toEqual(["mention", "watched_group", "watched_user"]);
  });

  it("migrates and compacts legacy snapshots and resets interrupted syncs on startup", async () => {
    const { home, store } = await setup();
    await ingest(store, message());
    const journal = (await readFile(journalPath(store), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const snapshot = JSON.parse(await readFile(store.filePath, "utf8"));
    snapshot.messages = [
      {
        ...journal[0],
        raw: { ...journal[0].raw, content: { richText: "x".repeat(100_000) } },
      },
    ];
    snapshot.sync = [
      {
        accountId: "account-a",
        state: "syncing",
        coverage: "seven_days",
        updatedAt: "2026-12-19T07:00:00.000Z",
        error: null,
      },
    ];
    await rm(journalPath(store), { force: true });
    await writeFile(store.filePath, JSON.stringify(snapshot));
    const reopened = new LarkWorkbenchStore(home);
    await reopened.initialize();
    const saved = JSON.parse(await readFile(store.filePath, "utf8"));
    expect(saved.messages).toEqual([]);
    expect(saved.sync[0]).toMatchObject({
      state: "error",
      error: "上次同步中断，请重新同步。",
    });
    const stored = reopened.messages({
      op: "messages",
      accountId: "account-a",
      filter: "messages",
    }).messages[0];
    expect(stored.raw).toEqual({ type: 2, fromType: 1 });
    const reloaded = new LarkWorkbenchStore(home);
    await reloaded.initialize();
    expect(
      reloaded.messages({ op: "messages", accountId: "account-a", filter: "messages" }).messages,
    ).toHaveLength(1);
  });

  it("persists a whole ingest batch with one atomic snapshot write", async () => {
    const { store } = await setup();
    const write = privateFiles.writePrivateFileAtomic;
    const spy = vi
      .spyOn(privateFiles, "writePrivateFileAtomic")
      .mockImplementation((target, data) => write(target, data));
    const first = message({ messageId: "batch-1" });
    const second = message({ messageId: "batch-2" });
    const stored = await store.ingestBatch([
      {
        conversation: {
          accountId: "account-a",
          chatId: "100",
          chatType: "group",
          name: "Batch",
        },
        input: {
          accountId: "account-a",
          accountVersion: 1,
          userId: "400",
          message: first,
          source: "history",
        },
      },
      {
        input: {
          accountId: "account-a",
          accountVersion: 1,
          userId: "400",
          message: second,
          source: "history",
        },
      },
    ]);
    expect(stored.map((entry) => entry?.messageId)).toEqual(["batch-1", "batch-2"]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await readFile(journalPath(store), "utf8")).trim().split("\n")).toHaveLength(2);
    expect(
      store.messages({ op: "messages", accountId: "account-a", filter: "messages" }).messages,
    ).toHaveLength(2);
  });
  it("aggregates multiple messages into one persisted matter and counts matters instead of raw messages", async () => {
    const { home, store } = await setup();
    const base = 1_760_000_000_000;
    await ingest(store, message({ messageId: "300", content: "请处理报销", createTime: base }));
    await ingest(
      store,
      message({
        messageId: "301",
        content: "补充发票信息",
        createTime: base + 60_000,
        categories: ["mention"],
        atUserIds: ["400"],
        raw: { type: 2, fromType: 1, content: { text: "补充发票信息" } },
      }),
    );
    const result = store.matters({ op: "matters", accountId: "account-a" });
    expect(result.matters).toEqual([
      expect.objectContaining({
        chatId: "100",
        messageIds: ["300", "301"],
        messageCount: 2,
        preview: "补充发票信息",
      }),
    ]);
    expect(result.counts).toMatchObject({ all: 1, messages: 2, mention: 1, completed: 0 });
    const reopened = new LarkWorkbenchStore(home);
    await reopened.initialize();
    expect(reopened.matters({ op: "matters", accountId: "account-a" }).matters[0]).toMatchObject({
      messageIds: ["300", "301"],
    });
    expect(reopened.matters({ op: "matters", accountId: "account-a" }).matters).toHaveLength(1);
  });
  it("searches linked messages and returns associated messages for a matter", async () => {
    const { store } = await setup();
    const base = 1_760_000_000_000;
    await ingest(store, message({ messageId: "300", content: "第一封邮件", createTime: base }));
    await ingest(
      store,
      message({ messageId: "301", content: "包含关键字 报销明细", createTime: base + 1_000 }),
    );
    await ingest(
      store,
      message({ messageId: "302", chatId: "101", content: "其他会话", createTime: base + 500 }),
    );
    const result = store.matters({
      op: "matters",
      accountId: "account-a",
      search: "报销明细",
    });
    expect(result.matters).toHaveLength(1);
    expect(result.matters[0].messageIds).toEqual(["300", "301"]);
    const linked = store.messages({
      op: "messages",
      accountId: "account-a",
      filter: "messages",
      messageIds: result.matters[0].messageIds,
    });
    expect(linked.messages.map((m) => m.messageId).sort()).toEqual(["300", "301"]);
  });
  it("completes and restores every message linked to a matter and syncs manual message completion", async () => {
    const { store } = await setup();
    const base = 1_760_000_000_000;
    await ingest(store, message({ messageId: "300", createTime: base }));
    await ingest(store, message({ messageId: "301", createTime: base + 1_000 }));
    const matter = store.matters({ op: "matters", accountId: "account-a" }).matters[0];
    await store.completeMatter("account-a", [matter.id], true);
    expect(
      store.matters({ op: "matters", accountId: "account-a", completed: true }).matters,
    ).toHaveLength(1);
    expect(
      store
        .messages({ op: "messages", accountId: "account-a", filter: "messages" })
        .messages.every((m) => m.completed),
    ).toBe(true);
    await store.completeMatter("account-a", [matter.id], false);
    expect(store.matters({ op: "matters", accountId: "account-a" }).counts.completed).toBe(0);
    await store.complete("account-a", ["300"], true);
    expect(store.matters({ op: "matters", accountId: "account-a" }).matters[0].completed).toBe(
      false,
    );
    await store.complete("account-a", ["301"], true);
    expect(
      store.matters({ op: "matters", accountId: "account-a", completed: true }).matters,
    ).toHaveLength(1);
  });
  it("backfills matters for snapshots saved before matters existed", async () => {
    const { home } = await setup();
    const file = path.join(home, "channels", "lark-workbench.json");
    const existing = JSON.parse(await readFile(file, "utf8"));
    delete existing.matters;
    existing.messages = [
      {
        id: "legacy",
        accountId: "account-a",
        accountVersion: 1,
        messageId: "legacy",
        chatId: "100",
        chatType: "group",
        senderId: "200",
        content: "旧消息",
        createTime: 1_000,
        outbound: false,
        source: "history",
        categories: ["mention"],
        completed: false,
      },
    ];
    await writeFile(file, JSON.stringify(existing));
    const store = new LarkWorkbenchStore(home);
    await store.initialize();
    const result = store.matters({ op: "matters", accountId: "account-a" });
    expect(result.matters).toHaveLength(1);
    expect(result.matters[0]).toMatchObject({
      messageIds: ["legacy"],
      messageCount: 1,
      preview: "旧消息",
    });
  });
  it("persists AI summaries, sub-matters and guarded revisions", async () => {
    const { home, store } = await setup();
    await ingest(store);
    const matter = store.matters({ op: "matters", accountId: "account-a" }).matters[0]!;
    expect(matter.summaryStatus).toBe("pending");
    expect(matter.summaryRevision).toBe(1);
    const applied = await store.updateMatterSummary({
      accountId: "account-a",
      chatId: matter.chatId,
      expectedRevision: 1,
      patch: {
        summary: "需要处理报销",
        summaryStatus: "ready",
        summaryError: null,
        summaryUpdatedAt: "2026-12-19T02:00:00.000Z",
        summarySourceMessageIds: ["300"],
        summaryContextDigests: { "300": "digest" },
        subMatters: [
          {
            id: "sub-1",
            title: "准备发票",
            summary: "周五前提交发票",
            status: "open",
            messageIds: ["300"],
            updatedAt: "2026-12-19T02:00:00.000Z",
          },
        ],
      },
    });
    expect(applied).toBe(true);
    expect(
      await store.updateMatterSummary({
        accountId: "account-a",
        chatId: matter.chatId,
        expectedRevision: 0,
        patch: { summary: "过期结果" },
      }),
    ).toBe(false);
    expect(
      store.matters({ op: "matters", accountId: "account-a", search: "准备发票" }).matters,
    ).toHaveLength(1);
    const reopened = new LarkWorkbenchStore(home);
    await reopened.initialize();
    const persisted = reopened.matters({ op: "matters", accountId: "account-a" }).matters[0]!;
    expect(persisted).toMatchObject({
      summary: "需要处理报销",
      summaryStatus: "ready",
      summaryUpdatedAt: "2026-12-19T02:00:00.000Z",
      summarySourceMessageIds: ["300"],
      summaryRevision: 1,
    });
    expect(persisted.subMatters).toHaveLength(1);
  });
  it("reopens a completed chat matter when a new inbound message updates it", async () => {
    const { store } = await setup();
    await ingest(store);
    const matter = store.matters({ op: "matters", accountId: "account-a" }).matters[0]!;
    await store.completeMatter("account-a", [matter.id], true);
    await ingest(
      store,
      message({
        messageId: "301",
        content: "新的 @ 消息",
        createTime: 1760000005000,
        atMe: true,
      }),
    );
    const updated = store.matters({ op: "matters", accountId: "account-a" }).matters[0]!;
    expect(updated.id).toBe(matter.id);
    expect(updated.completed).toBe(false);
    expect(updated.messageIds).toEqual(["300", "301"]);
    expect(updated.summaryStatus).toBe("pending");
    expect(updated.summaryRevision).toBe(2);
  });
  it("分组展示会议事项、无事项标记与自动完成设置", async () => {
    const { home, store } = await setup();
    const now = Date.now();
    await ingest(
      store,
      message({
        messageId: "invite",
        raw: {
          type: 2,
          fromType: 1,
          meeting: {
            kind: "invite",
            meetingId: "meeting-1",
            title: "年度复盘",
            startTime: now + 3600_000,
          },
        },
      }),
    );
    await ingest(
      store,
      message({
        messageId: "minutes",
        raw: {
          type: 2,
          fromType: 1,
          meeting: {
            kind: "minutes",
            title: "周会纪要",
            url: "https://foo.feishu.cn/minutes/min-1",
            startTime: now - 7200_000,
            endTime: now - 3600_000,
          },
        },
        chatId: "101",
      }),
    );
    const matter = store.matterByChat("account-a", "100")!;
    await store.updateMatterSummary({
      accountId: "account-a",
      chatId: "100",
      patch: {
        summary: "暂无需处理的事项",
        summaryStatus: "ready",
        summaryUpdatedAt: "2026-12-19T03:00:00.000Z",
        subMatters: [],
      },
    });
    let result = store.meetings({ op: "meetings", accountId: "account-a" });
    expect(result.meetings.map((meeting) => [meeting.title, meeting.status])).toEqual([
      ["年度复盘", "upcoming"],
      ["周会纪要", "completed"],
    ]);
    expect(result.meetings[0]).toMatchObject({
      matterId: matter.id,
      noMatters: true,
      completed: false,
      autoCompleted: false,
    });
    expect(result.meetings[1]).toMatchObject({
      hasMinutes: true,
      minutesUrl: "https://foo.feishu.cn/minutes/min-1",
      noMatters: false,
      completed: false,
    });
    expect(result.counts.meeting).toBe(2);
    await store.configure({ accountId: "account-a", autoCompleteEmptyMeetings: true });
    result = store.meetings({ op: "meetings", accountId: "account-a" });
    expect(result.meetings[0]).toMatchObject({
      noMatters: true,
      completed: true,
      completedAt: "2026-12-19T03:00:00.000Z",
      autoCompleted: true,
    });
    expect(result.meetings[1].completed).toBe(false);
    expect(result.counts.meeting).toBe(1);
    await store.completeMeeting("account-a", [result.meetings[0]!.id], false);
    const reopened = new LarkWorkbenchStore(home);
    await reopened.initialize();
    result = reopened.meetings({ op: "meetings", accountId: "account-a" });
    expect(result.meetings[0]).toMatchObject({ completed: false, autoCompleted: false });
    expect(
      reopened.meetings({ op: "meetings", accountId: "account-a", search: "周会纪要" }).meetings,
    ).toHaveLength(1);
    expect(
      reopened.meetings({ op: "meetings", accountId: "account-a", status: "upcoming" }).meetings,
    ).toHaveLength(1);
  });
  it("migrates legacy split matters into one chat-level matter", async () => {
    const { home, store } = await setup();
    await ingest(store, message({ messageId: "300", createTime: 1760000000000 }));
    await ingest(
      store,
      message({ messageId: "301", createTime: 1760000000000 + 3 * 60 * 60_000, threadId: "t1" }),
    );
    const file = path.join(home, "channels", "lark-workbench.json");
    const snapshot = JSON.parse(await readFile(file, "utf8"));
    delete snapshot.mattersVersion;
    snapshot.matters = snapshot.matters.map((matter: Record<string, unknown>) => ({
      ...matter,
      id: `legacy-${String(matter.id)}`,
      threadId: "legacy",
      completed: true,
      summary: undefined,
      summaryStatus: undefined,
      summaryError: undefined,
      summaryUpdatedAt: undefined,
      summarySourceMessageIds: undefined,
      summaryContextDigests: undefined,
      summaryRevision: undefined,
      sourceDigest: undefined,
      subMatters: undefined,
    }));
    await writeFile(file, JSON.stringify(snapshot));
    const migrated = new LarkWorkbenchStore(home);
    await migrated.initialize();
    const result = migrated.matters({ op: "matters", accountId: "account-a" });
    expect(result.matters).toHaveLength(1);
    expect(result.matters[0]).toMatchObject({
      chatId: "100",
      messageIds: ["300", "301"],
      completed: true,
    });
  });
  it("persists per-matter routing settings across message updates and restarts", async () => {
    const { home, store } = await setup();
    await ingest(store);
    const matter = store.matters({ op: "matters", accountId: "account-a" }).matters[0]!;
    await store.updateMatterSettings("account-a", matter.id, {
      projectId: "matter-ai-project",
      model: "matter-ai-model",
      summaryProjectId: "matter-summary-project",
      summaryModel: "matter-summary-model",
    });
    await ingest(
      store,
      message({ messageId: "301", content: "更新后的消息", createTime: 1760000005000 }),
    );
    const updated = store.matters({ op: "matters", accountId: "account-a" }).matters[0]!;
    expect(updated.settings).toEqual({
      projectId: "matter-ai-project",
      model: "matter-ai-model",
      summaryProjectId: "matter-summary-project",
      summaryModel: "matter-summary-model",
    });
    const reopened = new LarkWorkbenchStore(home);
    await reopened.initialize();
    expect(reopened.matter("account-a", matter.id)?.settings).toEqual(updated.settings);
  });
  it("retains unmatched messages by default without changing matter rules", async () => {
    const { store } = await setup();
    const unmatched = (messageId: string, chatId: string) =>
      message({
        messageId,
        chatId,
        fromId: "203",
        atMe: false,
        atUserIds: [],
        raw: { type: 2, fromType: 1 },
      });
    await ingest(store, unmatched("401", "102"));
    const listMessages = () =>
      store.messages({ op: "messages", accountId: "account-a", filter: "messages" }).messages;
    expect(listMessages().map((entry) => entry.messageId)).toEqual(["401"]);
    expect(listMessages()[0]!.categories).toEqual([]);
    expect(store.matterByChat("account-a", "102")).toBeUndefined();
    expect(store.matters({ op: "matters", accountId: "account-a" }).matters).toHaveLength(0);

    await store.configure({ accountId: "account-a", ignoredChatIds: ["103"] });
    await ingest(store, unmatched("402", "103"));
    await store.configure({ accountId: "account-a", blockedChatIds: ["104"] });
    await ingest(store, unmatched("403", "104"));
    expect(listMessages().map((entry) => entry.messageId)).toEqual(["401"]);

    await store.configure({
      accountId: "account-a",
      assistantEnabled: false,
      ignoredChatIds: [],
      blockedChatIds: [],
    });
    await ingest(store, unmatched("404", "105"));
    expect(new Set(listMessages().map((entry) => entry.messageId))).toEqual(
      new Set(["401", "404"]),
    );
  });
  it("persists assistant digests across restart", async () => {
    const { home, store } = await setup();
    const digest = {
      accountId: "account-a",
      generatedAt: "2026-12-20T00:00:00.000Z",
      summary: "需要回复小王",
      items: [
        {
          id: "assistant-item-1",
          title: "确认发布",
          detail: "回复小王",
          sourceMessageIds: ["300"],
          sourceMatterIds: [],
        },
      ],
      sourceMessageCount: 1,
      truncated: false,
    };
    await store.saveAssistantDigest(digest);
    expect(store.assistantDigest("account-a")).toEqual(digest);
    const reopened = new LarkWorkbenchStore(home);
    await reopened.initialize();
    expect(reopened.assistantDigest("account-a")).toEqual(digest);
    const updated = { ...digest, summary: "新整理结果", generatedAt: "2026-12-20T01:00:00.000Z" };
    await reopened.saveAssistantDigest(updated);
    expect(reopened.assistantDigest("account-a")).toEqual(updated);
  });
});
