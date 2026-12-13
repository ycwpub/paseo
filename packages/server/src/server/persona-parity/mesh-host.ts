import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  PersonaMeshResumeSchema,
  PersonaMeshForwardSchema,
  type PersonaJson,
} from "@getpaseo/protocol/persona-rpc";
import { assertBoundedJson } from "@getpaseo/protocol/extension-compatibility";
import type { DaemonDatabase, SchemaModule } from "../database/index.js";
import type { ToolHosts } from "../agent/host-operations/index.js";
import { ExecutionMesh } from "../execution-mesh/index.js";
import { MeshContinuation, type MeshTransport } from "../execution-mesh/continuation.js";
import { RuntimeBridge, type RuntimeAdapter } from "../execution-mesh/runtime.js";
import { LeaseRuntimeCoordinator } from "../execution-mesh/coordinator.js";
import type { PersonaAuthority } from "./runtime.js";

export const enrolledHostPin = (serverId: string) =>
  `sha256:${createHash("sha256").update(`paseo-enrolled-host:${serverId}`).digest("hex")}`;
export const meshHostSchema: SchemaModule = {
  name: "persona_mesh_host",
  migrations: [
    {
      up(sql) {
        sql.exec(`
  CREATE TABLE persona_mesh_sessions(owner TEXT NOT NULL,id TEXT NOT NULL,cursor INTEGER NOT NULL,updated INTEGER NOT NULL,retired INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,id));
  CREATE TABLE persona_mesh_effects(owner TEXT NOT NULL,session TEXT NOT NULL,id TEXT NOT NULL,fingerprint TEXT NOT NULL,state TEXT NOT NULL,result TEXT,PRIMARY KEY(owner,session,id));`);
      },
    },
  ],
};
function requireOwner(authority: PersonaAuthority) {
  if (
    authority.principalId !== "owner" ||
    !authority.allows("daemon.read") ||
    !authority.allows("daemon.manage") ||
    !authority.allows("workspace.write")
  )
    throw Object.assign(new Error("Live enrolled owner execution authority required"), {
      code: "FORBIDDEN",
    });
}

