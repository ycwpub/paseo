import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";

const homes: string[] = [];
const now = "2026-12-05T12:00:00.000Z";
const input = {
  processorId: "processor-1",
  processorName: "处理器",
  botId: "bot-1",
  source: "listener" as const,
  chatId: "oc_group",
  chatName: "群",
  messageId: "om_message",
  senderOpenId: "ou_sender",
  senderName: "发送人",
  content: "卡片文本预览",
  scheduledAt: null,
};
const rawMessage = {
  message_id: input.messageId,
  message_type: "interactive",
  content: JSON.stringify({ elements: [{ tag: "button", value: { result_id: 123 } }] }),
  mentions: [{ id: { open_id: "ou_sender" } }],
};

async function setup() {
  const home = mkdtempSync(path.join(os.tmpdir(), "paseo-group-raw-"));
  homes.push(home);
  return { home, store: await LarkGroupMessageProcessorTaskStore.open(home) };
}

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe("LarkGroupMessageProcessorTaskStore raw message", () => {
  it.each(["ai", "bash"] as const)(
    "resumes paused %s tasks once and persists the reset",
    async (processingType) => {
      const { home, store } = await setup();
      const task = await store.enqueue({ ...input, rawMessage, processingType }, now);
      await store.pause([task.id], now);
      const attempts = await Promise.all([
        store.resetFailedForRetry([task.id], now),
        store.resetFailedForRetry([task.id], now),
      ]);
      expect(attempts.flat()).toEqual([task.id]);
      expect(
        JSON.parse(
          readFileSync(path.join(home, "channels/lark-group-processor-tasks.json"), "utf8"),
        ).tasks[0],
      ).toMatchObject({
        id: task.id,
        status: "pending",
        scheduledAt: null,
        startedAt: null,
        completedAt: null,
        agentId: null,
        error: null,
        failureStage: null,
        rawMessage,
      });
    },
  );

  it.each(["pending", "running", "completed", "skipped"] as const)(
    "does not retry %s tasks",
    async (status) => {
      const { store } = await setup();
      const task = await store.enqueue({ ...input, processingType: "bash" }, now);
      if (status === "running") await store.markRunning(task.id, now);
      if (status === "completed" || status === "skipped")
        await store.markCompleted(task.id, status, now);
      expect(await store.resetFailedForRetry([task.id], now)).toEqual([]);
      expect(store.get(task.id)?.status).toBe(status);
    },
  );

  it.each(["completed", "failed", "skipped"] as const)(
    "keeps %s tasks terminal when cancellation arrives during Agent cleanup",
    async (status) => {
      const { home, store } = await setup();
      const task = await store.enqueue({ ...input, processingType: "bash" }, now);
      await store.markRunning(task.id, now, "bash");
      await store.markCompleted(task.id, status, now);
      expect(await store.pause([task.id], now, [task.id])).toEqual([]);
      expect(store.get(task.id)?.status).toBe(status);
      expect(
        JSON.parse(
          readFileSync(path.join(home, "channels/lark-group-processor-tasks.json"), "utf8"),
        ).tasks[0].status,
      ).toBe(status);
    },
  );

  it("preserves original card JSON on disk and across reload without replacing the text", async () => {
    const { home, store } = await setup();
    const task = await store.enqueue({ ...input, rawMessage }, now);
    expect(task).toMatchObject({ content: input.content, rawMessage });
    expect(
      JSON.parse(readFileSync(path.join(home, "channels/lark-group-processor-tasks.json"), "utf8"))
        .tasks[0].rawMessage,
    ).toEqual(rawMessage);
    expect((await LarkGroupMessageProcessorTaskStore.open(home)).get(task.id)?.rawMessage).toEqual(
      rawMessage,
    );
    task.rawMessage!.content = "changed by reader";
    expect(store.get(task.id)?.rawMessage).toEqual(rawMessage);
  });

  it("preserves JSON when recording a later failure for the same message", async () => {
    const { store } = await setup();
    const task = await store.enqueue({ ...input, rawMessage }, now);
    const failure = await store.recordOperationalFailure(
      { ...input, stage: "processing", error: "failed" },
      now,
    );
    expect(failure.id).toBe(task.id);
    expect(failure.rawMessage).toEqual(rawMessage);
  });

  it("stores the original message on a newly recorded failure and keeps legacy tasks readable", async () => {
    const { home, store } = await setup();
    const failure = await store.recordOperationalFailure(
      { ...input, rawMessage, stage: "context", error: "failed" },
      now,
    );
    const legacy = await store.enqueue({ ...input, messageId: "om_legacy" }, now);
    const reloaded = await LarkGroupMessageProcessorTaskStore.open(home);
    expect(reloaded.get(failure.id)?.rawMessage).toEqual(rawMessage);
    expect(reloaded.get(legacy.id)?.rawMessage).toBeUndefined();
  });
});
