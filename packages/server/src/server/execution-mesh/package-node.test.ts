import { afterEach, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { ExecutionMesh, ExecutionMeshSchemaModule } from "./service.js";
import { createPackageNodeCoordinator, type PackageOperationIdentity } from "./coordinator.js";

const cleanup: Array<() => void> = [];
afterEach(() =>
  cleanup
    .splice(0)
    .toReversed()
    .forEach((close) => close()),
);
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-package-node-test-"));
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
    capabilities: [],
    heartbeatAt: 1000,
    revoked: false,
  });
  return { db, mesh, pin, advance: () => void (now += 1001) };
}

it("production factory wires resolve/install/stop and enumerates the package ledger", async () => {
  const { db, mesh, pin } = await fixture();
  let stopped = false;
  const ports = {
    resolve: () => ({ id: "demo", version: "1.0.0", digest: pin }),
    install: async (input: {
      packageId: string;
      version: string;
      digest: string;
      platform: "darwin" | "linux" | "win32";
      arch: "arm64" | "x64";
    }) => input,
    stop: async (identity: PackageOperationIdentity) => {
      stopped = true;
      return { ...identity, absent: true };
    },
  };
  const coordinator = createPackageNodeCoordinator({ database: db, mesh, ports });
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
  await expect(coordinator.activate(lease, input, ports.install)).resolves.toMatchObject({
    nodeId: "node",
    packageId: "demo",
    version: "1.0.0",
  });
  expect(coordinator.list("node", "alice")).toEqual([
    expect.objectContaining({ packageId: "demo", state: "active", version: "1.0.0" }),
  ]);
  expect(() => coordinator.list("unknown-node", "alice")).toThrow(/identity denied/i);
  await coordinator.stop("node", "demo", "alice", ports.stop);
  expect(stopped).toBe(true);
  expect(coordinator.list("node", "alice")).toEqual([
    expect.objectContaining({ packageId: "demo", state: "absent" }),
  ]);
});
