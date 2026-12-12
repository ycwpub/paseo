import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage, type StoredAgentRecord } from "./agent-storage.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { writeJsonFileAtomic } from "../atomic-file.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setup(options?: ConstructorParameters<typeof AgentStorage>[2]) {
  const directory = await mkdtemp(join(tmpdir(), "agent-parent-"));
  const logger = createTestLogger();
  const storage = new AgentStorage(join(directory, "agents"), logger, options);
  const manager = new AgentManager({
    registry: storage,
    clients: { pi: createTestAgentClient("pi") },
    logger,
  });
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const [oldParent, successor, child] = ids;
  for (const id of ids) {
    const record: StoredAgentRecord = {
      id,
      provider: "pi",
      cwd: directory,
      workspaceId: "workspace",
      createdAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
      labels: id === child ? { [PARENT_AGENT_ID_LABEL]: oldParent } : {},
      metadata: {},
      lastStatus: "idle",
      config: null,
    };
    await storage.upsert(record);
  }
  cleanups.push(async () => {
    for (const id of ids) await manager.closeAgent(id);
    await manager.flush();
    await storage.flush();
    await rm(directory, { recursive: true, force: true });
  });
  const address = (agentId: string) => ({ serverId: "host", agentId });
  const transfer = () =>
    manager.setParent(child, address(successor), {
      serverId: "host",
      expectedParent: address(oldParent),
    });
  return { directory, logger, storage, manager, oldParent, successor, child, address, transfer };
}

test("persists the native edge, broadcasts unloaded agents, and survives restart", async () => {
  const f = await setup();
  const updates: string[] = [];
  const unsubscribe = f.manager.subscribe((event) => {
    if (event.type === "agent_state") updates.push(event.agent.id);
  });
  await f.transfer();
  unsubscribe();
  const restarted = new AgentStorage(join(f.directory, "agents"), f.logger);
  expect((await restarted.get(f.child))?.labels).toEqual({
    [PARENT_AGENT_ID_LABEL]: f.successor,
    [PARENT_SERVER_ID_LABEL]: "host",
  });
  expect(updates).toContain(f.child);
  await expect(f.transfer()).rejects.toThrow(/parent.*changed|compare/i);
});

test("guards null expected parent and detaches durably", async () => {
  const f = await setup();
  await expect(
    f.manager.setParent(f.child, null, { serverId: "host", expectedParent: null }),
  ).rejects.toThrow(/parent.*changed|compare/i);
  await f.manager.setParent(f.child, null, {
    serverId: "host",
    expectedParent: f.address(f.oldParent),
  });
  expect((await f.storage.get(f.child))?.labels).toEqual({});
});

test.each(["missing", "archived", "workspace", "crosshost", "self", "cycle"])(
  "rejects %s parent without changing the edge",
  async (reason) => {
    const f = await setup();
    let parent = f.address(f.successor);
    const record = (await f.storage.get(f.successor))!;
    if (reason === "missing") parent = f.address(randomUUID());
    if (reason === "archived") await f.storage.upsert({ ...record, archivedAt: record.updatedAt });
    if (reason === "workspace") await f.storage.upsert({ ...record, workspaceId: "other" });
    if (reason === "crosshost") parent = { ...parent, serverId: "other" };
    if (reason === "self") parent = f.address(f.child);
    if (reason === "cycle")
      await f.storage.upsert({ ...record, labels: { [PARENT_AGENT_ID_LABEL]: f.child } });
    await expect(
      f.manager.setParent(f.child, parent, {
        serverId: "host",
        expectedParent: f.address(f.oldParent),
      }),
    ).rejects.toThrow();
    expect((await f.storage.get(f.child))?.labels[PARENT_AGENT_ID_LABEL]).toBe(f.oldParent);
  },
);

