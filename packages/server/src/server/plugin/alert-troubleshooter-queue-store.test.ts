import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AlertTroubleshooterQueueStore } from "./alert-troubleshooter-queue-store.js";

const temporaryHomes: string[] = [];

function createStore(): {
  home: string;
  store: AlertTroubleshooterQueueStore;
  setNow: (value: string) => void;
} {
  const home = mkdtempSync(path.join(tmpdir(), "paseo-alert-queue-"));
  temporaryHomes.push(home);
  let now = new Date("2026-09-06T08:00:00.000Z");
  return {
    home,
    store: new AlertTroubleshooterQueueStore(home, "argos-alert-troubleshooter", () => now),
    setNow: (value) => {
      now = new Date(value);
    },
  };
}

afterEach(() => {
  for (const home of temporaryHomes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

describe("AlertTroubleshooterQueueStore", () => {
  it("serializes concurrent enqueues and claims, including restart recovery", async () => {
    const { home, store } = createStore();
    const tasks = await Promise.all(
      Array.from(
        { length: 10 },
        async (_, index) =>
          await store.enqueue("project", {
            recordId: `record-${index}`,
            trigger: "manual",
          }),
      ),
    );
    const claims = await Promise.all(tasks.map(async () => await store.claimNext("project")));
    expect(new Set(claims.map((task) => task?.id)).size).toBe(10);
    const restored = new AlertTroubleshooterQueueStore(home, "argos-alert-troubleshooter");
    expect(await restored.countQueued("project")).toBe(10);
  });
  it.each(["paused", "failed"] as const)(
    "preserves a manually resumed %s task through retry promotion after four attempts",
    async (status) => {
      const { store, setNow } = createStore();
      const retry = { intervalMinutes: 30, maxAutomaticRetries: 3 };
      const task = await store.enqueue("prj_1", {
        recordId: "bamboo-request:exhausted",
        trigger: "table",
      });
      for (const [at, attempts] of [
        ["2026-09-06T08:00:00.000Z", 1],
        ["2026-09-06T08:30:00.000Z", 2],
        ["2026-09-06T09:00:00.000Z", 3],
        ["2026-09-06T09:30:00.000Z", 4],
      ] as const) {
        setNow(at);
        await store.promoteDueRetries("prj_1", retry);
        expect((await store.claimNext("prj_1", retry))?.attempts).toBe(attempts);
        await store.attachAgent("prj_1", task.id, "original-parent");
        if (attempts === 4 && status === "paused") {
          await store.pause("prj_1", [task.id]);
        } else {
          await store.fail("prj_1", task.id, `attempt ${attempts} failed`, retry);
        }
      }
      expect(await store.get("prj_1", task.id)).toMatchObject({
        status,
        attempts: 4,
        nextRetryAt: null,
      });

      await store.enqueue("prj_1", {
        recordId: task.recordId,
        trigger: "manual",
        force: true,
        resumeExisting: true,
      });
      expect(await store.promoteDueRetries("prj_1", retry)).toBe(0);
      expect(await store.get("prj_1", task.id)).toMatchObject({
        status: "queued",
        attempts: 4,
        agentId: "original-parent",
        trigger: "manual",
      });
      expect(await store.claimNext("prj_1", { ...retry, trigger: "manual" })).toMatchObject({
        id: task.id,
        status: "running",
        attempts: 5,
        agentId: "original-parent",
      });
      await store.fail("prj_1", task.id, "manual attempt failed", retry);
      setNow("2026-09-07T09:30:00.000Z");
      expect(await store.promoteDueRetries("prj_1", retry)).toBe(0);
      expect(await store.claimNext("prj_1", retry)).toBeNull();
      expect(await store.list("prj_1")).toHaveLength(1);
    },
  );

  it("resumes an explicitly selected paused task with its original Agent and attempt history", async () => {
    const { store } = createStore();
    const task = await store.enqueue("prj_1", {
      recordId: "bamboo-request:original",
      trigger: "message",
    });
    await store.claimNext("prj_1");
    await store.attachAgent("prj_1", task.id, "original-parent");
    await store.pause("prj_1", [task.id]);
    const resumed = await store.enqueue("prj_1", {
      recordId: task.recordId,
      trigger: "manual",
      force: true,
      resumeExisting: true,
    });
    expect(resumed).toMatchObject({
      id: task.id,
      status: "queued",
      agentId: "original-parent",
      attempts: 1,
    });
    expect(await store.list("prj_1")).toHaveLength(1);
    await store.claimNext("prj_1");
    const repeated = await store.enqueue("prj_1", {
      recordId: task.recordId,
      trigger: "manual",
      force: true,
      resumeExisting: true,
    });
    expect(repeated.status).toBe("running");
    expect(await store.countQueued("prj_1")).toBe(0);
  });
  it("persists queued items and deduplicates the same record", async () => {
    const { home, store } = createStore();
    const first = await store.enqueue("prj_1", {
      recordId: "rec_1",
      messageId: "om_1",
      trigger: "message",
    });
    const duplicate = await store.enqueue("prj_1", {
      recordId: "rec_1",
      messageId: "om_1",
      trigger: "schedule",
    });
    const restored = new AlertTroubleshooterQueueStore(home, "argos-alert-troubleshooter");

    expect(duplicate.id).toBe(first.id);
    expect(await restored.countQueued("prj_1")).toBe(1);
  });

  it("does not requeue an active item until a new store restores after restart", async () => {
    const { home, store } = createStore();
    await store.enqueue("prj_1", { recordId: "rec_1", trigger: "table" });

    expect((await store.claimNext("prj_1"))?.status).toBe("running");
    expect(await store.countQueued("prj_1")).toBe(0);

    const restarted = new AlertTroubleshooterQueueStore(home, "argos-alert-troubleshooter");
    expect(await restarted.countQueued("prj_1")).toBe(1);
  });

  it("allows a failed or completed record to be forced back into the queue", async () => {
    const { store } = createStore();
    const first = await store.enqueue("prj_1", { recordId: "rec_1", trigger: "table" });
    await store.claimNext("prj_1");
    await store.complete("prj_1", first.id, "agent-1");

    const forced = await store.enqueue("prj_1", {
      recordId: "rec_1",
      trigger: "manual",
      force: true,
    });

    expect(forced.id).not.toBe(first.id);
    expect((await store.claimNext("prj_1", { trigger: "manual" }))?.id).toBe(forced.id);
  });

  it("does not automatically enqueue a previously failed record again", async () => {
    const { store } = createStore();
    const first = await store.enqueue("prj_1", { recordId: "rec_1", trigger: "table" });
    await store.fail("prj_1", first.id, "temporary failure", {
      intervalMinutes: 30,
      maxAutomaticRetries: 3,
    });

    const duplicate = await store.enqueue("prj_1", { recordId: "rec_1", trigger: "table" });

    expect(duplicate.id).toBe(first.id);
    expect(await store.list("prj_1")).toHaveLength(1);
    expect((await store.list("prj_1"))[0]?.status).toBe("failed");
  });

  it("waits for the configured interval and stops after three automatic retries", async () => {
    const { store, setNow } = createStore();
    const task = await store.enqueue("prj_1", { recordId: "rec_retry", trigger: "table" });
    const retry = { intervalMinutes: 30, maxAutomaticRetries: 3 };

    expect((await store.claimNext("prj_1", { maxAutomaticRetries: 3 }))?.attempts).toBe(1);
    await store.fail("prj_1", task.id, "attempt 1 failed", retry);
    expect((await store.get("prj_1", task.id))?.nextRetryAt).toBe("2026-09-06T08:30:00.000Z");

    setNow("2026-09-06T08:29:59.999Z");
    expect(await store.promoteDueRetries("prj_1", retry)).toBe(0);
    expect(await store.claimNext("prj_1", { maxAutomaticRetries: 3 })).toBeNull();

    for (const [dueAt, expectedAttempts] of [
      ["2026-09-06T08:30:00.000Z", 2],
      ["2026-09-06T09:00:00.000Z", 3],
      ["2026-09-06T09:30:00.000Z", 4],
    ] as const) {
      setNow(dueAt);
      expect(await store.promoteDueRetries("prj_1", retry)).toBe(1);
      expect((await store.claimNext("prj_1", { maxAutomaticRetries: 3 }))?.attempts).toBe(
        expectedAttempts,
      );
      await store.fail("prj_1", task.id, `attempt ${expectedAttempts} failed`, retry);
    }

    expect(await store.get("prj_1", task.id)).toMatchObject({
      status: "failed",
      attempts: 4,
      nextRetryAt: null,
      error: "attempt 4 failed",
    });
    setNow("2026-09-07T09:30:00.000Z");
    expect(await store.promoteDueRetries("prj_1", retry)).toBe(0);
    expect(await store.claimNext("prj_1", { maxAutomaticRetries: 3 })).toBeNull();
  });

  it("recalculates the next retry when the configured interval changes", async () => {
    const { store, setNow } = createStore();
    const task = await store.enqueue("prj_1", { recordId: "rec_retry", trigger: "table" });
    await store.claimNext("prj_1", { maxAutomaticRetries: 3 });
    await store.fail("prj_1", task.id, "temporary failure", {
      intervalMinutes: 30,
      maxAutomaticRetries: 3,
    });

    setNow("2026-09-06T08:10:00.000Z");
    expect(
      await store.promoteDueRetries("prj_1", {
        intervalMinutes: 5,
        maxAutomaticRetries: 3,
      }),
    ).toBe(1);
  });

  it("does not promote a failure after automatic retry has been explicitly stopped", async () => {
    const { store, setNow } = createStore();
    const task = await store.enqueue("prj_1", { recordId: "rec_fatal", trigger: "table" });
    const retry = { intervalMinutes: 30, maxAutomaticRetries: 3 };

    await store.claimNext("prj_1", { maxAutomaticRetries: 3 });
    await store.fail("prj_1", task.id, "temporary classification", retry);
    await store.stopRetry("prj_1", task.id, "[fatal_runtime] invalid runner output");

    expect(await store.get("prj_1", task.id)).toMatchObject({
      status: "failed",
      nextRetryAt: null,
      retryStopped: true,
      error: "[fatal_runtime] invalid runner output",
    });

    setNow("2026-09-07T08:00:00.000Z");
    expect(await store.promoteDueRetries("prj_1", retry)).toBe(0);
    expect(await store.claimNext("prj_1", { maxAutomaticRetries: 3 })).toBeNull();
  });

  it("can pause a failed task that is waiting for its retry interval", async () => {
    const { store } = createStore();
    const task = await store.enqueue("prj_1", { recordId: "rec_retry", trigger: "table" });
    await store.claimNext("prj_1", { maxAutomaticRetries: 3 });
    await store.fail("prj_1", task.id, "temporary failure", {
      intervalMinutes: 30,
      maxAutomaticRetries: 3,
    });

    expect(await store.pause("prj_1", [task.id])).toEqual([
      expect.objectContaining({
        id: task.id,
        status: "paused",
        nextRetryAt: null,
      }),
    ]);
  });

  it("lists, pauses, and deletes execution records", async () => {
    const { store } = createStore();
    const queued = await store.enqueue("prj_1", {
      recordId: "rec_1",
      uniqueId: "result_id:1",
      tableDate: "20260906",
      trigger: "schedule",
      matchedCount: 3,
    });

    expect((await store.list("prj_1"))[0]).toMatchObject({
      uniqueId: "result_id:1",
      matchedCount: 3,
      status: "queued",
    });
    expect((await store.pause("prj_1", [queued.id])).map((task) => task.id)).toEqual([queued.id]);
    expect((await store.get("prj_1", queued.id))?.status).toBe("paused");
    expect((await store.deleteMany("prj_1", [queued.id])).map((task) => task.id)).toEqual([
      queued.id,
    ]);
    expect(await store.list("prj_1")).toEqual([]);
  });

  it("persists a relocated Base record reference on an existing task", async () => {
    const { store } = createStore();
    const task = await store.enqueue("prj_1", {
      recordId: "rec_stale",
      uniqueId: "19626626",
      resultId: "19626626",
      tableDate: "20260906",
      trigger: "table",
    });

    expect(
      await store.replaceRecordReference("prj_1", task.id, {
        recordId: "rec_current",
        uniqueId: "19626626",
        resultId: "19626626",
        tableDate: "20260907",
        messageId: null,
      }),
    ).toMatchObject({
      recordId: "rec_current",
      tableDate: "20260907",
    });
    expect(await store.get("prj_1", task.id)).toMatchObject({
      recordId: "rec_current",
      tableDate: "20260907",
    });
  });
});
