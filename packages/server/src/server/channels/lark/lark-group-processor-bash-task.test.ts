import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { LarkGroupProcessorBashExecutions } from "./lark-group-processor-bash-task.js";
import { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";

describe("Bash task ownership", () => {
  test("cancels preparation and blocks new work during processor mutation", async () => {
    const executions = new LarkGroupProcessorBashExecutions();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = false;
    const running = executions.run("task", "processor", async (signal) => {
      await barrier;
      started = !signal.aborted;
    });
    expect(executions.cancelProcessor("processor")).toEqual(["task"]);
    await executions.run("second", "processor", async () => {
      started = true;
    });
    release();
    await running;
    expect(started).toBe(false);
    executions.resumeProcessor("processor");
    await executions.run("second", "processor", async () => {
      started = true;
    });
    expect(started).toBe(true);
    executions.stop();
    started = false;
    await executions.run("third", "processor", async () => {
      started = true;
    });
    expect(started).toBe(false);
  });

  test("persists Bash outputs, clears retry results and refuses late writes", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "lark-bash-task-"));
    try {
      const store = await LarkGroupMessageProcessorTaskStore.open(home);
      const task = await store.enqueue(
        {
          processorId: "processor",
          processorName: "Bash",
          botId: "bot",
          source: "listener",
          chatId: "chat",
          chatName: null,
          messageId: "message",
          senderOpenId: null,
          senderName: null,
          senderKind: "human",
          senderAppId: null,
          senderUnionId: null,
          content: "input",
          scheduledAt: null,
        },
        "2026-12-09T00:00:00Z",
      );
      await store.markRunning(task.id, "2026-12-09T00:00:01Z", "bash");
      await store.completeBash(
        task.id,
        {
          stdout: "out",
          stderr: "err",
          exitCode: 7,
          error: "exit 7",
        },
        "2026-12-09T00:00:02Z",
        () => true,
      );
      expect(store.get(task.id)).toMatchObject({
        status: "failed",
        processingType: "bash",
        bashResult: { stdout: "out", stderr: "err", exitCode: 7 },
      });
      const disk = await LarkGroupMessageProcessorTaskStore.open(home);
      expect(disk.get(task.id)?.bashResult?.stdout).toBe("out");
      await store.resetFailedForRetry([task.id], "2026-12-09T00:00:03Z");
      expect(store.get(task.id)?.bashResult).toBeUndefined();
      await store.markRunning(task.id, "2026-12-09T00:00:04Z", "bash");
      await store.completeBash(
        task.id,
        { stdout: "", stderr: "", exitCode: 0, error: null },
        "2026-12-09T00:00:05Z",
        () => false,
      );
      expect(store.get(task.id)?.status).toBe("running");
      await store.pause([task.id], "2026-12-09T00:00:06Z");
      await store.completeBash(
        task.id,
        { stdout: "", stderr: "", exitCode: 0, error: null },
        "2026-12-09T00:00:07Z",
        () => true,
      );
      expect(store.get(task.id)?.status).toBe("paused");
      expect(await store.markRunning(task.id, "2026-12-09T00:00:08Z", "bash")).toBeNull();
      await store.deleteMany([task.id]);
      expect(
        await store.completeBash(
          task.id,
          { stdout: "", stderr: "", exitCode: 0, error: null },
          "2026-12-09T00:00:09Z",
          () => true,
        ),
      ).toBeNull();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test("a completion already writing to disk is not overwritten by a waiting pause", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "lark-bash-write-"));
    let release!: () => void;
    let writing!: () => void;
    const started = new Promise<void>((resolve) => {
      writing = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    let blocked = false;
    const { writePrivateFileAtomic } = await import("../../private-files.js");
    const store = new LarkGroupMessageProcessorTaskStore(home, async (file, content) => {
      if (blocked) {
        writing();
        await barrier;
      }
      await writePrivateFileAtomic(file, content);
    });
    try {
      await store.initialize();
      const task = await store.enqueue(
        {
          processingType: "bash",
          processorId: "p",
          processorName: "Bash",
          botId: "bot",
          source: "listener",
          chatId: "chat",
          chatName: null,
          messageId: "message",
          senderOpenId: null,
          senderName: null,
          senderKind: "human",
          senderAppId: null,
          senderUnionId: null,
          content: "input",
          scheduledAt: null,
        },
        "2026-12-09",
      );
      await store.markRunning(task.id, "2026-12-09", "bash");
      blocked = true;
      let current = true;
      const completion = store.completeBash(
        task.id,
        {
          stdout: "",
          stderr: "",
          exitCode: 0,
          error: null,
        },
        "2026-12-09",
        () => current,
      );
      await started;
      current = false;
      const pause = store.pause([task.id], "2026-12-09", [task.id]);
      blocked = false;
      release();
      await completion;
      await pause;
      expect((await LarkGroupMessageProcessorTaskStore.open(home)).get(task.id)?.status).toBe(
        "completed",
      );
    } finally {
      release?.();
      await rm(home, { recursive: true, force: true });
    }
  });
});
