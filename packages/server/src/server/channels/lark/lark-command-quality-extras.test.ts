import { Readable } from "node:stream";
import { getEventListeners } from "node:events";
import { expect, test } from "vitest";
import { asInternals } from "../../test-utils/class-mocks.js";
import type { StoreOperations } from "../async-storage.js";
import type { LarkChannelTransport } from "./lark-channel-transport.js";
import type { LarkDeliveryReceipt, LarkDeliveryService } from "./lark-delivery-service.js";
import type { LarkCommandDeliveryBindings } from "./lark-command-delivery-bindings.js";
import type { LarkVoiceSummaryService } from "./lark-voice-summary-service.js";
import { commandQualityFixture } from "./lark-command-quality-fixture.js";

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type Harness = Awaited<ReturnType<typeof commandQualityFixture>>;
function transportOf(h: Harness) {
  return asInternals<{ transport: LarkChannelTransport }>(h.service).transport;
}
function receiptsOf(h: Harness) {
  return asInternals<{ deliveries: LarkDeliveryService }>(transportOf(h).conversation).deliveries;
}

// Occupy the real durable queue after the first receipt commits, before evaluation preparation.
async function holdEvaluationQueue(
  h: Harness,
  reached: ReturnType<typeof deferred>,
  gate: ReturnType<typeof deferred>,
) {
  const deliveries = receiptsOf(h);
  const { operations, receipts } = asInternals<{
    operations: StoreOperations;
    receipts: Map<string, LarkDeliveryReceipt>;
  }>(deliveries);
  while (
    !(await operations.run(async () => {
      if (![...receipts.values()].some((receipt) => receipt.status === "sent")) return false;
      reached.resolve();
      await gate.promise;
      return true;
    }))
  ) {
    /* The first adapter response queues its real receipt commit between iterations. */
  }
}

async function cancel(
  h: Harness,
  operation: "pause" | "delete" | "config-delete",
  configId: string,
  executionId: string,
) {
  if (operation === "config-delete") await h.service.commandTasks.delete(configId);
  else
    await h.service.commandTasks.mutateExecutions(operation, {
      configId,
      executionIds: [executionId],
    });
}

async function assertClean(h: Harness) {
  const transport = transportOf(h);
  await expect
    .poll(() => asInternals<{ sending: Map<string, unknown> }>(receiptsOf(h)).sending.size)
    .toBe(0);
  await expect
    .poll(() => asInternals<{ invocations: Map<string, unknown> }>(transport).invocations.size)
    .toBe(0);
  const bindings = asInternals<{ commandDeliveryBindings: LarkCommandDeliveryBindings }>(
    h.service,
  ).commandDeliveryBindings;
  expect(asInternals<{ bindings: Map<string, unknown> }>(bindings).bindings.size).toBe(0);
  const voice = asInternals<{ voice: LarkVoiceSummaryService }>(transport.conversation).voice;
  await expect
    .poll(() => asInternals<{ inflight: Map<string, unknown> }>(voice).inflight.size)
    .toBe(0);
  expect(asInternals<{ active: Map<string, unknown> }>(voice).active.size).toBe(0);
  expect(
    asInternals<{ ownedSyntheses: Set<unknown> }>(transport.conversation).ownedSyntheses.size,
  ).toBe(0);
}

async function assertFirstReceipt(
  h: Harness,
  operation: "pause" | "delete" | "config-delete",
  executionId: string,
) {
  const first = h.sends[0]!;
  expect(first.uuid).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u);
  const { receipts } = asInternals<{ receipts: Map<string, LarkDeliveryReceipt> }>(receiptsOf(h));
  expect([...receipts.values()].find((receipt) => receipt.uuid === first.uuid)).toMatchObject({
    status: "sent",
    messageId: "sent-1",
    uuid: first.uuid,
  });
  if (operation === "delete")
    expect(h.service.commandTasks.store.getExecution(executionId)).toBeNull();
  else
    await expect
      .poll(() => h.service.commandTasks.store.getExecution(executionId)?.identityDelivery)
      .toMatchObject({ status: "unknown", messageId: "sent-1", requestId: first.uuid });
  expect(h.deleted).toEqual([]);
}

test.each(["pause", "delete", "config-delete"] as const)(
  "Q2-R1 evaluation %s during durable receipt preparation starts no new send",
  async (operation) => {
    const reached = deferred();
    const gate = deferred();
    let queue: Promise<void> | undefined;
    const h = await commandQualityFixture({
      send: async () => {
        if (!queue) queue = holdEvaluationQueue(h, reached, gate);
      },
    });
    try {
      const config = await h.create("Answer only");
      const running = h.service.handleIncomingEvent(
        h.botId,
        h.incoming("source", "respond with exactly: hello"),
      );
      await reached.promise;
      await expect
        .poll(() => transportOf(h).listAnswerEvaluations()[0]?.policySnapshot.larkEvaluationCard)
        .toMatchObject({ status: "sending" });
      expect(h.sends).toHaveLength(1);
      const execution = h.service.commandTasks.store.listExecutions()[0]!;
      expect(h.manager.getAgent(execution.agentId!)?.lifecycle).toBe("idle");
      await cancel(h, operation, config.id, execution.id);
      gate.resolve();
      await queue;
      await running;
      await expect
        .poll(() => transportOf(h).listAnswerEvaluations()[0]?.policySnapshot.larkEvaluationCard)
        .not.toMatchObject({ status: "sending" });
      await assertClean(h);
      await assertFirstReceipt(h, operation, execution.id);
      expect(h.sends).toHaveLength(1);
    } finally {
      gate.resolve();
      await queue;
      await h.close();
    }
  },
);

