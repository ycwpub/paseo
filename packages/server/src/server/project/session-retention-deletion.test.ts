import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, it, vi } from "vitest";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage, type StoredAgentRecord } from "../agent/agent-storage.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";

const logger = pino({ level: "silent" });
async function fixture(
  run: (manager: AgentManager, storage: AgentStorage, record: StoredAgentRecord) => Promise<void>,
) {
  const home = await mkdtemp(path.join(tmpdir(), "retention-deletion-"));
  const storage = new AgentStorage(home, logger);
  const manager = new AgentManager({
    registry: storage,
    clients: createTestAgentClients(),
    logger,
  });
  const record: StoredAgentRecord = {
    id: "00000000-0000-4000-8000-000000000111",
    provider: "codex",
    cwd: home,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:01:00.000Z",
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

it("physically deletes only the selected snapshot and preserves the working directory", async () => {
  await fixture(async (manager, storage, record) => {
    await writeFile(path.join(record.cwd, "external-code.txt"), "keep");
    const other = { ...record, id: "00000000-0000-4000-8000-000000000112" };
    await storage.upsert(other);
    expect(await manager.deleteAgentIfUnchanged(record, async () => true)).toBe(true);
    const disk = new AgentStorage(record.cwd, logger);
    expect(await disk.get(record.id)).toBeNull();
    expect(await disk.get(other.id)).not.toBeNull();
    expect(await readFile(path.join(record.cwd, "external-code.txt"), "utf8")).toBe("keep");
  });
});
it.each(["timestamp", "workspace", "policy", "child", "failed", "pending-reply"] as const)(
  "retains the conversation on %s changes",
  async (reason) =>
    fixture(async (manager, storage, record) => {
      const validate = async () => {
        if (reason === "timestamp")
          await storage.upsert({ ...record, updatedAt: "2026-02-01T00:00:00.000Z" });
        if (reason === "workspace") await storage.upsert({ ...record, workspaceId: "new" });
        if (reason === "failed") await storage.upsert({ ...record, lastTurnOutcome: "failed" });
        if (reason === "pending-reply") await storage.setLarkReplyFailed(record.id, true);
        if (reason === "child")
          await storage.upsert({
            ...record,
            id: "00000000-0000-4000-8000-000000000112",
            labels: { [PARENT_AGENT_ID_LABEL]: record.id },
            lastStatus: "running",
          });
        return reason !== "policy";
      };
      expect(await manager.deleteAgentIfUnchanged(record, validate)).toBe(false);
      expect(await new AgentStorage(record.cwd, logger).get(record.id)).not.toBeNull();
    }),
);
it("releases the persistence fence when physical cleanup fails so retry is possible", async () => {
  await fixture(async (manager, storage, record) => {
    await expect(
      manager.deleteAgentIfUnchanged(
        record,
        async () => true,
        async () => {
          throw new Error("physical cleanup refused");
        },
      ),
    ).rejects.toThrow("physical cleanup refused");
    await storage.upsert({ ...record, title: "still writable" });
    expect((await new AgentStorage(record.cwd, logger).get(record.id))?.title).toBe(
      "still writable",
    );
    expect(await manager.deleteAgentIfUnchanged(record, async () => true)).toBe(true);
  });
});

it("does not wait for unrelated manager work while holding the lifecycle lane", async () => {
  await fixture(async (manager, _storage, record) => {
    let release!: () => void;
    const otherWork = new Promise<void>((resolve) => {
      release = resolve;
    });
    const flush = vi.spyOn(manager, "flush").mockImplementation(() => otherWork);
    let settled = false;
    const deletion = manager
      .deleteAgentIfUnchanged(record, async () => true)
      .then(() => {
        settled = true;
        return undefined;
      });
    try {
      await expect.poll(() => settled, { timeout: 500 }).toBe(true);
    } finally {
      release();
      await deletion;
      flush.mockRestore();
    }
  });
});

it("revalidates the policy after queued storage writes drain", async () => {
  await fixture(async (manager, storage, record) => {
    let enabled = true;
    const original = storage.flush.bind(storage);
    const flush = vi.spyOn(storage, "flush").mockImplementation(async () => {
      enabled = false;
      await original();
    });
    try {
      expect(await manager.deleteAgentIfUnchanged(record, async () => enabled)).toBe(false);
      expect(await new AgentStorage(record.cwd, logger).get(record.id)).not.toBeNull();
    } finally {
      flush.mockRestore();
    }
  });
});
