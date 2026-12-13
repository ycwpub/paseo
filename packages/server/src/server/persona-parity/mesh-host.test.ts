import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { personaParitySchemas } from "./runtime.js";
import { ExecutionMesh } from "../execution-mesh/index.js";
import * as host from "./mesh-host.js";

test("host continuation persists original effects and rejects stale fences and supplied authority", async () => {
  const root = mkdtempSync(join(tmpdir(), "mesh-host-"));
  let db = openDaemonDatabase({
    path: join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  const authority = { principalId: "owner", allows: () => true };
  let count = 0;
  const make = () =>
    new host.EnrolledMeshReceiver({
      database: db,
      mesh: new ExecutionMesh({ database: db }),
      identity: async () => "node",
      adapter: () => ({
        capabilities: ["prompt"],
        inspect: async () => ({ revision: 1, owner: "owner", takeover: false }),
        history: async () => [],
        mutate: async () => {
          count++;
          return { sent: true };
        },
      }),
    });
  try {
    let receiver = make();
    const mesh = receiver.options.mesh;
    mesh.registerNode({
      id: "node",
      principal: "owner",
      pin: host.enrolledHostPin("node"),
      pool: "pool",
      platform: "linux",
      arch: "x64",
      capacity: 2,
      quota: 10,
      version: "1",
      capabilities: ["prompt"],
      heartbeatAt: Date.now(),
      revoked: false,
    });
    mesh.elect("group", "node", 1, "owner");
    mesh.discover({
      group: "group",
      principal: "owner",
      peer: "node",
      pin: host.enrolledHostPin("node"),
      ttlMs: 300000,
    });
    const lease = mesh.reserve({
      principal: "owner",
      pool: "pool",
      taskId: "original",
      capabilities: ["prompt"],
      cost: 1,
      ttlMs: 300000,
    });
    expect(await receiver.resume(authority, { sessionId: "session", cursor: 0 })).toMatchObject({
      accepted: true,
      nodeId: "node",
    });
    const frame = {
      operationId: "operation",
      group: "group",
      term: 1,
      route: ["source"],
      payload: {
        kind: "mutate",
        leaseId: lease.id,
        fence: lease.fence,
        command: {
          id: "operation",
          adapter: "paseo",
          sessionId: "original",
          method: "prompt",
          expectedRevision: 1,
          params: { text: "test" },
        },
      },
    };
    expect(await receiver.forward(authority, { sessionId: "session", frame })).toMatchObject({
      result: { sent: true },
      state: "completed",
    });
    db.close();
    db = openDaemonDatabase({
      path: join(root, "daemon.db"),
      modules: personaParitySchemas,
      logger: pino({ level: "silent" }),
    });
    receiver = make();
    expect(await receiver.forward(authority, { sessionId: "session", frame })).toMatchObject({
      result: { sent: true },
      state: "completed",
    });
    expect(count).toBe(1);
    receiver.options.mesh.release(lease.id, lease.fence, "owner");
    await expect(receiver.forward(authority, { sessionId: "session", frame })).rejects.toThrow();
    await expect(
      receiver.resume(authority, { sessionId: "session", cursor: 0, token: "untrusted" }),
    ).rejects.toThrow();
    await expect(
      receiver.resume(
        { principalId: "device:fake", allows: () => true },
        { sessionId: "other", cursor: 0 },
      ),
    ).rejects.toThrow();
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
