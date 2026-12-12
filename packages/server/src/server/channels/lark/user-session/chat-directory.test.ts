import { afterEach, expect, it, vi } from "vitest";
import { LarkChatDirectory } from "./chat-directory.js";
import type { LarkChatDirectoryOptions } from "./protocol/client.js";

const directory = new LarkChatDirectory();
afterEach(() => {
  directory.stop();
  vi.useRealTimers();
});
function pending(options: LarkChatDirectoryOptions) {
  const signal = options.signal!;
  return new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
  );
}
it("rejects changing a group-only query into a full directory while polling", () => {
  const query = directory.start("one", { groupsOnly: true }, pending);
  const id = query.chatQuery!.queryId!;
  expect(() => directory.read("one", id, {})).toThrow(/范围/);
  expect(directory.read("one", id, { groupsOnly: true }).chatQuery).toMatchObject({
    groupsOnly: true,
  });
});
it("rejects a different account or time range without exposing another query", () => {
  const range = { startTime: "2026-12-01T00:00:00Z" };
  const query = directory.start("one", range, pending);
  const id = query.chatQuery!.queryId!;
  expect(() => directory.read("two", id, range)).toThrow(/结束或取消/);
  expect(() => directory.read("one", id, {})).toThrow(/时间范围/);
  expect(directory.read("one", id, range).chatQuery!.complete).toBe(false);
});
it("replaces previous account work when a new query starts", () => {
  let oldSignal!: AbortSignal;
  const first = directory.start("one", {}, (options) => {
    oldSignal = options.signal!;
    return pending(options);
  });
  const next = directory.start("one", {}, pending);
  expect(oldSignal.aborted).toBe(true);
  expect(next.chatQuery!.queryId).not.toBe(first.chatQuery!.queryId);
  expect(() => directory.read("one", first.chatQuery!.queryId!, {})).toThrow(/结束或取消/);
});
it("returns complete data only after loading succeeds and releases the query", async () => {
  const query = directory.start("one", {}, async () => ({
    chats: [],
    chatQuery: { complete: true, missingTimeCount: 0 },
  }));
  expect(query.chats).toBeUndefined();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const id = query.chatQuery!.queryId!;
  expect(directory.read("one", id, {})).toMatchObject({ chats: [], chatQuery: { complete: true } });
  expect(() => directory.read("one", id, {})).toThrow(/结束或取消/);
});
it("reports loading failure without returning an empty successful directory", async () => {
  const query = directory.start("one", {}, async () => {
    throw new Error("详情失败");
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(() => directory.read("one", query.chatQuery!.queryId!, {})).toThrow("详情失败");
});
it("aborts an abandoned query after sixty seconds without polling", async () => {
  vi.useFakeTimers();
  let signal!: AbortSignal;
  const query = directory.start("one", {}, (options) => {
    signal = options.signal!;
    return pending(options);
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(signal.aborted).toBe(true);
  expect(() => directory.read("one", query.chatQuery!.queryId!, {})).toThrow(/结束或取消/);
});
it("keeps polling work alive but enforces the fifteen minute overall deadline", async () => {
  vi.useFakeTimers();
  const query = directory.start("one", {}, pending);
  const id = query.chatQuery!.queryId!;
  for (let elapsed = 0; elapsed < 870_000; elapsed += 30_000) {
    await vi.advanceTimersByTimeAsync(30_000);
    expect(directory.read("one", id, {}).chatQuery!.complete).toBe(false);
  }
  await vi.advanceTimersByTimeAsync(30_000);
  expect(() => directory.read("one", id, {})).toThrow(/超过 15 分钟/);
});
