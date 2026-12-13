import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { openDaemonDatabase } from "../database/index.js";
import { ExecutionMesh, ExecutionMeshSchemaModule } from "./service.js";
import { PackageNodeCoordinator } from "./coordinator.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-lifecycle-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "state.sqlite");
  const database = openDaemonDatabase({
    path: file,
    modules: [ExecutionMeshSchemaModule],
    logger: pino({ level: "silent" }),
  });
  cleanup.push(() => database.close());
  let now = 1000;
  const mesh = new ExecutionMesh({ database, now: () => now });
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
    capabilities: [],
    heartbeatAt: now,
    revoked: false,
  });
  return {
    database,
    file,
    mesh,
    pin,
    advance: () => {
      now += 1001;
    },
  };
}
it("rejects a concurrent draining upgrade before invoking any second operation", async () => {
  const { database, file, mesh, pin } = await fixture();
  const secondDb = openDaemonDatabase({
    path: file,
    modules: [ExecutionMeshSchemaModule],
    logger: pino({ level: "silent" }),
  });
  cleanup.push(() => secondDb.close());
  const second = new ExecutionMesh({ database: secondDb, now: () => 1000 });
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const input = {
    nodeId: "node",
    principal: "alice",
    expectedVersion: "1",
    version: "2",
    platform: "darwin",
    arch: "arm64",
    digest: pin,
  };
  const first = mesh.upgrade(input, {
    install: async () => {
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    health: async () => true,
    rollback: async () => {},
  });
  await started;
  let called = false;
  try {
    await expect(
      second.upgrade(input, {
        install: async () => {
          called = true;
        },
        health: async () => true,
        rollback: async () => {},
      }),
    ).rejects.toThrow(/draining|upgrade.*pending/i);
    expect(called).toBe(false);
    expect(
      database.read((sql) =>
        sql.get<{ n: number }>("SELECT count(*) n FROM execution_mesh_upgrades"),
      )?.n,
    ).toBe(1);
  } finally {
    release();
    await first;
  }
});
it("stops expired packages through a fenced adapter before allowing replacement", async () => {
  const { database, mesh, pin, advance } = await fixture();
  const packages = new PackageNodeCoordinator({
    database,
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
  await packages.activate(lease, input, async () => input);
  advance();
  let stopped = 0;
  await packages.stop("node", "demo", "alice", async (identity) => {
    expect(identity).toMatchObject({ leaseId: lease.id, fence: lease.fence, digest: pin });
    stopped++;
    return { ...identity, absent: true };
  });
  expect(stopped).toBe(1);
  expect(packages.active("node", "demo", "alice")).toBeUndefined();
  const replacement = mesh.reserve({
    taskId: "install-demo",
    principal: "alice",
    pool: "pool",
    capabilities: [],
    cost: 1,
    ttlMs: 1000,
  });
  expect((await packages.activate(replacement, input, async () => input)).fence).toBeGreaterThan(
    lease.fence,
  );
});
it("automatically elects once when a primary expires across independent SQLite connections", async () => {
  const { mesh, file, pin, advance } = await fixture();
  mesh.elect("group", "primary", 1, "alice");
  mesh.discover({ group: "group", peer: "primary", principal: "alice", pin, ttlMs: 1000 });
  mesh.discover({ group: "group", peer: "backup", principal: "alice", pin, ttlMs: 5000 });
  advance();
  expect(mesh.electAfterPrimaryLoss("group", "alice")).toMatchObject({ center: "backup", term: 2 });
  const db = openDaemonDatabase({
    path: file,
    modules: [ExecutionMeshSchemaModule],
    logger: pino({ level: "silent" }),
  });
  cleanup.push(() => db.close());
  const second = new ExecutionMesh({ database: db, now: () => 2001 });
  expect(second.electAfterPrimaryLoss("group", "alice")).toMatchObject({
    center: "backup",
    term: 2,
  });
  expect(() => second.forward("group", 1, [], "backup", "alice")).toThrow(/term/i);
});
it("stops an actual child process when a retained package becomes outdated", async () => {
  const { database, mesh, pin } = await fixture();
  let version = "1.0.0";
  const packages = new PackageNodeCoordinator({
    database,
    mesh,
    resolve: () => ({ id: "demo", version, digest: pin }),
  });
  const lease = mesh.reserve({
    taskId: "install-demo",
    principal: "alice",
    pool: "pool",
    capabilities: [],
    cost: 1,
    ttlMs: 1000,
  });
  const child = spawn(
    process.execPath,
    ["-e", "process.stdout.write('ready');setInterval(()=>{},1000)"],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const exited = once(child, "exit");
  cleanup.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  });
  await once(child.stdout!, "data");
  await packages.activate(
    lease,
    { packageId: "demo", version, digest: pin, platform: "darwin", arch: "arm64" },
    async (input) => input,
  );
  version = "2.0.0";
  expect(() => packages.active("node", "demo", "alice")).toThrow(/outdated/i);
  expect(
    await packages.stopStale("alice", async (identity) => {
      child.kill("SIGTERM");
      await exited;
      return { ...identity, absent: true };
    }),
  ).toBe(1);
  expect(child.signalCode).toBe("SIGTERM");
  expect(packages.active("node", "demo", "alice")).toBeUndefined();
});
