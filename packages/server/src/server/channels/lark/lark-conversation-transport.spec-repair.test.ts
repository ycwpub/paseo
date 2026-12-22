import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { LarkConversationTransport } from "./lark-conversation-transport.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkSendMessageInput, LarkTransportClientFeatures } from "./lark-transport-types.js";

const config = { appId: "app", enabled: true } as StoredLarkChannelConfig;
const target = {
  botId: "bot",
  appId: "app",
  chatId: "chat",
  deliveryId: "stream",
  sourceMessageId: "source",
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const realSetTimeout = setTimeout;
const settle = () => new Promise<void>((resolve) => realSetTimeout(resolve, 10));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function harness(overrides: LarkTransportClientFeatures) {
  const dir = mkdtempSync(path.join(tmpdir(), "b14-stream-"));
  const sent: LarkSendMessageInput[] = [];
  const adapter = {
    startEvents: async () => ({ close() {} }),
    createCard: vi.fn(async () => "card"),
    sendMessage: vi.fn(async (_config: StoredLarkChannelConfig, input: LarkSendMessageInput) => {
      sent.push(input);
      return { messageId: "message", threadId: null };
    }),
    streamCardContent: vi.fn(async () => {}),
    finalizeCard: vi.fn(async () => {}),
    patchCard: vi.fn(async () => {}),
    ...overrides,
  };
  const transport = await LarkConversationTransport.open({
    adapter,
    logger: pino({ level: "silent" }),
    receiptsPath: path.join(dir, "receipts.json"),
    resolveBindings: () => [],
    agentManager: {
      subscribe: () => () => {},
      getPendingPermissions: () => [],
      getAgent: () => null,
    } as never,
  });
  return { dir, transport, adapter, sent };
}

describe("Formal stream shutdown boundaries", () => {
  it("bounds a non-cooperative pending creation at its deadline with no fallback or revival", async () => {
    vi.useFakeTimers();
    const create = deferred<string>();
    let signal: AbortSignal | undefined;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const h = await harness({
      createCard: async (_c, _card, s) => {
        signal = s;
        markStarted();
        return create.promise;
      },
    });
    let outcome = "pending";
    const task = h.transport.startStream(target, config).then(
      () => {
        outcome = "live";
        return undefined;
      },
      () => {
        outcome = "closed";
      },
    );
    try {
      await started;
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(outcome).toBe("closed");
      expect(signal).toBeDefined();
      expect(signal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(h.sent).toHaveLength(0);
      create.resolve("late-deadline-card");
      await settle();
      await vi.advanceTimersByTimeAsync(0);
      expect(await h.transport.getReceipt(target)).toMatchObject({
        status: "pending",
        cardId: "late-deadline-card",
      });
      expect(h.sent).toHaveLength(0);
    } finally {
      create.resolve("cleanup");
      await h.transport.close();
      await task;
      vi.useRealTimers();
      rmSync(h.dir, { recursive: true, force: true });
    }
  });
  it.each(["create", "send"] as const)(
    "closes pending %s and associates late results without another send",
    async (phase) => {
      const create = deferred<string>();
      const send = deferred<{ messageId: string; threadId: null }>();
      let started = false;
      let signal: AbortSignal | undefined;
      let uuid: string | undefined;
      const h = await harness(
        phase === "create"
          ? {
              createCard: async (_config, _card, s) => {
                started = true;
                signal = s;
                return create.promise;
              },
            }
          : {
              sendMessage: async (_config, input) => {
                started = true;
                signal = input.signal;
                uuid = input.uuid;
                return send.promise;
              },
            },
      );
      const task = h.transport.startStream(target, config).then(
        () => "live",
        () => "closed",
      );
      try {
        await vi.waitFor(() => expect(started).toBe(true));
        let closed = false;
        const closing = h.transport.close().then(() => {
          closed = true;
          return undefined;
        });
        await tick();
        expect(closed).toBe(true);
        expect(await task).toBe("closed");
        expect(signal?.aborted).toBe(true);
        create.resolve("late-card");
        send.resolve({ messageId: "late-message", threadId: null });
        await tick();
        const receipt = (await h.transport.getReceipt(target))!;
        expect(receipt.deliveryId).toBe("stream");
        if (phase === "send")
          expect(receipt).toMatchObject({ uuid, messageId: "late-message", status: "sent" });
        else expect(h.sent).toHaveLength(0);
        if (phase === "create")
          expect(receipt).toMatchObject({ cardId: "late-card", status: "pending" });
        expect(h.adapter.streamCardContent).not.toHaveBeenCalled();
        expect(h.adapter.patchCard).not.toHaveBeenCalled();
        await closing;
        expect(
          JSON.parse(readFileSync(path.join(h.dir, "receipts.json"), "utf8")).receipts,
        ).toHaveLength(1);
      } finally {
        create.resolve("cleanup-card");
        send.resolve({ messageId: "cleanup-message", threadId: null });
        await h.transport.close();
        await task;
        rmSync(h.dir, { recursive: true, force: true });
      }
    },
  );

  it.each(["content", "patch", "finalize"] as const)(
    "halts active %s without waiting for the adapter or sending late fallback",
    async (phase) => {
      const held = deferred<void>();
      let started = false;
      let signal: AbortSignal | undefined;
      const block = (s?: AbortSignal) => {
        started = true;
        signal = s;
        return held.promise;
      };
      const h = await harness({
        ...(phase === "patch"
          ? {
              createCard: async () => {
                throw new Error("unsupported");
              },
            }
          : {}),
        streamCardContent: vi.fn(async (_c, _id, _text, _seq, _uuid, s) =>
          phase === "content" ? block(s) : undefined,
        ),
        patchCard: vi.fn(async (_c, _id, _card, s) => (phase === "patch" ? block(s) : undefined)),
        finalizeCard: vi.fn(async (_c, _id, _seq, _uuid, _summary, s) =>
          phase === "finalize" ? block(s) : undefined,
        ),
      });
      let finished: Promise<void> | undefined;
      try {
        const stream = await h.transport.startStream(target, config);
        if (phase === "finalize") finished = stream.finish("final").catch(() => {});
        else stream.setText("draft");
        await vi.waitFor(() => expect(started).toBe(true));
        let closed = false;
        const closing = h.transport.close().then(() => {
          closed = true;
          return undefined;
        });
        await tick();
        expect(closed).toBe(true);
        expect(signal?.aborted).toBe(true);
        await expect(stream.setText("late")).rejects.toThrow("closed");
        held.resolve();
        await tick();
        expect(h.sent).toHaveLength(1);
        if (phase !== "patch") expect(h.adapter.patchCard).not.toHaveBeenCalled();
        await closing;
        await finished;
      } finally {
        held.resolve();
        await h.transport.close();
        await finished;
        rmSync(h.dir, { recursive: true, force: true });
      }
    },
  );
});
