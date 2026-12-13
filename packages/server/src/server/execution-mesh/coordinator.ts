import { z } from "zod";
import type { DaemonDatabase } from "../database/index.js";
import {
  ExtensionIdSchema,
  ExtensionVersionSchema,
  ExtensionDigestSchema,
} from "../../../../protocol/src/extension-compatibility.js";
import type { MeshMutation, MeshHistoryQuery } from "../../../../protocol/src/execution-mesh.js";
import { ExecutionMesh, deadline, type MeshLease } from "./service.js";
import { RuntimeBridge } from "./runtime.js";

export class LeaseRuntimeCoordinator {
  constructor(
    private readonly mesh: ExecutionMesh,
    private readonly runtime: RuntimeBridge,
    private readonly adapters: Record<string, string>,
  ) {
    if (Object.keys(adapters).length > 64) throw new Error("Adapter binding limit");
  }
  private guard(lease: MeshLease, adapter: string, session: string, principal: string) {
    const current = this.mesh.validateLease(lease.id, lease.fence, principal);
    if (
      this.adapters[adapter] !== current.nodeId ||
      current.taskId !== session ||
      current.nodeId !== lease.nodeId ||
      current.principal !== lease.principal
    )
      throw new Error("Runtime node/session lease denied");
  }
  mutate(lease: MeshLease, command: MeshMutation) {
    return this.runtime.mutate(command, () =>
      this.guard(lease, command.adapter, command.sessionId, command.principal),
    );
  }
  async history(
    lease: MeshLease,
    adapter: string,
    session: string,
    principal: string,
    query: MeshHistoryQuery,
  ) {
    this.guard(lease, adapter, session, principal);
    const result = await this.runtime.history(adapter, session, principal, query);
    this.guard(lease, adapter, session, principal);
    return result;
  }
}
const packageSchema = z
  .object({
    packageId: ExtensionIdSchema,
    version: ExtensionVersionSchema,
    digest: ExtensionDigestSchema,
    platform: z.enum(["darwin", "linux", "win32"]),
    arch: z.enum(["arm64", "x64"]),
  })
  .strict();