test("concurrent opposing parent changes cannot create a cycle", async () => {
  const f = await setup();
  const results = await Promise.allSettled([
    f.manager.setParent(f.oldParent, f.address(f.successor), {
      serverId: "host",
      expectedParent: null,
    }),
    f.manager.setParent(f.successor, f.address(f.oldParent), {
      serverId: "host",
      expectedParent: null,
    }),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
});

test("transfer before predecessor archive excludes the child from cascade", async () => {
  const f = await setup();
  await f.transfer();
  await f.manager.archiveAgent(f.oldParent);
  expect((await f.storage.get(f.child))?.archivedAt).toBeUndefined();
  expect((await f.storage.get(f.child))?.labels[PARENT_AGENT_ID_LABEL]).toBe(f.successor);
});

test("archive winning first prevents transfer from evading its cascade", async () => {
  const f = await setup();
  await f.manager.archiveAgent(f.oldParent);
  await expect(f.transfer()).rejects.toThrow(/archiv/i);
  expect((await f.storage.get(f.child))?.archivedAt).toBeTruthy();
});

test("an archived ancestor prevents escape before its descendant cascade reaches the child", async () => {
  const f = await setup();
  const old = (await f.storage.get(f.oldParent))!;
  const root = randomUUID();
  await f.storage.upsert({ ...old, id: root });
  await f.storage.upsert({ ...old, labels: { [PARENT_AGENT_ID_LABEL]: root } });
  const entered = gate();
  const release = gate();
  const original = f.storage.listActive.bind(f.storage);
  vi.spyOn(f.storage, "listActive").mockImplementation(async () => {
    // Prearchive admission also lists descendants; pause only the committed cascade.
    if ((await f.storage.get(root))?.archivedAt) {
      entered.resolve();
      await release.promise;
    }
    return original();
  });
  const archive = f.manager.archiveAgent(root);
  await entered.promise;
  try {
    await expect(f.transfer()).rejects.toThrow(/ancestor.*archiv/i);
  } finally {
    release.resolve();
    await archive;
  }
  expect((await f.storage.get(f.child))?.archivedAt).toBeTruthy();
});

test("a durable write failure does not change the live native edge", async () => {
  let fail = false;
  const f = await setup({
    writeJsonFile: async (file, record) => {
      if (fail) throw new Error("disk full");
      await writeJsonFileAtomic(file, record);
    },
  });
  const live = await f.manager.createAgent({ provider: "pi", cwd: f.directory }, randomUUID(), {
    workspaceId: "workspace",
    labels: { [PARENT_AGENT_ID_LABEL]: f.oldParent },
  });
  const session = live.session;
  const labels = { ...live.labels };
  fail = true;
  await expect(
    f.manager.setParent(live.id, f.address(f.successor), {
      serverId: "host",
      expectedParent: f.address(f.oldParent),
    }),
  ).rejects.toThrow("disk full");
  expect(live.labels).toEqual(labels);
  expect(live.session).toBe(session);
  fail = false;
  const restarted = new AgentStorage(join(f.directory, "agents"), f.logger);
  expect((await restarted.get(live.id))?.labels).toEqual(labels);
  await f.manager.closeAgent(live.id);
});

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a live snapshot queued during durable transfer cannot restore stale parent labels", async () => {
  const entered = gate();
  const release = gate();
  let transferringId: string | undefined;
  const f = await setup({
    writeJsonFile: async (file, record) => {
      if (record.id === transferringId && record.labels[PARENT_AGENT_ID_LABEL] !== f.oldParent) {
        entered.resolve();
        await release.promise;
      }
      await writeJsonFileAtomic(file, record);
    },
  });
  const created = await f.manager.createAgent({ provider: "pi", cwd: f.directory }, randomUUID(), {
    workspaceId: "workspace",
    labels: { [PARENT_AGENT_ID_LABEL]: f.oldParent, custom: "retained" },
  });
  transferringId = created.id;
  const transfer = f.manager.setParent(created.id, f.address(f.successor), {
    serverId: "host",
    expectedParent: f.address(f.oldParent),
  });
  await entered.promise;
  f.manager.notifyAgentState(created.id);
  release.resolve();
  await transfer;
  await f.manager.flush();
  await f.storage.flush();
  const restarted = new AgentStorage(join(f.directory, "agents"), f.logger);
  expect((await restarted.get(created.id))?.labels).toEqual({
    [PARENT_AGENT_ID_LABEL]: f.successor,
    [PARENT_SERVER_ID_LABEL]: "host",
    custom: "retained",
  });
  await f.manager.closeAgent(created.id);
});

test("an overlapping archive waits for durable transfer and rechecks cascade edges", async () => {
  const f = await setup();
  const entered = gate();
  const release = gate();
  const original = f.storage.setParent.bind(f.storage);
  vi.spyOn(f.storage, "setParent").mockImplementationOnce(async (...args) => {
    entered.resolve();
    await release.promise;
    return original(...args);
  });
  const transfer = f.transfer();
  await entered.promise;
  const archive = f.manager.archiveAgent(f.oldParent);
  release.resolve();
  await Promise.all([transfer, archive]);
  expect((await f.storage.get(f.child))?.archivedAt).toBeUndefined();
  expect((await f.storage.get(f.child))?.labels[PARENT_AGENT_ID_LABEL]).toBe(f.successor);
});

