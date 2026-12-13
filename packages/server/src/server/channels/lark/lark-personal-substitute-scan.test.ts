import { expect, it, vi } from "vitest";
import { LarkSubstituteModeSchema } from "@getpaseo/protocol/messages";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import { scanPersonalSubstitute } from "./lark-personal-substitute-scan.js";

const mode = (extra = {}) =>
  LarkSubstituteModeSchema.parse({
    id: "mode",
    name: "mode",
    enabled: true,
    botId: "",
    disclosure: {},
    readIdentity: { type: "user", accountId: "account" },
    privateScan: {
      enabled: true,
      intervalMinutes: 30,
      lookbackMinutes: 360,
      excludeRecentMinutes: 350,
    },
    groupScan: {
      enabled: false,
      intervalMinutes: 30,
      lookbackMinutes: 360,
      excludeRecentMinutes: 350,
    },
    audienceAllowTree: {
      id: "all",
      type: "leaf",
      scope: "conversation",
      rule: { id: "all", type: "all" },
    },
    target: { kind: "workspace", provider: "claude", cwd: "/tmp", workspaceId: null },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...extra,
  });
const chat = (id: string, type = 1) => ({
  id,
  type,
  name: "peer",
  updateTime: 1,
  lastMessagePosition: 10,
});
const msg = (id: string, time: number, sender = "peer"): LarkIncomingMessage => ({
  messageId: id,
  chatId: "10",
  chatType: 1,
  fromId: sender,
  type: 4,
  content: "question",
  createTime: time,
  position: 10,
  rootId: "root",
  threadId: "root",
  parentId: "",
  cid: "",
  atUserIds: [],
  atMe: false,
  raw: {},
});
const run = (client: unknown, extra = {}, overrides = {}) =>
  scanPersonalSubstitute({
    mode: mode(extra),
    client: client as LarkProtocolClientLike,
    now: 1800000000000,
    ownerId: "owner",
    current: () => true,
    excludes: () => false,
    admit: vi.fn(),
    ...overrides,
  });

it("reads a private chat once through now, preserves owner replies, and never looks up a topic", async () => {
  const now = 1800000000000;
  const recentHistory = vi
    .fn()
    .mockResolvedValue([msg("q", now - 355 * 60000), msg("r", now - 30000, "owner")]);
  const threadHistory = vi.fn().mockRejectedValue(new Error("话题详情未读取成功"));
  const admit = vi.fn();
  await run(
    { listChats: vi.fn().mockResolvedValue([chat("10")]), recentHistory, threadHistory },
    {},
    { admit },
  );
  expect(recentHistory).toHaveBeenCalledTimes(1);
  expect(threadHistory).not.toHaveBeenCalled();
  expect(admit).not.toHaveBeenCalled();
});

it("skips unrelated private contacts and disabled groups before reading histories", async () => {
  const listChats = vi
    .fn()
    .mockResolvedValue([chat("10"), { ...chat("11"), counterpartId: "other" }, chat("12", 2)]);
  const recentHistory = vi.fn().mockResolvedValue([]);
  await run(
    { listChats, recentHistory },
    {
      audienceAllowTree: {
        id: "peer",
        type: "leaf",
        scope: "user",
        rule: { id: "peer", type: "user_open_id", openId: "peer" },
      },
    },
  );
  expect(recentHistory.mock.calls.map(([id]) => id)).toEqual(["10"]);
  expect(listChats.mock.calls[0]![0]).toEqual({
    startTime: new Date(1800000000000 - 360 * 60000).toISOString(),
  });
});

it("looks up a finite chat whitelist without scanning the full feed", async () => {
  const listChats = vi.fn().mockRejectedValue(new Error("full directory forbidden"));
  const lookup = vi
    .fn()
    .mockResolvedValue({ chats: new Map([["10", chat("10", 2)]]), chatters: new Map() });
  await run(
    { listChats, lookup, recentHistory: vi.fn().mockResolvedValue([]) },
    {
      groupScan: {
        enabled: true,
        intervalMinutes: 30,
        lookbackMinutes: 360,
        excludeRecentMinutes: 350,
      },
      audienceAllowTree: {
        id: "group",
        type: "leaf",
        scope: "conversation",
        rule: { id: "group", type: "group", chatId: "10", groupId: null },
      },
    },
  );
  expect(listChats).not.toHaveBeenCalled();
  expect(lookup.mock.calls[0]![0]).toEqual(["10"]);
});

it("stops admission after cancellation even if a legacy history call finishes late", async () => {
  const controller = new AbortController();
  const admit = vi.fn();
  await expect(
    run(
      {
        listChats: vi.fn().mockResolvedValue([chat("10")]),
        recentHistory: async () => {
          controller.abort(new Error("cancelled"));
          return [msg("q", 1800000000000 - 355 * 60000)];
        },
      },
      {},
      { signal: controller.signal, admit },
    ),
  ).rejects.toThrow("cancelled");
  expect(admit).not.toHaveBeenCalled();
});

it("uses one fixed window and reports completed chats while limiting request concurrency", async () => {
  let active = 0,
    peak = 0;
  const progress = vi.fn();
  await run(
    {
      listChats: vi
        .fn()
        .mockResolvedValue(Array.from({ length: 9 }, (_, i) => chat(String(10 + i)))),
      recentHistory: async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 1));
        active--;
        return [];
      },
    },
    {},
    { progress },
  );
  expect(peak).toBeLessThanOrEqual(3);
  expect(progress).toHaveBeenLastCalledWith({ stage: "messages", processed: 9, total: 9 });
});

it("does not truncate a busy private window at the context-history limit", async () => {
  const admit = vi.fn();
  const now = 1800000000000;
  const recentHistory = vi
    .fn()
    .mockResolvedValue([
      ...Array.from({ length: 600 }, (_, i) => msg(String(i), now - 355 * 60000)),
      msg("too-old", now - 361 * 60000),
      msg("too-new", now - 349 * 60000),
    ]);
  await run({ listChats: vi.fn().mockResolvedValue([chat("10")]), recentHistory }, {}, { admit });
  expect(admit).toHaveBeenCalledTimes(600);
});

it("aborts sibling history reads when one chat fails and stops admitting tasks", async () => {
  const admit = vi.fn();
  let started = 0;
  const recentHistory = vi.fn(async (_id: string, _since: number, signal?: AbortSignal) => {
    started++;
    if (started === 1) throw new Error("history failed");
    return new Promise<ReturnType<typeof msg>[]>((resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  await expect(
    run(
      { listChats: vi.fn().mockResolvedValue([chat("10"), chat("11"), chat("12")]), recentHistory },
      {},
      { admit },
    ),
  ).rejects.toThrow("history failed");
  expect(admit).not.toHaveBeenCalled();
}, 1000);
