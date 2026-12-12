import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage, type StoredAgentRecord } from "./agent-storage.js";
import { writeJsonFileAtomic } from "../atomic-file.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
async function setup() {
  const home = await mkdtemp(join(tmpdir(), "companion-archive-"));
  const logger = createTestLogger();
  const storage = new AgentStorage(join(home, "agents"), logger);
  const manager = new AgentManager({
    paseoHome: home,
    registry: storage,
    clients: { pi: createTestAgentClient("pi") },
    logger,
  });
  const id = randomUUID();
  const record: StoredAgentRecord = {
    id,
    provider: "pi",
    cwd: home,
    workspaceId: "workspace",
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
    labels: {},
    metadata: {},
    lastStatus: "idle",
    config: null,
  };
  await storage.upsert(record);
  const file = join(home, "plugin-settings", "agent-dock-workbench", "data", "companion.json");
  const save = (state: "active" | "released" | "retired") =>
    writeJsonFileAtomic(file, {
      version: 1,
      mainAgentId: state === "active" ? id : undefined,
      companions: [{ agentId: id, state }],
    });
  await save("active");
  cleanups.push(async () => {
    await manager.closeAgent(id);
    await manager.flush();
    await storage.flush();
    await rm(home, { recursive: true, force: true });
  });
  return { home, storage, manager, id, record, save };
}
test.each(["direct", "client", "snapshot"])(
  "%s archive vetoes active main without relying on metadata",
  async (entry) => {
    const f = await setup();
    const cancel = vi.spyOn(f.manager, "cancelAgentRun");
    const before = await f.storage.get(f.id);
    const archives: Record<string, () => Promise<unknown>> = {
      direct: () => f.manager.archiveAgent(f.id),
      client: () => f.manager.archiveAgentForClient(f.id),
      snapshot: () => f.manager.archiveSnapshot(f.id, f.record.updatedAt),
    };
    const archive = archives[entry]!();
    await expect(archive).rejects.toThrow(/companion|主 Agent/i);
    expect(cancel).not.toHaveBeenCalled();
    expect(await f.storage.get(f.id)).toEqual(before);
  },
);
test("cascade preflight vetoes before mutating the parent or protected descendant", async () => {
  const f = await setup();
  const parent = randomUUID();
  await f.storage.upsert({ ...f.record, id: parent });
  await f.storage.upsert({ ...f.record, labels: { [PARENT_AGENT_ID_LABEL]: parent } });
  await expect(f.manager.archiveAgentForClient(parent)).rejects.toThrow(/companion|主 Agent/i);
  expect((await f.storage.get(parent))?.archivedAt).toBeUndefined();
  expect((await f.storage.get(f.id))?.archivedAt).toBeUndefined();
});
test.each(["released", "retired"] as const)(
  "authoritative %s state allows archive despite stale metadata",
  async (state) => {
    const f = await setup();
    await f.storage.upsert({
      ...f.record,
      metadata: { "agent-dock-workbench.companion": { protected: true } },
    });
    await f.save(state);
    expect((await f.manager.archiveAgentForClient(f.id)).archivedAt).toEqual(expect.any(String));
  },
);

test("loaded main veto happens before cancellation, runtime close or storage mutation", async () => {
  const f = await setup();
  await f.manager.createAgentFromRecord(f.id);
  const cancel = vi.spyOn(f.manager, "cancelAgentRun");
  const close = vi.spyOn(f.manager, "closeAgent");
  const before = await f.storage.get(f.id);
  await expect(f.manager.archiveAgentForClient(f.id)).rejects.toThrow(/companion/i);
  expect(cancel).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(f.manager.getAgent(f.id)).not.toBeNull();
  expect(await f.storage.get(f.id)).toEqual(before);
});

test.each(["{invalid", JSON.stringify({ version: 1, companions: [], mainAgentId: 123 })])(
  "unreadable authority vetoes before cancellation: %s",
  async (contents) => {
    const f = await setup();
    await writeFile(
      join(f.home, "plugin-settings", "agent-dock-workbench", "data", "companion.json"),
      contents,
    );
    const cancel = vi.spyOn(f.manager, "cancelAgentRun");
    await expect(f.manager.archiveAgentForClient(f.id)).rejects.toThrow(/authority/i);
    expect(cancel).not.toHaveBeenCalled();
    expect((await f.storage.get(f.id))?.archivedAt).toBeUndefined();
  },
);

test("fresh adoption vetoes despite released metadata and a previously admitted state", async () => {
  const f = await setup();
  await f.save("released");
  await f.save("active");
  await expect(f.manager.archiveAgentForClient(f.id)).rejects.toThrow(/companion/i);
  expect((await f.storage.get(f.id))?.archivedAt).toBeUndefined();
});