/** The route authenticates credentials; wire payloads supply no authority or connection material. */
export class EnrolledMeshReceiver {
  constructor(
    readonly options: {
      database: DaemonDatabase;
      mesh: ExecutionMesh;
      identity: () => Promise<string>;
      adapter: (authority: PersonaAuthority) => RuntimeAdapter;
      now?: () => number;
    },
  ) {}
  private now() {
    return (this.options.now ?? Date.now)();
  }
  async resume(authority: PersonaAuthority, raw: unknown) {
    requireOwner(authority);
    const frame = PersonaMeshResumeSchema.parse(raw);
    const nodeId = await this.options.identity();
    requireOwner(authority);
    const accepted = this.options.database.write((sql) => {
      const row = sql.get<{ cursor: number; updated: number; retired: number }>(
        "SELECT * FROM persona_mesh_sessions WHERE owner=? AND id=?",
        authority.principalId,
        frame.sessionId,
      );
      if (!row) {
        if (frame.cursor !== 0) return false;
        if (sql.get<{ n: number }>("SELECT COUNT(*) n FROM persona_mesh_sessions")!.n >= 4096)
          throw new Error("Continuation capacity exceeded");
        sql.run(
          "INSERT INTO persona_mesh_sessions(owner,id,cursor,updated) VALUES(?,?,0,?)",
          authority.principalId,
          frame.sessionId,
          this.now(),
        );
        return true;
      }
      if (row.retired || this.now() - row.updated >= 60000 || frame.cursor > row.cursor)
        return false;
      sql.run(
        "UPDATE persona_mesh_sessions SET updated=? WHERE owner=? AND id=?",
        this.now(),
        authority.principalId,
        frame.sessionId,
      );
      return true;
    });
    return { ...frame, accepted, nodeId, pin: enrolledHostPin(nodeId) };
  }
  async reset(authority: PersonaAuthority, raw: unknown) {
    requireOwner(authority);
    const old = PersonaMeshResumeSchema.parse(raw);
    this.options.database.write((sql) => {
      sql.run(
        "UPDATE persona_mesh_sessions SET retired=1 WHERE owner=? AND id=?",
        authority.principalId,
        old.sessionId,
      );
      sql.run(
        "UPDATE persona_mesh_effects SET state='unknown' WHERE owner=? AND session=? AND state='pending'",
        authority.principalId,
        old.sessionId,
      );
    });
    const frame = { sessionId: randomUUID(), cursor: 0 };
    await this.resume(authority, frame);
    return frame;
  }
  async forward(authority: PersonaAuthority, raw: unknown) {
    requireOwner(authority);
    const input = PersonaMeshForwardSchema.parse(raw);
    assertBoundedJson(input);
    const nodeId = await this.options.identity();
    const { frame } = input,
      payload = frame.payload;
    const authorize = () => {
      requireOwner(authority);
      this.options.mesh.forward(
        frame.group,
        frame.term,
        frame.route,
        nodeId,
        authority.principalId,
      );
      if (payload.kind !== "reserve") {
        const lease = this.options.mesh.validateLease(
          payload.leaseId,
          payload.fence,
          authority.principalId,
        );
        if (lease.nodeId !== nodeId) throw new Error("Lease is not bound to this enrolled host");
      }
      const session = this.options.database.read((sql) =>
        sql.get<{ retired: number; updated: number }>(
          "SELECT * FROM persona_mesh_sessions WHERE owner=? AND id=?",
          authority.principalId,
          input.sessionId,
        ),
      );
      if (!session || session.retired || this.now() - session.updated >= 60000)
        throw new Error("Continuation retired or expired");
    };
    authorize();
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const prior = this.options.database.write((sql) => {
      const old = sql.get<{ fingerprint: string; state: string; result: string | null }>(
        "SELECT * FROM persona_mesh_effects WHERE owner=? AND session=? AND id=?",
        authority.principalId,
        input.sessionId,
        frame.operationId,
      );
      if (old) {
        if (old.fingerprint !== fingerprint) throw new Error("Operation identity changed");
        if (old.state !== "completed")
          throw new Error("Prior effect outcome unknown; no replay permitted");
        return old;
      }
      sql.run(
        "INSERT INTO persona_mesh_effects VALUES(?,?,?,?,'pending',NULL)",
        authority.principalId,
        input.sessionId,
        frame.operationId,
        fingerprint,
      );
      return null;
    });
    if (prior) return JSON.parse(prior.result!);
    try {
      const bridge = new RuntimeBridge({
        database: this.options.database,
        adapters: { paseo: this.options.adapter(authority) },
      });
      const coordinator = new LeaseRuntimeCoordinator(this.options.mesh, bridge, { paseo: nodeId });
      let result: unknown;
      if (payload.kind === "reserve") {
        result = this.options.mesh.reserve({
          ...payload.request,
          principal: authority.principalId,
        });
      } else {
        const lease = this.options.mesh.validateLease(
          payload.leaseId,
          payload.fence,
          authority.principalId,
        );
        result =
          payload.kind === "history"
            ? await coordinator.history(
                lease,
                "paseo",
                payload.sessionId,
                authority.principalId,
                payload.query,
              )
            : await coordinator.mutate(lease, {
                ...payload.command,
                principal: authority.principalId,
              });
      }
      authorize();
      assertBoundedJson(result);
      this.options.database.write((sql) => {
        sql.run(
          "UPDATE persona_mesh_effects SET state='completed',result=? WHERE owner=? AND session=? AND id=? AND state='pending'",
          JSON.stringify(result ?? null),
          authority.principalId,
          input.sessionId,
          frame.operationId,
        );
        sql.run(
          "UPDATE persona_mesh_sessions SET cursor=cursor+1,updated=? WHERE owner=? AND id=?",
          this.now(),
          authority.principalId,
          input.sessionId,
        );
      });
      return result;
    } catch (error) {
      this.options.database.write((sql) =>
        sql.run(
          "UPDATE persona_mesh_effects SET state='unknown' WHERE owner=? AND session=? AND id=?",
          authority.principalId,
          input.sessionId,
          frame.operationId,
        ),
      );
      throw error;
    }
  }
}

