import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AlertTroubleshooterQueueStore } from "./alert-troubleshooter-queue-store.js";

describe("read-only task peek", () => {
  it("R3 final-await invokes an owned paused attempt without changing queue bytes", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "task-pause-guard-"));
    try {
      const queue = new AlertTroubleshooterQueueStore(home, "plugin");
      const task = await queue.enqueue("project", { recordId: "record", trigger: "manual" });
      const [paused] = await queue.pause("project", [task.id]);
      const file = path.join(
        home,
        "projects",
        "project",
        "plugin-data",
        "plugin",
        "alert-queue.json",
      );
      const before = await readFile(file, "utf8");
      const calls: string[] = [];
      const result = await queue.withPausedAttempt("project", paused!, (owned) => {
        calls.push(owned.id);
        return { completion: Promise.resolve() };
      });
      await result?.completion;
      expect(calls).toEqual([task.id]);
      expect(await readFile(file, "utf8")).toBe(before);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
  it("R3 final-await suppresses a superseded paused attempt at the owning queue boundary", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "task-pause-guard-"));
    try {
      let timestamp = new Date("2026-12-06T00:00:00Z");
      const queue = new AlertTroubleshooterQueueStore(home, "plugin", () => timestamp);
      const task = await queue.enqueue("project", { recordId: "record", trigger: "manual" });
      const [paused] = await queue.pause("project", [task.id]);
      timestamp = new Date("2026-12-06T00:01:00Z");
      await queue.enqueue("project", {
        recordId: "record",
        trigger: "manual",
        force: true,
        resumeExisting: true,
      });
      await queue.pause("project", [task.id]);
      const calls: string[] = [];
      const result = await queue.withPausedAttempt("project", paused!, (owned) => {
        calls.push(owned.id);
        return { completion: Promise.resolve() };
      });
      expect(result).toBeNull();
      expect(calls).toEqual([]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
  it("R3 final-await releases queue serialization before awaiting a reentrant sink", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "task-pause-guard-"));
    try {
      const queue = new AlertTroubleshooterQueueStore(home, "plugin");
      const task = await queue.enqueue("project", { recordId: "record", trigger: "manual" });
      const [paused] = await queue.pause("project", [task.id]);
      const events: string[] = [];
      const sink = async () => {
        events.push("sink");
        expect((await queue.peek("project", task.id))?.status).toBe("paused");
        await queue.deleteMany("project", [task.id]);
        events.push("finished");
      };
      const result = await queue.withPausedAttempt("project", paused!, () => ({
        completion: sink(),
      }));
      expect(result).not.toBeNull();
      await result?.completion;
      expect(events).toEqual(["sink", "finished"]);
      expect(await queue.peek("project", task.id)).toBeNull();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
  it("preserves the primary Agent and first accepted stage provenance across later stages", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "task-stage-provenance-"));
    try {
      const queue = new AlertTroubleshooterQueueStore(home, "plugin");
      const task = await queue.enqueue("project", {
        recordId: "record",
        uniqueId: "unique",
        trigger: "manual",
      });
      await queue.claimNext("project");
      const investigation = { stage: "investigation" as const, round: 1, agentId: "original-G" };
      const review = { stage: "review" as const, round: 1, agentId: "original-review" };
      await queue.attachExecutionMetadata("project", task.id, {
        originalArtifactAttempt: 1,
        stageAgents: [investigation],
      });
      await queue.attachAgent("project", task.id, "original-G", true);
      await queue.attachExecutionMetadata("project", task.id, {
        originalArtifactAttempt: 2,
        stageAgents: [review, { ...investigation, agentId: "replacement" }],
      });
      await queue.attachAgent("project", task.id, "original-review", true);
      const saved = await queue.peek("project", task.id);
      expect(saved?.agentId).toBe("original-G");
      expect(saved?.originalResources?.originalArtifactAttempt).toBe(1);
      expect(saved?.originalResources?.stageAgents).toEqual([investigation, review]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
  it("does not recover a running task or write scheduling state on first diagnostic read", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "task-peek-"));
    try {
      const queue = new AlertTroubleshooterQueueStore(home, "plugin");
      const task = await queue.enqueue("project", {
        recordId: "record",
        uniqueId: "unique",
        resultId: "result",
        trigger: "manual",
      });
      await queue.claimNext("project");
      const file = path.join(
        home,
        "projects",
        "project",
        "plugin-data",
        "plugin",
        "alert-queue.json",
      );
      const before = await readFile(file, "utf8");
      const fresh = new AlertTroubleshooterQueueStore(home, "plugin");
      expect((await fresh.peek("project", task.id))?.status).toBe("running");
      expect((await fresh.peekByReference("project", { uniqueId: "unique" }))?.status).toBe(
        "running",
      );
      expect((await fresh.peekByReference("project", { resultId: "result" }))?.status).toBe(
        "running",
      );
      expect(await readFile(file, "utf8")).toBe(before);
      expect((await fresh.get("project", task.id))?.status).toBe("queued");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
