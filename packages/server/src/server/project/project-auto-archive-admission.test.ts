import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, it, vi } from "vitest";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage, type StoredAgentRecord } from "../agent/agent-storage.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { WorkspaceActivityOperations } from "../workspace-activity-operations.js";
import { sendPreparedPromptToAgent } from "../agent/agent-prompt.js";

const logger = pino({ level: "silent" });
async function fixture(
  run: (manager: AgentManager, storage: AgentStorage, record: StoredAgentRecord) => Promise<void>,
) {
  const home = await mkdtemp(path.join(tmpdir(), "archive-admission-"));
  const storage = new AgentStorage(home, logger);
  const manager = new AgentManager({
    registry: storage,
    clients: createTestAgentClients(),
    logger,
  });
  const record: StoredAgentRecord = {
    id: "00000000-0000-4000-8000-000000000099",
    provider: "codex",
    cwd: home,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:01:00.000Z",
    lastUserMessageAt: "2026-01-01T00:00:01.000Z",
    lastStatus: "idle",
    lastTurnOutcome: "completed",
    labels: {},
    metadata: {},
    config: {},
  };
  await storage.upsert(record);
  try {
    await run(manager, storage, record);
  } finally {
    await manager.flush();
    await storage.flush();
    await rm(home, { recursive: true, force: true });
  }
}
it("archives and persists an unchanged completed snapshot", async () => {
  await fixture(async (manager, storage, record) => {
    expect(await manager.archiveAgentIfUnchanged(record, async () => true)).toBe(true);
    expect((await storage.get(record.id))?.archivedAt).toBeTruthy();
    const disk = new AgentStorage(record.cwd, logger);
    expect((await disk.get(record.id))?.archivedAt).toBeTruthy();
  });
});
it("archives a historical background task only after explicit ownership admission", async () => {
  await fixture(async (manager, storage, record) => {
    const old = { ...record, background: true };
    await storage.upsert(old);
    expect(await manager.archiveAgentIfUnchanged(old, async () => true)).toBe(false);
    expect(await manager.archiveAgentIfUnchanged(old, async () => true, true)).toBe(true);
    expect((await new AgentStorage(record.cwd, logger).get(record.id))?.archivedAt).toBeTruthy();
  });
});
it("a new prompt cancels task workspace teardown and waits for recovery before provider dispatch", async () => {
  await fixture(async (manager, storage, record) => {
    const activity = new WorkspaceActivityOperations();
    manager.withWorkspaceActivity = activity.run.bind(activity);
    const bound = { ...record, workspaceId: "ws" };
    await storage.upsert(bound);
    let release!: () => void;
    let entered!: () => void;
    let recovered = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let signal!: AbortSignal;
    const archiving = activity.autoArchive(
      "ws",
      async (currentSignal) => {
        signal = currentSignal;
        entered();
        await gate;
      },
      async () => {
        recovered = true;
      },
    );
    await started;
    const dispatch = sendPreparedPromptToAgent({
      agentId: record.id,
      agentManager: manager,
      agentStorage: storage,
      prompt: "Respond exactly: activity acceptance",
      awaitStartup: true,
      logger,
      onDispatch: () => expect(recovered).toBe(true),
    });
    try {
      await expect.poll(() => signal.aborted).toBe(true);
      release();
      await dispatch;
      await archiving;
      expect(recovered).toBe(true);
    } finally {
      release();
      await archiving;
    }
  });
});
it("retains a newer update that arrives while config is being revalidated", async () => {
  await fixture(async (manager, storage, record) => {
    expect(
      await manager.archiveAgentIfUnchanged(record, async () => {
        await storage.upsert({ ...record, updatedAt: "2026-01-02T00:00:00.000Z" });
        return true;
      }),
    ).toBe(false);
    expect((await storage.get(record.id))?.archivedAt).toBeFalsy();
  });
});
it("retains a session when policy closes during admission", async () => {
  await fixture(async (manager, storage, record) => {
    expect(await manager.archiveAgentIfUnchanged(record, async () => false)).toBe(false);
    expect((await storage.get(record.id))?.archivedAt).toBeFalsy();
  });
});
it("does not archive an untouched new conversation", async () => {
  await fixture(async (manager, storage, record) => {
    const fresh = { ...record, lastUserMessageAt: null, lastTurnOutcome: undefined };
    await storage.upsert(fresh);
    expect(await manager.archiveAgentIfUnchanged(fresh, async () => true)).toBe(false);
  });
});
it("does not cascade into a dependent running session", async () => {
  await fixture(async (manager, storage, record) => {
    await storage.upsert({
      ...record,
      id: "00000000-0000-4000-8000-000000000098",
      labels: { [PARENT_AGENT_ID_LABEL]: record.id },
      lastStatus: "running",
    });
    expect(await manager.archiveAgentIfUnchanged(record, async () => true)).toBe(false);
    expect((await storage.get(record.id))?.archivedAt).toBeFalsy();
  });
});
it.each(["canceled", "failed", "running"] as const)(
  "retains a %s turn even when user activity exists",
  async (lastTurnOutcome) => {
    await fixture(async (manager, storage, record) => {
      const unfinished = { ...record, lastTurnOutcome };
      await storage.upsert(unfinished);
      expect(await manager.archiveAgentIfUnchanged(unfinished, async () => true)).toBe(false);
      expect((await storage.get(record.id))?.archivedAt).toBeFalsy();
    });
  },
);
it("persists a failed or unfinished reply across a new storage reader", async () => {
  await fixture(async (manager, storage, record) => {
    await storage.setLarkReplyFailed(record.id, true);
    const failed = await new AgentStorage(record.cwd, logger).get(record.id);
    expect(failed?.larkReplyFailed).toBe(true);
    expect(await manager.archiveAgentIfUnchanged(record, async () => true)).toBe(false);
    await storage.setLarkReplyFailed(record.id, false);
    expect(await manager.archiveAgentIfUnchanged(record, async () => true)).toBe(true);
  });
});
it("an older reply success cannot erase a newer failed reply or retry", async () => {
  await fixture(async (manager, storage, record) => {
    await storage.setLarkReplyFailed(record.id, true, "message-A", "attempt-A");
    await storage.setLarkReplyFailed(record.id, true, "message-B", "attempt-B");
    await storage.setLarkReplyFailed(record.id, false, "message-A", "attempt-A");
    expect((await storage.get(record.id))?.larkReplyFailed).toBe(true);
    await storage.setLarkReplyFailed(record.id, true, "message-B", "retry-B");
    await storage.setLarkReplyFailed(record.id, false, "message-B", "attempt-B");
    expect((await new AgentStorage(record.cwd, logger).get(record.id))?.larkReplyFailed).toBe(true);
    expect(await manager.archiveAgentIfUnchanged(record, async () => true)).toBe(false);
    await storage.setLarkReplyFailed(record.id, false, "message-B", "retry-B");
    expect(await manager.archiveAgentIfUnchanged(record, async () => true)).toBe(true);
  });
});
it("invalidates past success while a new admission waits, and preserves pending cancellation", async () => {
  await fixture(async (manager, storage, record) => {
    const agent = await manager.createAgent({ provider: "codex", cwd: record.cwd }, undefined, {});
    const live = manager.getAgent(agent.id);
    if (!live?.session) throw new Error("Missing live provider session");
    live.lastTurnOutcome = "completed";
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let rejectStart!: (error: Error) => void;
    const blocked = new Promise<{ turnId: string }>((_resolve, reject) => {
      rejectStart = reject;
    });
    vi.spyOn(live.session, "startTurn").mockImplementation(async () => {
      entered();
      return blocked;
    });
    const run = manager.runAgent(agent.id, "a pending turn");
    void run.catch(() => undefined);
    try {
      await started;
      expect(manager.getAgent(agent.id)?.lastTurnOutcome).toBe("running");
      await manager.cancelAgentRun(agent.id);
      expect(manager.getAgent(agent.id)?.lastTurnOutcome).toBe("canceled");
      rejectStart(new Error("released canceled admission"));
      await expect(run).rejects.toThrow("released canceled admission");
      await storage.flush();
      const canceled = await storage.get(agent.id);
      expect(canceled?.lastTurnOutcome).toBe("canceled");
      if (canceled)
        expect(await manager.archiveAgentIfUnchanged(canceled, async () => true)).toBe(false);
    } finally {
      rejectStart(new Error("cleanup"));
      await manager.closeAgent(agent.id);
    }
  });
});