interface PackageRow {
  node: string;
  package: string;
  principal: string;
  version: string;
  digest: string;
  lease: string;
  fence: number;
  state: string;
}
export interface PackageOperationIdentity {
  nodeId: string;
  packageId: string;
  version: string;
  digest: string;
  leaseId: string;
  fence: number;
}
/** Parent-owned host operations; the coordinator only fences and reconciles them. */
export interface PackageNodePorts {
  resolve: (id: string) => { id: string; version: string; digest: string } | undefined;
  install: (input: z.infer<typeof packageSchema>) => Promise<z.infer<typeof packageSchema>>;
  stop: (
    identity: PackageOperationIdentity,
  ) => Promise<PackageOperationIdentity & { absent: boolean }>;
}
export function createPackageNodeCoordinator(options: {
  database: DaemonDatabase;
  mesh: ExecutionMesh;
  ports: PackageNodePorts;
}): PackageNodeCoordinator {
  return new PackageNodeCoordinator({
    database: options.database,
    mesh: options.mesh,
    resolve: options.ports.resolve,
  });
}
/** Parent's resolver must use a verified retained package; remote install/health remains an injected existing host operation. */
export class PackageNodeCoordinator {
  constructor(
    private readonly options: {
      database: DaemonDatabase;
      mesh: ExecutionMesh;
      resolve: (id: string) => { id: string; version: string; digest: string } | undefined;
    },
  ) {}
  async activate(
    lease: MeshLease,
    input: z.infer<typeof packageSchema>,
    installAndInspect: (
      input: z.infer<typeof packageSchema>,
    ) => Promise<z.infer<typeof packageSchema>>,
  ) {
    const pkg = packageSchema.parse(input);
    const live = this.options.mesh.validateLease(lease.id, lease.fence, lease.principal);
    if (live.nodeId !== lease.nodeId || live.taskId !== `install-${pkg.packageId}`)
      throw new Error("Package lease identity denied");
    const retained = this.options.resolve(pkg.packageId);
    const node = this.options.mesh.nodes(live.principal).find((n) => n.id === live.nodeId);
    if (
      !retained ||
      retained.id !== pkg.packageId ||
      retained.version !== pkg.version ||
      retained.digest !== pkg.digest ||
      node?.platform !== pkg.platform ||
      node.arch !== pkg.arch
    )
      throw new Error("Package identity/platform mismatch");
    this.options.database.write((sql) => {
      const old = sql.get<PackageRow>(
        "SELECT * FROM execution_mesh_packages WHERE node=? AND package=?",
        live.nodeId,
        pkg.packageId,
      );
      if (old && ["installing", "stopping", "unknown", "active"].includes(old.state))
        throw new Error("Package install running or uncertain");
      if (old && old.principal !== live.principal) throw new Error("Package principal denied");
      if (
        sql.get<{ draining: number }>(
          "SELECT draining FROM execution_mesh_nodes WHERE id=?",
          live.nodeId,
        )?.draining
      )
        throw new Error("Package node draining");
      if (
        !old &&
        sql.get<{ n: number }>("SELECT count(*) n FROM execution_mesh_packages")!.n >= 1024
      )
        throw new Error("Package ledger capacity");
      sql.run(
        "INSERT INTO execution_mesh_packages(node,package,principal,version,digest,lease,fence,state) VALUES (?,?,?,?,?,?,?,'installing') ON CONFLICT(node,package) DO UPDATE SET version=excluded.version,digest=excluded.digest,lease=excluded.lease,fence=excluded.fence,state='installing'",
        live.nodeId,
        pkg.packageId,
        live.principal,
        pkg.version,
        pkg.digest,
        live.id,
        live.fence,
      );
    });
    try {
      const observed = packageSchema.parse(await deadline(installAndInspect(pkg), 30000));
      this.options.mesh.validateLease(live.id, live.fence, live.principal);
      if (
        JSON.stringify(observed) !== JSON.stringify(pkg) ||
        this.options.resolve(pkg.packageId)?.digest !== pkg.digest ||
        this.options.resolve(pkg.packageId)?.version !== pkg.version
      )
        throw new Error("Observed package identity mismatch");
      this.options.database.write((sql) => {
        if (
          !sql.run(
            "UPDATE execution_mesh_packages SET state='active' WHERE node=? AND package=? AND lease=? AND fence=? AND state='installing'",
            live.nodeId,
            pkg.packageId,
            live.id,
            live.fence,
          ).changes
        )
          throw new Error("Package activation fence changed");
      });
    } catch (error) {
      this.options.database.write((sql) =>
        sql.run(
          "UPDATE execution_mesh_packages SET state='unknown' WHERE node=? AND package=? AND lease=? AND fence=?",
          live.nodeId,
          pkg.packageId,
          live.id,
          live.fence,
        ),
      );
      throw error;
    }
    return this.active(live.nodeId, pkg.packageId, live.principal)!;
  }
  /** Stop even an expired holder, but never issue an unfenced stop against a replacement. */
  async stop(
    nodeId: string,
    packageId: string,
    principal: string,
    stopAndInspect: (
      identity: PackageOperationIdentity,
    ) => Promise<PackageOperationIdentity & { absent: boolean }>,
  ): Promise<void> {
    ExtensionIdSchema.parse(packageId);
    const row = this.options.database.write((sql) => {
      const current = sql.get<PackageRow>(
        "SELECT * FROM execution_mesh_packages WHERE node=? AND package=?",
        nodeId,
        packageId,
      );
      if (!current || current.principal !== principal || current.state !== "active")
        throw new Error("Package stop identity/state denied");
      sql.run(
        "UPDATE execution_mesh_packages SET state='stopping' WHERE node=? AND package=?",
        nodeId,
        packageId,
      );
      return current;
    });
    const identity: PackageOperationIdentity = {
      nodeId,
      packageId,
      version: row.version,
      digest: row.digest,
      leaseId: row.lease,
      fence: row.fence,
    };
    try {
      const observed = await deadline(stopAndInspect(identity), 30000);
      if (
        !observed.absent ||
        Object.entries(identity).some(
          ([key, value]) => observed[key as keyof PackageOperationIdentity] !== value,
        )
      )
        throw new Error("Package stop observation mismatch");
      this.options.database.write((sql) => {
        if (
          !sql.run(
            "UPDATE execution_mesh_packages SET state='absent' WHERE node=? AND package=? AND lease=? AND fence=? AND state='stopping'",
            nodeId,
            packageId,
            row.lease,
            row.fence,
          ).changes
        )
          throw new Error("Package stop fence changed");
        sql.run(
          "UPDATE execution_mesh_leases SET active=0 WHERE id=? AND sequence=?",
          row.lease,
          row.fence,
        );
      });
    } catch (error) {
      this.options.database.write((sql) =>
        sql.run(
          "UPDATE execution_mesh_packages SET state='unknown' WHERE node=? AND package=? AND lease=? AND fence=? AND state='stopping'",
          nodeId,
          packageId,
          row.lease,
          row.fence,
        ),
      );
      throw error;
    }
  }
  active(nodeId: string, packageId: string, principal: string) {
    const row = this.options.database.read((sql) =>
      sql.get<PackageRow>(
        "SELECT * FROM execution_mesh_packages WHERE node=? AND package=? AND state='active'",
        nodeId,
        packageId,
      ),
    );
    if (!row) return undefined;
    this.options.mesh.validateLease(row.lease, row.fence, principal);
    if (row.principal !== principal) throw new Error("Package principal denied");
    const retained = this.options.resolve(row.package);
    if (retained?.version !== row.version || retained.digest !== row.digest)
      throw new Error("Package outdated; fenced stop required");
    return {
      nodeId: row.node,
      packageId: row.package,
      version: row.version,
      digest: row.digest,
      leaseId: row.lease,
      fence: row.fence,
    };
  }
  /** Enumerates a node's retained package ledger for the deploy/upgrade UI, fencing absent rows. */
  list(nodeId: string, principal: string): Array<PackageOperationIdentity & { state: string }> {
    ExtensionIdSchema.parse(principal);
    const node = this.options.mesh.nodes(principal).find((n) => n.id === nodeId);
    if (!node) throw new Error("Package node identity denied");
    const rows = this.options.database.read((sql) =>
      sql.all<PackageRow & { state: string }>(
        "SELECT * FROM execution_mesh_packages WHERE node=? ORDER BY package LIMIT 128",
        nodeId,
      ),
    );
    return rows
      .filter((row) => row.principal === principal)
      .map((row) => ({
        nodeId: row.node,
        packageId: row.package,
        version: row.version,
        digest: row.digest,
        leaseId: row.lease,
        fence: row.fence,
        state: row.state,
      }));
  }
  reconcile(
    nodeId: string,
    packageId: string,
    principal: string,
    state: "absent" | "active",
    observed: { version: string; digest: string },
  ): void {
    const previous = this.options.database.read((sql) =>
      sql.get<PackageRow>(
        "SELECT * FROM execution_mesh_packages WHERE node=? AND package=? AND state='unknown'",
        nodeId,
        packageId,
      ),
    );
    if (!previous || previous.principal !== principal)
      throw new Error("Package reconciliation identity denied");
    if (state === "active")
      this.options.mesh.validateLease(previous.lease, previous.fence, principal);
    this.options.database.write((sql) => {
      const row = sql.get<PackageRow>(
        "SELECT * FROM execution_mesh_packages WHERE node=? AND package=? AND state='unknown'",
        nodeId,
        packageId,
      );
      if (
        !row ||
        row.principal !== principal ||
        row.lease !== previous.lease ||
        row.fence !== previous.fence ||
        (state === "active" && (row.version !== observed.version || row.digest !== observed.digest))
      )
        throw new Error("Package reconciliation identity denied");
      sql.run(
        "UPDATE execution_mesh_packages SET state=? WHERE node=? AND package=?",
        state,
        nodeId,
        packageId,
      );
    });
  }
  recoverUncertain(): void {
    this.options.database.write((sql) =>
      sql.run(
        "UPDATE execution_mesh_packages SET state='unknown' WHERE state IN ('installing','stopping')",
      ),
    );
  }
  async stopStale(
    principal: string,
    operation: (
      identity: PackageOperationIdentity,
    ) => Promise<PackageOperationIdentity & { absent: boolean }>,
  ): Promise<number> {
    const rows = this.options.database.read((sql) =>
      sql.all<PackageRow>(
        "SELECT * FROM execution_mesh_packages WHERE principal=? AND state='active' LIMIT 1024",
        principal,
      ),
    );
    let stopped = 0;
    for (const row of rows) {
      const retained = this.options.resolve(row.package);
      let stale = retained?.version !== row.version || retained.digest !== row.digest;
      try {
        this.options.mesh.validateLease(row.lease, row.fence, principal);
      } catch {
        stale = true;
      }
      if (stale) {
        await this.stop(row.node, row.package, principal, operation);
        stopped++;
      }
    }
    return stopped;
  }
  upgradeVerified(
    input: {
      nodeId: string;
      principal: string;
      expectedVersion: string;
      version: string;
      platform: string;
      arch: string;
      digest: string;
    },
    operations: {
      install: (version: string, digest: string) => Promise<void>;
      inspect: () => Promise<{
        version: string;
        digest: string;
        nodeId: string;
        pin: string;
        platform: string;
        arch: string;
        healthy: boolean;
      }>;
      rollback: (version: string) => Promise<void>;
      previousDigest: string;
    },
  ) {
    ExtensionDigestSchema.parse(operations.previousDigest);
    const node = this.options.mesh.nodes(input.principal).find((n) => n.id === input.nodeId);
    if (!node) throw new Error("Upgrade node identity denied");
    return this.options.mesh.upgrade(input, {
      install: operations.install,
      rollback: operations.rollback,
      health: async (version) => {
        const observed = await operations.inspect();
        return (
          observed.healthy &&
          observed.version === version &&
          observed.digest ===
            (version === input.version ? input.digest : operations.previousDigest) &&
          observed.nodeId === node.id &&
          observed.pin === node.pin &&
          observed.platform === node.platform &&
          observed.arch === node.arch
        );
      },
    });
  }
}
