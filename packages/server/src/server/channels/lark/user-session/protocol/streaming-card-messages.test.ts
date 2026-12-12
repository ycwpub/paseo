import { afterEach, expect, it, vi } from "vitest";
import { LarkStreamingCardMessages } from "./streaming-card-messages.js";
import type { LarkIncomingMessage } from "./proto.js";

afterEach(() => vi.useRealTimers());

const card = (content = "...", streaming = true): LarkIncomingMessage => ({
  messageId: "1",
  chatId: "10",
  chatType: 2,
  fromId: "2",
  type: 14,
  content,
  raw: { cardStreaming: streaming },
  position: 1,
  createTime: 1,
  rootId: "",
  parentId: "",
  threadId: "",
  cid: "",
  atMe: false,
  atUserIds: [],
});

it("keeps a failed poll for retry and publishes a final snapshot only once", async () => {
  vi.useFakeTimers();
  const publish = vi.fn().mockResolvedValue(true);
  const enrich = vi
    .fn()
    .mockRejectedValueOnce(new Error("temporary failure"))
    .mockImplementation(async (messages: LarkIncomingMessage[]) => {
      for (const message of messages) {
        message.content = "final";
        message.raw.cardStreaming = false;
      }
    });
  const queue = new LarkStreamingCardMessages(enrich);
  await queue.accept(card(), publish);
  await queue.accept(card("newer draft"), publish);
  await vi.advanceTimersByTimeAsync(2000);
  expect(publish).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2000);
  expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: "final" }));
  await vi.advanceTimersByTimeAsync(10000);
  expect(enrich).toHaveBeenCalledTimes(2);
  queue.stop();
});

it.each(["final push", "stop", "restart"])(
  "does not publish a stale poll after %s",
  async (action) => {
    vi.useFakeTimers();
    let resolve!: () => void;
    const enrich = vi.fn(async (messages: LarkIncomingMessage[]) => {
      await new Promise<void>((done) => {
        resolve = done;
      });
      messages[0]!.content = "obsolete final";
      messages[0]!.raw.cardStreaming = false;
    });
    const publish = vi.fn().mockResolvedValue(true);
    const queue = new LarkStreamingCardMessages(enrich);
    await queue.accept(card(), publish);
    await vi.advanceTimersByTimeAsync(2000);
    expect(enrich).toHaveBeenCalledTimes(1);
    if (action === "final push") await queue.accept(card("latest final", false), publish);
    else {
      queue.stop();
      if (action === "restart") {
        queue.start();
        await queue.accept(card("new stream"), publish);
      }
    }
    resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(publish.mock.calls.map(([message]) => message.content)).toEqual(
      action === "final push" ? ["latest final"] : [],
    );
    queue.stop();
  },
);

it("ignores an old poll when a newer streaming snapshot arrives", async () => {
  vi.useFakeTimers();
  let resolve!: () => void;
  const queue = new LarkStreamingCardMessages(async (messages) => {
    await new Promise<void>((done) => {
      resolve = done;
    });
    messages[0]!.raw.cardStreaming = false;
  });
  const publish = vi.fn().mockResolvedValue(true);
  await queue.accept(card(), publish);
  await vi.advanceTimersByTimeAsync(2000);
  await queue.accept(card("new draft"), publish);
  resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(publish).not.toHaveBeenCalled();
  queue.stop();
});