for (const stage of ["TTS", "upload"] as const) {
  test.each(["pause", "delete", "config-delete"] as const)(
    `Q2-R1 ${stage} %s during voice wait starts no later upload or audio send`,
    async (operation) => {
      const reached = deferred();
      const gate = deferred();
      const uploads: AbortSignal[] = [];
      const synthesisSignals: AbortSignal[] = [];
      const streams: Readable[] = [];
      const h = await commandQualityFixture({
        resolveTts: () => ({
          synthesizeSpeech: async (_text, signal?: AbortSignal) => {
            synthesisSignals.push(signal!);
            if (stage === "TTS") {
              reached.resolve();
              await gate.promise;
            }
            const stream = Readable.from([Buffer.alloc(4800)]);
            streams.push(stream);
            return { stream, format: "pcm;rate=24000" };
          },
        }),
        uploadFile: async (_config, input) => {
          uploads.push(input.signal!);
          expect(input.fileType).toBe("opus");
          expect(Buffer.isBuffer(input.file)).toBe(true);
          reached.resolve();
          await gate.promise;
          return "voice-file-key";
        },
      });
      try {
        const config = await h.create("Answer only");
        const running = h.service.handleIncomingEvent(
          h.botId,
          h.incoming("source", "respond with exactly: hello"),
        );
        await reached.promise;
        expect(h.sends).toHaveLength(2);
        expect(h.sends[1]!.msgType).toBe("interactive");
        const execution = h.service.commandTasks.store.listExecutions()[0]!;
        const signal = asInternals<{
          invocations: Map<string, { deliveryGuard?: { signal?: AbortSignal } }>;
        }>(transportOf(h)).invocations.get(execution.agentId!)?.deliveryGuard?.signal;
        expect(signal).toBeDefined();
        expect(h.manager.getAgent(execution.agentId!)?.lifecycle).toBe("idle");
        await cancel(h, operation, config.id, execution.id);
        gate.resolve();
        await running;
        await assertClean(h);
        await expect.poll(() => getEventListeners(signal!, "abort").length).toBe(0);
        expect(h.sends).toHaveLength(2);
        expect(uploads).toHaveLength(stage === "TTS" ? 0 : 1);
        expect(synthesisSignals).toHaveLength(1);
        expect(synthesisSignals[0]!.aborted).toBe(true);
        await expect
          .poll(() => streams.length === 1 && streams.every((stream) => stream.destroyed))
          .toBe(true);
        expect(transportOf(h).conversation.listVoiceSummaries()[0]).toMatchObject({
          status: stage === "upload" ? "unknown" : "cancelled",
          replyTarget: null,
        });
        await assertFirstReceipt(h, operation, execution.id);
      } finally {
        gate.resolve();
        await h.close();
      }
    },
  );
}

test("Q2-R1 normal completion preserves automatic voice and snapshot evaluation after release", async () => {
  const h = await commandQualityFixture({
    resolveTts: () => ({
      synthesizeSpeech: async () => ({
        stream: Readable.from([Buffer.alloc(4800)]),
        format: "pcm;rate=24000",
      }),
    }),
    uploadFile: async () => "voice-file-key",
  });
  try {
    await h.create("Answer only");
    await h.service.handleIncomingEvent(
      h.botId,
      h.incoming("source", "respond with exactly: hello"),
    );
    await expect.poll(() => h.sends.length).toBe(3);
    await assertClean(h);
    expect(h.sends.map((send) => send.msgType)).toEqual(["text", "interactive", "audio"]);
    expect(transportOf(h).conversation.listVoiceSummaries()[0]).toMatchObject({
      status: "delivered",
      replyTarget: "sent-3",
    });
    const card: unknown = JSON.parse(h.sends[1]!.content);
    function positiveValue(value: unknown): Record<string, unknown> | undefined {
      if (!value || typeof value !== "object") return undefined;
      if (
        "kind" in value &&
        value.kind === "paseo_answer" &&
        "rating" in value &&
        value.rating === "positive"
      )
        return value as Record<string, unknown>;
      for (const child of Object.values(value)) {
        const found = positiveValue(child);
        if (found) return found;
      }
      return undefined;
    }
    const value = positiveValue(card);
    expect(value).toBeDefined();
    const result = await h.cardAction({
      appId: "cli_quality",
      chatId: "oc_1",
      userOpenId: "ou_1",
      messageId: "sent-2",
      value: value!,
      formValue: {},
    });
    expect(result.toast.type).toBe("success");
    expect(transportOf(h).listAnswerEvaluations()[0]?.rating).toBe("positive");
    expect(h.sends).toHaveLength(3);
  } finally {
    await h.close();
  }
});
