import { expect, it, vi } from "vitest";
import type { LarkIncomingMessage } from "./proto.js";
import { readPrivateScanHistory } from "./private-scan-history.js";

function message(position: number, fromId = "peer"): LarkIncomingMessage {
  return {
    messageId: String(position),
    chatId: "10",
    chatType: 1,
    fromId,
    type: 4,
    content: "question",
    createTime: 1800000000000 + position * 60000,
    position,
    rootId: "",
    threadId: "",
    parentId: "",
    cid: "",
    atUserIds: [],
    atMe: false,
    raw: {},
  };
}
function fixture(ownerPosition = -1) {
  const read = vi.fn(async (start: number, end: number) =>
    Array.from({ length: end - start + 1 }, (_, i) =>
      message(start + i, start + i === ownerPosition ? "owner" : "peer"),
    ),
  );
  return {
    read,
    input: {
      lastPosition: 100000,
      startMs: message(1000).createTime,
      endMs: message(1010).createTime,
      nowMs: message(100000).createTime,
      ownerId: "owner",
      read,
    },
  };
}
it("locates a historical window without walking all newer pages", async () => {
  const { read, input } = fixture();
  const result = await readPrivateScanHistory(input);
  expect(result.messages.map((m) => m.position)).toEqual(
    Array.from({ length: 11 }, (_, i) => 1000 + i),
  );
  expect(read.mock.calls.length).toBeLessThan(20);
  expect(read.mock.calls.filter(([start]) => start > 2000).length).toBeLessThan(12);
});
it("lazily finds the latest owner reply and reuses its result", async () => {
  const { read, input } = fixture(99998);
  const result = await readPrivateScanHistory(input);
  const before = read.mock.calls.length;
  expect(await result.latestOwnerReplyTime()).toBe(message(99998).createTime);
  expect(await result.latestOwnerReplyTime()).toBe(message(99998).createTime);
  expect(read.mock.calls.length - before).toBeLessThanOrEqual(1);
});
it("does not count replies beyond the fixed scan time", async () => {
  const { input } = fixture(99998);
  const result = await readPrivateScanHistory({ ...input, nowMs: message(1010).createTime });
  expect(await result.latestOwnerReplyTime()).toBeNull();
});
it.each(["empty", "unknown"])("falls back safely when the boundary page is %s", async (kind) => {
  const { input } = fixture();
  const read = vi.fn(async (start: number, end: number) => {
    if (start === 49901) return kind === "empty" ? [] : [{ ...message(start), createTime: 0 }];
    return input.read(start, end);
  });
  const result = await readPrivateScanHistory({ ...input, read });
  expect(result.messages.map((m) => m.position)).toEqual(
    Array.from({ length: 11 }, (_, i) => 1000 + i),
  );
  expect(new Set(read.mock.calls.map(([start]) => start)).size).toBe(read.mock.calls.length);
});
it("returns every message in a busy window and ignores revoked messages", async () => {
  const { input } = fixture();
  const read = async (start: number, end: number) =>
    (await input.read(start, end)).map((m) => {
      if (m.position === 1300) m.raw.status = 2;
      return m;
    });
  const result = await readPrivateScanHistory({
    ...input,
    lastPosition: 2000,
    startMs: message(1000).createTime,
    endMs: message(1600).createTime,
    read,
  });
  expect(result.messages).toHaveLength(600);
  expect(result.messages[0]?.position).toBe(1000);
  expect(result.messages.at(-1)?.position).toBe(1600);
  expect(result.messages.some((m) => m.position === 1300)).toBe(false);
});
it("handles second timestamps and ignores revoked owner replies", async () => {
  const { input } = fixture();
  const read = async (start: number, end: number) =>
    (await input.read(start, end)).map((m) => {
      m.createTime /= 1000;
      m.fromId = m.position >= 1009 ? "owner" : "peer";
      if (m.position === 1010) m.raw.status = 2;
      return m;
    });
  const result = await readPrivateScanHistory({ ...input, lastPosition: 1010, read });
  expect(result.messages).toHaveLength(10);
  expect(await result.latestOwnerReplyTime()).toBe(message(1009).createTime);
});
it("reads no positions for an empty conversation", async () => {
  const { input } = fixture();
  const result = await readPrivateScanHistory({ ...input, lastPosition: 0 });
  expect(result.messages).toEqual([]);
  expect(await result.latestOwnerReplyTime()).toBeNull();
  expect(input.read).not.toHaveBeenCalled();
});
it("propagates cancellation and reply read failures", async () => {
  const { input } = fixture();
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  await expect(readPrivateScanHistory({ ...input, signal: controller.signal })).rejects.toThrow(
    "cancelled",
  );
  const result = await readPrivateScanHistory(input);
  input.read.mockRejectedValue(new Error("reply failed"));
  await expect(result.latestOwnerReplyTime()).rejects.toThrow("reply failed");
});