test("an overlapping transfer yields to archive marking without deadlocking cascade", async () => {
  const f = await setup();
  const entered = gate();
  const release = gate();
  const original = f.storage.upsert.bind(f.storage);
  vi.spyOn(f.storage, "upsert").mockImplementation(async (record, options) => {
    if (record.id === f.oldParent && record.archivedAt) {
      entered.resolve();
      await release.promise;
    }
    return original(record, options);
  });
  const archive = f.manager.archiveAgent(f.oldParent);
  await entered.promise;
  const transfer = expect(f.transfer()).rejects.toThrow(/archiv/i);
  release.resolve();
  await Promise.all([archive, transfer]);
  expect((await f.storage.get(f.child))?.archivedAt).toBeTruthy();
});

test("guarded retirement refuses native children and succeeds after transfer", async () => {
  const f = await setup();
  await expect(
    f.manager.archiveAgentForClient(f.oldParent, { requireNoChildren: true }),
  ).rejects.toThrow("still has children");
  expect((await f.storage.get(f.oldParent))?.archivedAt).toBeUndefined();
  expect((await f.storage.get(f.child))?.archivedAt).toBeUndefined();
  await f.transfer();
  await f.manager.archiveAgentForClient(f.oldParent, { requireNoChildren: true });
  expect((await f.storage.get(f.oldParent))?.archivedAt).toBeTruthy();
  expect((await f.storage.get(f.child))?.archivedAt).toBeUndefined();
});

test("a late parent CAS, legacy label update and child registration cannot bypass guarded retirement", async () => {
  const f = await setup();
  await f.transfer();
  const live = await f.manager.createAgent({ provider: "pi", cwd: f.directory }, randomUUID(), {
    workspaceId: "workspace",
  });
  const entered = gate();
  const release = gate();
  const original = f.storage.upsert.bind(f.storage);
  vi.spyOn(f.storage, "upsert").mockImplementation(async (record, options) => {
    if (record.id === f.oldParent && record.archivedAt) {
      entered.resolve();
      await release.promise;
    }
    return original(record, options);
  });
  const archive = f.manager.archiveAgentForClient(f.oldParent, { requireNoChildren: true });
  await entered.promise;
  const cas = expect(
    f.manager.setParent(f.child, f.address(f.oldParent), {
      serverId: "host",
      expectedParent: f.address(f.successor),
    }),
  ).rejects.toThrow(/archiv/i);
  const labels = expect(
    f.manager.setLabels(live.id, { [PARENT_AGENT_ID_LABEL]: f.oldParent }),
  ).rejects.toThrow(/archiv/i);
  const create = expect(
    f.manager.createAgent({ provider: "pi", cwd: f.directory }, randomUUID(), {
      workspaceId: "workspace",
      labels: { [PARENT_AGENT_ID_LABEL]: f.oldParent },
    }),
  ).rejects.toThrow(/archiv/i);
  release.resolve();
  await Promise.all([archive, cas, labels, create]);
  expect((await f.storage.get(f.child))?.archivedAt).toBeUndefined();
  expect(live.labels[PARENT_AGENT_ID_LABEL]).toBeUndefined();
  await f.manager.closeAgent(live.id);
});

test("live transfer preserves runtime, stop state, permissions, queue and timeline", async () => {
  const f = await setup();
  const live = await f.manager.createAgent({ provider: "pi", cwd: f.directory }, randomUUID(), {
    workspaceId: "workspace",
    labels: { [PARENT_AGENT_ID_LABEL]: f.oldParent },
  });
  const before = {
    session: live.session,
    lifecycle: live.lifecycle,
    permissions: live.pendingPermissions,
    queue: await f.manager.listQueuedInputs(live.id),
    history: await f.manager.fetchTimeline(live.id),
  };
  await f.manager.setParent(live.id, f.address(f.successor), {
    serverId: "host",
    expectedParent: f.address(f.oldParent),
  });
  expect(live.session).toBe(before.session);
  expect(live.lifecycle).toBe(before.lifecycle);
  expect(live.pendingPermissions).toEqual(before.permissions);
  expect(await f.manager.listQueuedInputs(live.id)).toEqual(before.queue);
  expect(await f.manager.fetchTimeline(live.id)).toEqual(before.history);
  await f.manager.closeAgent(live.id);
});
