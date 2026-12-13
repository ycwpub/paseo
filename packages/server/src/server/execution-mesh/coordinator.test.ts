import { afterEach, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { ExecutionMesh, ExecutionMeshSchemaModule } from "./service.js";
import { RuntimeBridge } from "./runtime.js";
import { LeaseRuntimeCoordinator, PackageNodeCoordinator } from "./coordinator.js";

const cleanup: Array<() => void> = [];
afterEach(() =>
  cleanup
    .splice(0)
    .toReversed()
    .forEach((close) => close()),
);
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-coordinator-test-"));
  const file = path.join(root, "state.sqlite");
  const db = openDaemonDatabase({
    path: file,
    modules: [ExecutionMeshSchemaModule],
    logger: pino({ level: "silent" }),
  });
  cleanup.push(() => db.close());
  let now = 1000;
  const mesh = new ExecutionMesh({ database: db, now: () => now });
  const pin = `sha256:${"a".repeat(64)}`;
  mesh.registerNode({
    id: "node",
    principal: "alice",
    pin,
    pool: "pool",
    platform: "darwin",
    arch: "arm64",
    capacity: 1,
    quota: 10,
    version: "1",
    capabilities: ["acp"],
    heartbeatAt: 1000,
    revoked: false,
  });
  return {
    db,
    file,
    mesh,
    pin,
    advance: () => {
      now += 1001;
    },
  };
}
it("competes through two independent SQLite connections and fences expired holders", async () => {
  const { db, file, mesh, advance } = await fixture();
  const secondDb = openDaemonDatabase({
    path: file,
    modules: [ExecutionMeshSchemaModule],
    logger: pino({ level: "silent" }),
  });
  cleanup.push(() => secondDb.close());
  const second = new ExecutionMesh({ database: secondDb, now: () => 1000 });
  const req = {
    taskId: "session",
    principal: "alice",
    pool: "pool",
    capabilities: ["acp"],
    cost: 1,
    ttlMs: 1000,
  };
  const lease = mesh.reserve(req);
  expect(second.reserve(req).id).toBe(lease.id);
  expect(() => second.reserve({ ...req, taskId: "other" })).toThrow(/capacity|eligible/i);
  expect(
    db.read((sql) =>
      sql.get<{ n: number }>("SELECT count(*) n FROM execution_mesh_leases WHERE active=1"),
    )?.n,
  ).toBe(1);
  advance();
  expect(() => mesh.validateLease(lease.id, lease.fence, "alice")).toThrow(/lease/i);
});
it("guards runtime effects with live node/session leases and records revoke during a call as unknown", async () => {
  const { db, mesh } = await fixture();
  let calls = 0;
  const runtime = new RuntimeBridge({
    database: db,
    adapters: {
      acp: {
        capabilities: ["prompt"],
        inspect: async () => ({ revision: 1, owner: "alice", takeover: false }),
        history: async () => [],
        mutate: async () => {
          calls++;
          mesh.revokeNode("node");
          return { sent: true };
        },
      },
    },
  });
  const coordinator = new LeaseRuntimeCoordinator(mesh, runtime, {
    acp: "node",
  });
  const lease = mesh.reserve({
    taskId: "session",
    principal: "alice",
    pool: "pool",
    capabilities: ["acp"],
    cost: 1,
    ttlMs: 1000,
  });
  const command = {
    id: "mutation",
    adapter: "acp",
    sessionId: "session",
    principal: "alice",
    method: "prompt" as const,
    expectedRevision: 1,
    params: {},
  };
  expect((await coordinator.mutate(lease, command)).state).toBe("unknown");
  expect(calls).toBe(1);
  await expect(coordinator.mutate(lease, { ...command, id: "again" })).rejects.toThrow();
});
it("leases package identities and verifies observed digest/platform before activation", async () => {
  const { db, mesh, pin } = await fixture();
  const packages = new PackageNodeCoordinator({
    database: db,
    mesh,
    resolve: () => ({ id: "demo", version: "1.0.0", digest: pin }),
  });
  const lease = mesh.reserve({
    taskId: "install-demo",
    principal: "alice",
    pool: "pool",
    capabilities: [],
    cost: 1,
    ttlMs: 1000,
  });
  const input = {
    packageId: "demo",
    version: "1.0.0",
    digest: pin,
    platform: "darwin" as const,
    arch: "arm64" as const,
  };
  await expect(
    packages.activate(lease, input, async () => ({
      ...input,
      digest: `sha256:${"b".repeat(64)}`,
    })),
  ).rejects.toThrow(/identity/i);
  packages.reconcile("node", "demo", "alice", "absent", {
    version: "1.0.0",
    digest: pin,
  });
  expect(await packages.activate(lease, input, async () => input)).toMatchObject({
    nodeId: "node",
    version: "1.0.0",
  });
  mesh.revokeNode("node");
  expect(() => packages.active("node", "demo", "alice")).toThrow();
});
it("rolls an upgrade back when observed node/digest identity does not match", async () => {
  const { db, mesh, pin } = await fixture();
  let version = "1";
  let rolledBack = false;
  const coordinator = new PackageNodeCoordinator({
    database: db,
    mesh,
    resolve: () => undefined,
  });
  const result = await coordinator.upgradeVerified(
    {
      nodeId: "node",
      principal: "alice",
      expectedVersion: "1",
      version: "2",
      platform: "darwin",
      arch: "arm64",
      digest: `sha256:${"b".repeat(64)}`,
    },
    {
      previousDigest: pin,
      install: async (target) => {
        version = target;
      },
      inspect: async () => ({
        nodeId: "node",
        version,
        digest: pin,
        pin,
        platform: "darwin",
        arch: "arm64",
        healthy: true,
      }),
      rollback: async (target) => {
        version = target;
        rolledBack = true;
      },
    },
  );
  expect(result.state).toBe("rolled_back");
  expect(rolledBack).toBe(true);
  expect(mesh.nodes("alice")[0]?.version).toBe("1");
});