export function enrolledMeshContinuation(options: {
  authority: PersonaAuthority;
  input: unknown;
  hosts: () => ToolHosts;
  mesh: ExecutionMesh;
}) {
  requireOwner(options.authority);
  const input = z
    .strictObject({
      connectionId: z.string().min(1).max(128),
      nodeId: z.string().min(1).max(128),
      sessionId: z.string().min(1).max(128),
      group: z.string().min(1).max(128),
    })
    .parse(options.input);
  const pin = enrolledHostPin(input.nodeId);
  const registered = options.mesh
    .nodes(options.authority.principalId)
    .find((n) => n.id === input.nodeId && !n.revoked && n.pin === pin);
  if (!registered) throw new Error("Mesh node is not pinned to its enrolled host identity");
  return new MeshContinuation({
    nodeId: input.nodeId,
    principal: options.authority.principalId,
    pin,
    sessionId: input.sessionId,
    choosePath: () => options.mesh.choosePath(input.nodeId, options.authority.principalId),
    primaryLost: () => {
      options.mesh.electAfterPrimaryLoss(input.group, options.authority.principalId);
    },
    authorizeForward: (frame) => {
      requireOwner(options.authority);
      if (frame.group !== input.group) throw new Error("Connection group changed");
      options.mesh.forward(
        frame.group,
        frame.term,
        frame.route,
        input.nodeId,
        options.authority.principalId,
      );
    },
    port: {
      async open(path, signal) {
        const directory = await options.hosts().directory();
        requireOwner(options.authority);
        const host = directory.hosts.find(
          (h) =>
            h.serverId === path.nodeId &&
            h.enabled &&
            h.status === "online" &&
            h.source.id === "owner",
        );
        if (!host || path.pin !== enrolledHostPin(host.serverId!))
          throw new Error("Enrolled host removed, offline or identity changed");
        const lifetime = new AbortController();
        const liveSignal = AbortSignal.any([signal, lifetime.signal]);
        let frame = { sessionId: input.sessionId, cursor: 0 };
        const request = async (operation: string, data: unknown) => {
          requireOwner(options.authority);
          const current = (await options.hosts().directory()).hosts.find(
            (h) =>
              h.registrationId === host.registrationId &&
              h.serverId === path.nodeId &&
              h.enabled &&
              h.status === "online" &&
              h.source.id === "owner",
          );
          if (!current) throw new Error("Enrolled host authority ended");
          return options
            .hosts()
            .use(
              path.nodeId,
              (client) => client.personaMutate("execution-mesh", operation, data as PersonaJson),
              liveSignal,
            );
        };
        return {
          nodeId: path.nodeId,
          pin: path.pin,
          close: async () => {
            lifetime.abort();
          },
          resume: async (next) => {
            frame = next;
            return z
              .object({
                ...PersonaMeshResumeSchema.shape,
                accepted: z.boolean(),
                nodeId: z.string(),
                pin: z.string(),
              })
              .parse(await request("host.resume", next));
          },
          forward: (data) => request("host.forward", { sessionId: frame.sessionId, frame: data }),
          reset: async () => {
            frame = PersonaMeshResumeSchema.parse(await request("host.reset", frame));
            return frame;
          },
        } as MeshTransport & { reset(): Promise<typeof frame> };
      },
      reset: (transport) =>
        (
          transport as MeshTransport & { reset(): Promise<{ sessionId: string; cursor: number }> }
        ).reset(),
    },
  });
}
