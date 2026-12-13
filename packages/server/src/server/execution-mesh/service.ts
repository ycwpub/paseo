import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { DaemonDatabase, WriteSql } from "../database/index.js";
import {
  MeshNodeSchema,
  MeshReservationRequestSchema,
  MeshIdSchema,
  type MeshNode,
  type MeshReservationRequest,
} from "../../../../protocol/src/execution-mesh.js";
import {
  assertBoundedJson,
  ExtensionDigestSchema,
} from "../../../../protocol/src/extension-compatibility.js";
export { ExecutionMeshSchemaModule } from "./schema.js";
interface LeaseRow {
  sequence: number;
  id: string;
  task: string;
  principal: string;
  node: string;
  pool: string;
  cost: number;
  expires: number;
  active: number;
}
export interface MeshLease {
  id: string;
  taskId: string;
  principal: string;
  nodeId: string;
  pool: string;
  cost: number;
  expiresAt: number;
  fence: number;
}
const lease = (r: LeaseRow): MeshLease => ({
  id: r.id,
  taskId: r.task,
  principal: r.principal,
  nodeId: r.node,
  pool: r.pool,
  cost: r.cost,
  expiresAt: r.expires,
  fence: r.sequence,
});
const pathSchema = z
  .object({
    id: MeshIdSchema,
    nodeId: MeshIdSchema,
    pin: ExtensionDigestSchema,
    kind: z.enum(["direct", "tunnel", "relay"]),
    rttMs: z.number().min(0).max(120000),
    queuedBytes: z.number().int().min(0).max(1e9),
    ready: z.boolean(),
    cooldownUntil: z.number().int().min(0),
  })
  .strict();
export type MeshPath = z.infer<typeof pathSchema>;
const poolSchema = z
  .object({
    id: MeshIdSchema,
    principal: MeshIdSchema,
    concurrency: z.number().int().min(1).max(10000),
    quota: z.number().min(0).max(1e12),
    nodeIds: z.array(MeshIdSchema).min(1).max(1024),
  })
  .strict();
export interface Upgrade {
  id: string;
  node: string;
  principal: string;
  previous: string;
  target: string;
  digest: string;
  state: string;
  at: number;
}
interface Subscription {
  id: string;
  principal: string;
  recipe: string;
  paused: number;
  cursor: string;
  failures: number;
  next_at: number;
}

