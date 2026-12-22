import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  it.each([
    ["outer Base64", "CgMxKzE=", { text: "1+1" }],
    [
      "nested Base64",
      JSON.stringify({
        text: "1+1",
        image: { tag: 2, property: { encoding: "base64", data: "EgppbWdfdjNfa2V5OIAFQOAD" } },
      }),
      {
        text: "1+1",
        image: { tag: 2, property: { token: "img_v3_key", originWidth: 640, originHeight: 480 } },
      },
    ],
  ])(
    "converts retained %s in group tasks without changing their state",
    async (_name, content, expected) => {
      const { home, store } = await setup();
      const task = await store.enqueue(
        { ...input, content: "1+1", rawMessage: { type: 4, content } },
        now,
      );
      await store.markCompleted(task.id, "completed", now);
      const before = store.get(task.id)!;
      const after = (await LarkGroupMessageProcessorTaskStore.open(home)).get(task.id)!;
      expect(JSON.parse(String(after.rawMessage?.content))).toEqual(expected);
      expect({ ...after, rawMessage: before.rawMessage }).toEqual(before);
      const saved = JSON.parse(
        readFileSync(path.join(home, "channels/lark-group-processor-tasks.json"), "utf8"),
      );
      expect(saved.tasks[0].rawMessage.content).toBe(after.rawMessage?.content);
    },
  );

  it("reads detached Agent metadata without serializing messages and follows persisted lifecycle changes", async () => {
    const { home, store } = await setup();
    const first = await store.enqueue({ ...input, rawMessage }, now);
    await store.attachAgent(first.id, "agent-1", now);
    await store.markCompleted(first.id, "failed", now);
    const second = await store.enqueue({ ...input, messageId: "om_second" }, now);
    await store.attachAgent(second.id, "agent-1", now);
    await store.markCompleted(second.id, "completed", "2026-12-05T12:01:00.000Z");
    const other = await store.enqueue({ ...input, messageId: "om_other" }, now);
    await store.attachAgent(other.id, "agent-other", now);
    await store.markCompleted(other.id, "completed", now);
    const file = path.join(home, "channels/lark-group-processor-tasks.json");
    const payload = JSON.parse(readFileSync(file, "utf8"));
    payload.tasks.push({ ...payload.tasks[0], id: "hidden", hidden: true });
    writeFileSync(file, JSON.stringify(payload));
    const reopened = await LarkGroupMessageProcessorTaskStore.open(home);
    const expected = reopened
      .list()
      .filter((task) => task.agentId === "agent-1")
      .map(({ agentId, processorId, status, updatedAt }) => ({
        agentId,
        processorId,
        status,
        updatedAt,
      }));
    const serialize = vi.spyOn(JSON, "stringify");
    let metadata;
    try {
      metadata = reopened.listAgentMetadata("agent-1");
      expect(serialize).not.toHaveBeenCalled();
      expect(metadata).toEqual(expected);
      expect(reopened.listAgentMetadata("missing")).toEqual([]);
    } finally {
      serialize.mockRestore();
    }
    metadata![0]!.status = "failed";
    expect(reopened.listAgentMetadata("agent-1")[0]?.status).toBe("completed");
    await reopened.resetFailedForRetry([first.id], now);
    expect(reopened.listAgentMetadata("agent-1")).toHaveLength(1);
    await reopened.deleteMany([second.id]);
    expect(reopened.listAgentMetadata("agent-1")).toEqual([]);
  });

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

  it("notifies task change listeners on lifecycle, hide and removal transitions", async () => {
    const { store } = await setup();
    const events: Array<{ taskId: string; status: string | null; hidden: boolean }> = [];
    const unsubscribe = store.onTaskChanged((event) => {
      events.push({
        taskId: event.taskId,
        status: event.task?.status ?? null,
        hidden: event.task?.hidden === true,
      });
    });

    const task = await store.enqueue({ ...input }, now);
    await store.markCompleted(task.id, "completed", now);
    await store.deleteMany([task.id]);
    unsubscribe();
    await store.enqueue({ ...input, messageId: "om_after" }, now);

    expect(events).toEqual([
      { taskId: task.id, status: "pending", hidden: false },
      { taskId: task.id, status: "completed", hidden: false },
      { taskId: task.id, status: null, hidden: false },
    ]);
  });

  it("detects identity delivery echoes without cloning or serializing tasks", async () => {
    const { store } = await setup();
    const identity = {
      read: { type: "user" as const, accountId: "acc-1" },
      reply: { type: "user" as const, accountId: "acc-1" },
      configUpdatedAt: now,
    };
    const task = await store.enqueue({ ...input, identity, rawMessage }, now);
    await store.beginIdentityDelivery(task.id, {
      requestId: "req-1",
      chatId: "oc_private",
      body: "reply",
      status: "sent",
      messageId: "om_reply",
    });
    const serialize = vi.spyOn(JSON, "stringify");
    try {
      expect(store.hasIdentityDeliveryMessage("acc-1", "om_reply", "")).toBe(true);
      expect(store.hasIdentityDeliveryMessage("acc-1", "", "req-1")).toBe(true);
      expect(store.hasIdentityDeliveryMessage("acc-1", "om_other", "req-other")).toBe(false);
      expect(store.hasIdentityDeliveryMessage("acc-2", "om_reply", "req-1")).toBe(false);
      expect(serialize).not.toHaveBeenCalled();
      const listed = store.list();
      expect(listed).toHaveLength(1);
      expect(listed[0]?.identityDelivery?.messageId).toBe("om_reply");
      expect(serialize).not.toHaveBeenCalled();
    } finally {
      serialize.mockRestore();
    }
  });

  it("prunes old recording-only skipped history on load while keeping active tasks", async () => {
    const { home, store } = await setup();
    const active = await store.enqueue({ ...input, messageId: "om_active" }, now);
    const base = Date.parse(now);
    const skipped = Array.from({ length: 205 }, (_, index) => ({
      ...active,
      id: `skipped-${index}`,
      messageId: `om_skipped_${index}`,
      status: "skipped" as const,
      recordingOnly: true,
      updatedAt: new Date(base + (index + 1) * 1000).toISOString(),
    }));
    const file = path.join(home, "channels/lark-group-processor-tasks.json");
    writeFileSync(file, JSON.stringify({ version: 1, tasks: [active, ...skipped] }));

    const reopened = await LarkGroupMessageProcessorTaskStore.open(home);
    const tasks = reopened.list();
    expect(tasks.some((task) => task.id === active.id)).toBe(true);
    expect(tasks.filter((task) => task.recordingOnly)).toHaveLength(200);
    expect(tasks.some((task) => task.id === "skipped-0")).toBe(false);
    expect(tasks.some((task) => task.id === "skipped-204")).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).tasks).toHaveLength(201);
  });
});