/** Parent must supply authenticated principals and authorize management calls; this service does not create a new network listener. */
export class ExecutionMesh {
  private readonly now: () => number;
  constructor(
    private readonly options: {
      database: DaemonDatabase;
      now?: () => number;
      heartbeatTtlMs?: number;
    },
  ) {
    this.now = options.now ?? Date.now;
  }
  registerNode(input: MeshNode): void {
    const node = MeshNodeSchema.parse(input);
    if (node.heartbeatAt > this.now() + 30000) throw new Error("Future heartbeat denied");
    this.options.database.write((sql) => {
      const previous = sql.get<{ document: string }>(
        "SELECT document FROM execution_mesh_nodes WHERE id=?",
        node.id,
      );
      if (previous) {
        const old = MeshNodeSchema.parse(JSON.parse(previous.document));
        if (
          old.pin !== node.pin ||
          old.principal !== node.principal ||
          old.revoked ||
          old.version !== node.version
        )
          throw new Error("Node identity/version change denied");
      } else if (
        sql.get<{ count: number }>("SELECT count(*) AS count FROM execution_mesh_nodes")!.count >=
        1024
      )
        throw new Error("Node capacity exceeded");
      sql.run(
        "INSERT INTO execution_mesh_nodes(id,document) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document",
        node.id,
        JSON.stringify(node),
      );
    });
  }
  registerPool(input: z.infer<typeof poolSchema>): void {
    const pool = poolSchema.parse(input);
    this.options.database.write((sql) => {
      for (const id of pool.nodeIds) {
        const node = this.node(sql, id, pool.principal);
        if (node.pool !== pool.id) throw new Error("Node pool mismatch");
      }
      const old = sql.get<{ document: string }>(
        "SELECT document FROM execution_mesh_pools WHERE id=?",
        pool.id,
      );
      if (old && JSON.parse(old.document).principal !== pool.principal)
        throw new Error("Pool owner denied");
      if (!old && sql.get<{ n: number }>("SELECT count(*) n FROM execution_mesh_pools")!.n >= 1024)
        throw new Error("Pool capacity");
      sql.run(
        "INSERT INTO execution_mesh_pools(id,document) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document",
        pool.id,
        JSON.stringify(pool),
      );
    });
  }
  nodes(principal: string): MeshNode[] {
    MeshIdSchema.parse(principal);
    return this.options.database.read((sql) =>
      sql
        .all<{ document: string }>(
          "SELECT document FROM execution_mesh_nodes ORDER BY id LIMIT 1024",
        )
        .map((r) => MeshNodeSchema.parse(JSON.parse(r.document)))
        .filter((n) => n.principal === principal),
    );
  }
  heartbeat(id: string, principal: string, pin: string): void {
    this.options.database.write((sql) => {
      const node = this.node(sql, id, principal);
      if (node.pin !== pin) throw new Error("Heartbeat pin denied");
      node.heartbeatAt = this.now();
      sql.run("UPDATE execution_mesh_nodes SET document=? WHERE id=?", JSON.stringify(node), id);
    });
  }
  revokeNode(id: string): void {
    this.options.database.write((sql) => {
      const row = sql.get<{ document: string }>(
        "SELECT document FROM execution_mesh_nodes WHERE id=?",
        id,
      );
      if (!row) return;
      const node = MeshNodeSchema.parse(JSON.parse(row.document));
      node.revoked = true;
      sql.run(
        "UPDATE execution_mesh_nodes SET document=?,draining=1 WHERE id=?",
        JSON.stringify(node),
        id,
      );
      sql.run("UPDATE execution_mesh_leases SET active=0 WHERE node=? AND active=1", id);
    });
  }
  reserve(input: MeshReservationRequest): MeshLease {
    const req = MeshReservationRequestSchema.parse(input);
    const now = this.now();
    return this.options.database.write((sql) => {
      sql.run("UPDATE execution_mesh_leases SET active=0 WHERE active=1 AND expires<=?", now);
      const existing = sql.get<LeaseRow>(
        "SELECT * FROM execution_mesh_leases WHERE principal=? AND task=? AND active=1",
        req.principal,
        req.taskId,
      );
      if (existing) {
        const node = this.node(sql, existing.node, req.principal);
        if (
          existing.pool !== req.pool ||
          existing.cost !== req.cost ||
          req.capabilities.some((c) => !node.capabilities.includes(c))
        )
          throw new Error("Reservation identity changed");
        if (!this.ready(node)) throw new Error("Node heartbeat expired");
        return lease(existing);
      }
      const poolRow = sql.get<{ document: string }>(
        "SELECT document FROM execution_mesh_pools WHERE id=?",
        req.pool,
      );
      const pool = poolRow ? poolSchema.parse(JSON.parse(poolRow.document)) : undefined;
      if (pool && pool.principal !== req.principal) throw new Error("Pool principal denied");
      const poolUsed = sql.get<{ count: number; cost: number }>(
        "SELECT count(*) AS count,coalesce(sum(cost),0) AS cost FROM execution_mesh_leases WHERE pool=? AND active=1",
        req.pool,
      )!;
      if (pool && (poolUsed.count >= pool.concurrency || poolUsed.cost + req.cost > pool.quota))
        throw new Error("Pool capacity or quota exceeded");
      const sticky = sql.get<{ node: string }>(
        "SELECT node FROM execution_mesh_sticky WHERE principal=? AND task=?",
        req.principal,
        req.taskId,
      )?.node;
      const candidates = sql
        .all<{ document: string; draining: number }>(
          "SELECT document,draining FROM execution_mesh_nodes LIMIT 1024",
        )
        .filter((r) => !r.draining)
        .map((r) => MeshNodeSchema.parse(JSON.parse(r.document)))
        .filter(
          (n) =>
            n.principal === req.principal &&
            n.pool === req.pool &&
            this.ready(n) &&
            (!pool || pool.nodeIds.includes(n.id)) &&
            req.capabilities.every((c) => n.capabilities.includes(c)),
        )
        .map((n) => {
          const used = sql.get<{ count: number; cost: number }>(
            "SELECT count(*) AS count,coalesce(sum(cost),0) AS cost FROM execution_mesh_leases WHERE node=? AND active=1",
            n.id,
          )!;
          return {
            node: n,
            used,
            score: used.count / n.capacity + (n.quota ? used.cost / n.quota : 0),
          };
        })
        .filter((c) => c.used.count < c.node.capacity && c.used.cost + req.cost <= c.node.quota)
        .sort(
          (a, b) =>
            Number(b.node.id === sticky) - Number(a.node.id === sticky) ||
            a.score - b.score ||
            a.node.id.localeCompare(b.node.id),
        );
      const selected = candidates[0]?.node;
      if (!selected) throw new Error("No eligible node capacity or quota");
      if (sql.get<{ n: number }>("SELECT count(*) n FROM execution_mesh_leases")!.n >= 10000)
        throw new Error("Lease ledger capacity");
      const id = randomUUID();
      sql.run(
        "INSERT INTO execution_mesh_leases(id,task,principal,node,pool,cost,expires,active) VALUES (?,?,?,?,?,?,?,1)",
        id,
        req.taskId,
        req.principal,
        selected.id,
        req.pool,
        req.cost,
        now + req.ttlMs,
      );
      sql.run(
        "INSERT INTO execution_mesh_sticky(principal,task,node) VALUES (?,?,?) ON CONFLICT(principal,task) DO UPDATE SET node=excluded.node",
        req.principal,
        req.taskId,
        selected.id,
      );
      return lease(sql.get<LeaseRow>("SELECT * FROM execution_mesh_leases WHERE id=?", id)!);
    });
  }
  renew(id: string, fence: number, principal: string, ttlMs: number): MeshLease {
    if (!Number.isInteger(ttlMs) || ttlMs < 100 || ttlMs > 300000)
      throw new Error("Invalid lease TTL");
    return this.options.database.write((sql) => {
      const row = this.liveLease(sql, id, fence, principal);
      const node = this.node(sql, row.node, principal);
      if (
        !this.ready(node) ||
        sql.get<{ draining: number }>(
          "SELECT draining FROM execution_mesh_nodes WHERE id=?",
          node.id,
        )?.draining
      )
        throw new Error("Node unavailable");
      sql.run("UPDATE execution_mesh_leases SET expires=? WHERE id=?", this.now() + ttlMs, id);
      return lease({ ...row, expires: this.now() + ttlMs });
    });
  }
  release(id: string, fence: number, principal: string): void {
    this.options.database.write((sql) => {
      this.liveLease(sql, id, fence, principal);
      sql.run("UPDATE execution_mesh_leases SET active=0 WHERE id=?", id);
    });
  }
  validateLease(id: string, fence: number, principal: string): MeshLease {
    return this.options.database.write((sql) => {
      const row = this.liveLease(sql, id, fence, principal);
      const node = this.node(sql, row.node, principal);
      if (!this.ready(node)) throw new Error("Stale node lease");
      return lease(row);
    });
  }
  path(input: MeshPath): void {
    const candidate = pathSchema.parse(input);
    this.options.database.write((sql) => {
      const row = sql.get<{ document: string }>(
        "SELECT document FROM execution_mesh_nodes WHERE id=?",
        candidate.nodeId,
      );
      if (
        !row ||
        JSON.parse(row.document).pin !== candidate.pin ||
        JSON.parse(row.document).revoked
      )
        throw new Error("Candidate pin denied");
      const old = sql.get<{ node: string }>(
        "SELECT node FROM execution_mesh_paths WHERE id=?",
        candidate.id,
      );
      if (old && old.node !== candidate.nodeId) throw new Error("Path identity changed");
      if (
        !old &&
        sql.get<{ count: number }>(
          "SELECT count(*) AS count FROM execution_mesh_paths WHERE node=?",
          candidate.nodeId,
        )!.count >= 16
      )
        throw new Error("Candidate path limit");
      sql.run(
        "INSERT INTO execution_mesh_paths(id,node,document) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document",
        candidate.id,
        candidate.nodeId,
        JSON.stringify(candidate),
      );
    });
  }
  choosePath(nodeId: string, principal: string): MeshPath | undefined {
    return this.options.database.write((sql) => {
      const node = this.node(sql, nodeId, principal);
      if (!this.ready(node)) return undefined;
      const score = (p: MeshPath) =>
        ({ direct: 0, tunnel: 40, relay: 100 })[p.kind] + p.rttMs + p.queuedBytes / 8192;
      const candidates = sql
        .all<{ document: string }>(
          "SELECT document FROM execution_mesh_paths WHERE node=? LIMIT 16",
          nodeId,
        )
        .map((r) => pathSchema.parse(JSON.parse(r.document)))
        .filter(
          (p) =>
            p.ready &&
            p.pin === node.pin &&
            p.cooldownUntil <= this.now() &&
            p.queuedBytes < 1024 * 1024,
        )
        .sort((a, b) => score(a) - score(b) || a.id.localeCompare(b.id));
      const previous = sql.get<{ path: string }>(
        "SELECT path FROM execution_mesh_selected WHERE node=?",
        nodeId,
      )?.path;
      const current = candidates.find((p) => p.id === previous);
      const best = candidates[0];
      const selected = current && best && score(current) <= score(best) + 25 ? current : best;
      if (selected)
        sql.run(
          "INSERT INTO execution_mesh_selected(node,path) VALUES (?,?) ON CONFLICT(node) DO UPDATE SET path=excluded.path",
          nodeId,
          selected.id,
        );
      return selected;
    });
  }
  elect(group: string, center: string, term: number, principal: string): boolean {
    MeshIdSchema.parse(group);
    MeshIdSchema.parse(center);
    MeshIdSchema.parse(principal);
    if (!Number.isSafeInteger(term) || term < 1) throw new Error("Invalid election term");
    return this.options.database.write((sql) => {
      const old = sql.get<{ center: string; term: number; principal: string }>(
        "SELECT * FROM execution_mesh_groups WHERE id=?",
        group,
      );
      if (old && old.principal !== principal) throw new Error("Group principal denied");
      if (!old && sql.get<{ n: number }>("SELECT count(*) n FROM execution_mesh_groups")!.n >= 1024)
        throw new Error("Group capacity");
      if (old && (old.term > term || (old.term === term && old.center <= center))) return false;
      sql.run(
        "INSERT INTO execution_mesh_groups(id,principal,center,term) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET center=excluded.center,term=excluded.term",
        group,
        principal,
        center,
        term,
      );
      return true;
    });
  }
  group(id: string) {
    return this.options.database.read((sql) =>
      sql.get<{ center: string; term: number; principal: string }>(
        "SELECT center,term,principal FROM execution_mesh_groups WHERE id=?",
        id,
      ),
    );
  }
  /** Refresh under one SQLite write transaction so concurrent observers cannot elect twice. */
  electAfterPrimaryLoss(group: string, principal: string) {
    MeshIdSchema.parse(group);
    MeshIdSchema.parse(principal);
    return this.options.database.write((sql) => {
      const current = sql.get<{ center: string; term: number; principal: string }>(
        "SELECT center,term,principal FROM execution_mesh_groups WHERE id=?",
        group,
      );
      if (!current || current.principal !== principal) throw new Error("Election group denied");
      const peers = sql.all<{ peer: string }>(
        "SELECT peer FROM execution_mesh_peers WHERE group_id=? AND principal=? AND expires>? ORDER BY peer LIMIT 128",
        group,
        principal,
        this.now(),
      );
      if (peers.some((p) => p.peer === current.center)) return current;
      const center = peers[0]?.peer;
      if (!center) throw new Error("No live election candidate");
      if (!Number.isSafeInteger(current.term + 1)) throw new Error("Election term exhausted");
      const next = { center, term: current.term + 1, principal };
      sql.run(
        "UPDATE execution_mesh_groups SET center=?,term=? WHERE id=?",
        center,
        next.term,
        group,
      );
      return next;
    });
  }
  discover(input: {
    group: string;
    peer: string;
    principal: string;
    pin: string;
    ttlMs: number;
  }): void {
    MeshIdSchema.parse(input.peer);
    ExtensionDigestSchema.parse(input.pin);
    if (input.ttlMs < 100 || input.ttlMs > 300000) throw new Error("Peer TTL denied");
    this.options.database.write((sql) => {
      const group = sql.get<{ principal: string }>(
        "SELECT principal FROM execution_mesh_groups WHERE id=?",
        input.group,
      );
      if (group?.principal !== input.principal) throw new Error("Discovery group denied");
      const old = sql.get<{ pin: string; principal: string }>(
        "SELECT pin,principal FROM execution_mesh_peers WHERE group_id=? AND peer=?",
        input.group,
        input.peer,
      );
      if (old && (old.pin !== input.pin || old.principal !== input.principal))
        throw new Error("Peer identity pin denied");
      if (
        !old &&
        sql.get<{ count: number }>(
          "SELECT count(*) AS count FROM execution_mesh_peers WHERE group_id=?",
          input.group,
        )!.count >= 128
      )
        throw new Error("Peer capacity");
      sql.run(
        "INSERT INTO execution_mesh_peers(group_id,peer,pin,principal,expires) VALUES (?,?,?,?,?) ON CONFLICT(group_id,peer) DO UPDATE SET expires=excluded.expires",
        input.group,
        input.peer,
        input.pin,
        input.principal,
        this.now() + input.ttlMs,
      );
    });
  }
  forward(group: string, term: number, route: string[], peer: string, principal: string): string[] {
    if (route.length >= 8 || new Set(route).size !== route.length || route.includes(peer))
      throw new Error("Mesh route loop or hop limit");
    const authority = this.group(group);
    if (!authority || authority.term !== term || authority.principal !== principal)
      throw new Error("Mesh term or principal denied");
    const known = this.options.database.read((sql) =>
      sql.get<{ expires: number }>(
        "SELECT expires FROM execution_mesh_peers WHERE group_id=? AND peer=? AND principal=?",
        group,
        peer,
        principal,
      ),
    );
    if (!known || known.expires <= this.now()) throw new Error("Mesh peer offline");
    return [...route, peer];
  }
  subscription(input: { id: string; principal: string; recipe: string; paused: boolean }): void {
    MeshIdSchema.parse(input.id);
    MeshIdSchema.parse(input.principal);
    MeshIdSchema.parse(input.recipe);
    this.options.database.write((sql) => {
      const old = sql.get<Subscription>(
        "SELECT * FROM execution_mesh_subscriptions WHERE id=?",
        input.id,
      );
      if (old && old.principal !== input.principal)
        throw new Error("Subscription principal denied");
      if (
        !old &&
        sql.get<{ count: number }>("SELECT count(*) AS count FROM execution_mesh_subscriptions")!
          .count >= 1024
      )
        throw new Error("Subscription capacity");
      sql.run(
        "INSERT INTO execution_mesh_subscriptions(id,principal,recipe,paused) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET recipe=excluded.recipe,paused=excluded.paused",
        input.id,
        input.principal,
        input.recipe,
        Number(input.paused),
      );
    });
  }
  async push(
    input: {
      subscriptionId: string;
      principal: string;
      expectedCursor: string;
      cursor: string;
      items: Array<{ id: string; payload: unknown }>;
    },
    notify: (items: Array<{ id: string; payload: unknown }>) => Promise<void>,
  ): Promise<{ collected: number; delivered: boolean }> {
    if (
      input.items.length > 500 ||
      input.cursor.length > 2048 ||
      input.expectedCursor.length > 2048
    )
      throw new Error("Push bounds exceeded");
    assertBoundedJson(input.items, 1024 * 1024);
    const collected = this.options.database.write((sql) => {
      const sub = sql.get<Subscription>(
        "SELECT * FROM execution_mesh_subscriptions WHERE id=?",
        input.subscriptionId,
      );
      if (!sub || sub.principal !== input.principal || sub.paused)
        throw new Error("Subscription paused or principal denied");
      if (sub.cursor === input.cursor) return [];
      if (sub.cursor !== input.expectedCursor) throw new Error("Subscription cursor conflict");
      const fresh: typeof input.items = [];
      if (
        sql.get<{ n: number }>(
          "SELECT count(*) n FROM execution_mesh_collection WHERE subscription=?",
          sub.id,
        )!.n +
          input.items.length >
        10000
      )
        throw new Error("Collection capacity");
      for (const item of input.items) {
        MeshIdSchema.parse(item.id);
        if (
          sql.run(
            "INSERT OR IGNORE INTO execution_mesh_collection(subscription,id,payload,at) VALUES (?,?,?,?)",
            sub.id,
            item.id,
            JSON.stringify(item.payload),
            this.now(),
          ).changes
        )
          fresh.push(item);
      }
      sql.run(
        "UPDATE execution_mesh_subscriptions SET cursor=?,failures=0,next_at=0 WHERE id=?",
        input.cursor,
        sub.id,
      );
      return fresh;
    });
    if (!collected.length) return { collected: 0, delivered: true };
    try {
      await deadline(notify(collected), 10000);
      this.options.database.write((sql) => {
        for (const item of collected)
          sql.run(
            "UPDATE execution_mesh_collection SET delivered=1 WHERE subscription=? AND id=?",
            input.subscriptionId,
            item.id,
          );
      });
      return { collected: collected.length, delivered: true };
    } catch {
      this.backoff(input.subscriptionId, input.principal);
      return { collected: collected.length, delivered: false };
    }
  }
  collection(id: string, principal: string) {
    return this.options.database.read((sql) => {
      const sub = sql.get<Subscription>(
        "SELECT * FROM execution_mesh_subscriptions WHERE id=?",
        id,
      );
      if (sub?.principal !== principal) throw new Error("Collection principal denied");
      return sql.all<{ id: string; payload: string; delivered: number }>(
        "SELECT id,payload,delivered FROM execution_mesh_collection WHERE subscription=? ORDER BY at,id LIMIT 500",
        id,
      );
    });
  }
  async poll(
    id: string,
    principal: string,
    collect: (cursor: string) => Promise<{
      cursor: string;
      items: Array<{ id: string; payload: unknown }>;
    }>,
    notify: (items: Array<{ id: string; payload: unknown }>) => Promise<void>,
  ) {
    const sub = this.options.database.read((sql) =>
      sql.get<Subscription>("SELECT * FROM execution_mesh_subscriptions WHERE id=?", id),
    );
    if (!sub || sub.principal !== principal || sub.paused || sub.next_at > this.now())
      throw new Error("Subscription paused, denied or backing off");
    try {
      const batch = await deadline(collect(sub.cursor), 10000);
      return await this.push(
        { ...batch, subscriptionId: id, principal, expectedCursor: sub.cursor },
        notify,
      );
    } catch (error) {
      this.backoff(id, principal);
      throw error;
    }
  }
  async retryDelivery(
    id: string,
    principal: string,
    notify: (items: Array<{ id: string; payload: unknown }>) => Promise<void>,
  ): Promise<number> {
    const items = this.collection(id, principal)
      .filter((i) => !i.delivered)
      .map((i) => ({ id: i.id, payload: JSON.parse(i.payload) as unknown }));
    await deadline(notify(items), 10000);
    this.options.database.write((sql) => {
      for (const item of items)
        sql.run(
          "UPDATE execution_mesh_collection SET delivered=1 WHERE subscription=? AND id=?",
          id,
          item.id,
        );
    });
    return items.length;
  }
  async upgrade(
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
      health: (version: string) => Promise<boolean>;
      rollback: (version: string) => Promise<void>;
    },
  ): Promise<Upgrade> {
    ExtensionDigestSchema.parse(input.digest);
    if (!input.version || input.version.length > 100) throw new Error("Upgrade version denied");
    const id = randomUUID();
    this.options.database.write((sql) => {
      const node = this.node(sql, input.nodeId, input.principal);
      if (
        sql.get<{ draining: number }>(
          "SELECT draining FROM execution_mesh_nodes WHERE id=?",
          node.id,
        )?.draining ||
        sql.get(
          "SELECT id FROM execution_mesh_upgrades WHERE node=? AND state IN ('installing','unknown','rollback_failed')",
          node.id,
        )
      )
        throw new Error("Node draining or upgrade pending");
      if (
        sql.get(
          "SELECT package FROM execution_mesh_packages WHERE node=? AND state IN ('installing','stopping','unknown')",
          node.id,
        )
      )
        throw new Error("Package operation pending during upgrade");
      if (
        node.version !== input.expectedVersion ||
        node.platform !== input.platform ||
        node.arch !== input.arch ||
        !this.ready(node)
      )
        throw new Error("Upgrade identity/version/platform mismatch");
      if (sql.get<{ n: number }>("SELECT count(*) n FROM execution_mesh_upgrades")!.n >= 1000)
        throw new Error("Upgrade ledger capacity");
      if (
        sql.get<{ count: number }>(
          "SELECT count(*) AS count FROM execution_mesh_leases WHERE node=? AND active=1 AND expires>?",
          node.id,
          this.now(),
        )!.count
      )
        throw new Error("Upgrade requires drained leases");
      sql.run(
        "INSERT INTO execution_mesh_upgrades(id,node,principal,previous,target,digest,state,at) VALUES (?,?,?,?,?,?,'installing',?)",
        id,
        node.id,
        input.principal,
        node.version,
        input.version,
        input.digest,
        this.now(),
      );
      sql.run("UPDATE execution_mesh_nodes SET draining=1 WHERE id=?", node.id);
    });
    let state = "healthy";
    try {
      await deadline(operations.install(input.version, input.digest), 30000);
      if (!(await deadline(operations.health(input.version), 10000)))
        throw new Error("Upgrade health failed");
    } catch (error) {
      if (error instanceof DeadlineError) state = "unknown";
      else {
        try {
          await deadline(operations.rollback(input.expectedVersion), 30000);
          state = (await deadline(operations.health(input.expectedVersion), 10000))
            ? "rolled_back"
            : "rollback_failed";
        } catch {
          state = "rollback_failed";
        }
      }
    }
    this.options.database.write((sql) => {
      const node = this.node(sql, input.nodeId, input.principal);
      if (node.version !== input.expectedVersion)
        throw new Error("Upgrade concurrent version change");
      if (state === "healthy") node.version = input.version;
      sql.run(
        "UPDATE execution_mesh_nodes SET document=?,draining=? WHERE id=?",
        JSON.stringify(node),
        Number(state !== "healthy" && state !== "rolled_back"),
        node.id,
      );
      sql.run("UPDATE execution_mesh_upgrades SET state=? WHERE id=?", state, id);
    });
    return this.options.database.read(
      (sql) => sql.get<Upgrade>("SELECT * FROM execution_mesh_upgrades WHERE id=?", id)!,
    );
  }
  upgrades(principal: string): Upgrade[] {
    return this.options.database.read((sql) =>
      sql.all<Upgrade>(
        "SELECT * FROM execution_mesh_upgrades WHERE principal=? ORDER BY at DESC,id LIMIT 100",
        principal,
      ),
    );
  }
  recoverUncertain(): void {
    this.options.database.write((sql) => {
      sql.run("UPDATE execution_mesh_upgrades SET state='unknown' WHERE state='installing'");
      sql.run("UPDATE execution_mesh_mutations SET state='unknown' WHERE state='running'");
    });
  }
  private backoff(id: string, principal: string): void {
    this.options.database.write((sql) => {
      const sub = sql.get<Subscription>(
        "SELECT * FROM execution_mesh_subscriptions WHERE id=? AND principal=?",
        id,
        principal,
      );
      if (sub)
        sql.run(
          "UPDATE execution_mesh_subscriptions SET failures=?,next_at=? WHERE id=?",
          Math.min(sub.failures + 1, 16),
          this.now() + Math.min(3600000, 1000 * 2 ** Math.min(sub.failures, 12)),
          id,
        );
    });
  }
  private ready(n: MeshNode): boolean {
    return (
      !n.revoked &&
      this.now() - n.heartbeatAt <= Math.min(300000, this.options.heartbeatTtlMs ?? 30000)
    );
  }
  private node(sql: WriteSql, id: string, principal: string): MeshNode {
    const row = sql.get<{ document: string }>(
      "SELECT document FROM execution_mesh_nodes WHERE id=?",
      id,
    );
    if (!row) throw new Error("Unknown node");
    const node = MeshNodeSchema.parse(JSON.parse(row.document));
    if (node.principal !== principal || node.revoked)
      throw new Error("Node principal denied or revoked");
    return node;
  }
  private liveLease(sql: WriteSql, id: string, fence: number, principal: string): LeaseRow {
    const row = sql.get<LeaseRow>(
      "SELECT * FROM execution_mesh_leases WHERE id=? AND sequence=? AND principal=?",
      id,
      fence,
      principal,
    );
    if (!row || !row.active || row.expires <= this.now())
      throw new Error("Stale or denied lease fence");
    return row;
  }
}
export class DeadlineError extends Error {}
export async function deadline<T>(operation: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new DeadlineError("Operation deadline; outcome unknown")),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
