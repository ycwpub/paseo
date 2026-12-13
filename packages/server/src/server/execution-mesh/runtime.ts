import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { DaemonDatabase } from "../database/index.js";
import type { AcpRequest } from "../../../../plugin/src/server/acp.js";
import type { JsonValue } from "../../../../protocol/src/agent-types.js";
import {
  MeshHistoryQuerySchema,
  MeshHistoryItemSchema,
  MeshMutationSchema,
  MeshIdSchema,
  type MeshHistoryItem,
  type MeshHistoryQuery,
  type MeshMutation,
} from "../../../../protocol/src/execution-mesh.js";
import { assertBoundedJson } from "../../../../protocol/src/extension-compatibility.js";
import { openBoundFile } from "../extension-compatibility/authority.js";
import { deadline } from "./service.js";

export interface RuntimeAdapter {
  capabilities: Array<MeshMutation["method"]>;
  inspect(sessionId: string): Promise<{
    revision: number;
    owner: string;
    takeover: boolean;
    parentId?: string;
  }>;
  history(sessionId: string, query: MeshHistoryQuery): Promise<MeshHistoryItem[]>;
  mutate(command: MeshMutation): Promise<unknown>;
  subagents?: (sessionId: string) => Promise<Array<{ sessionId: string; parentId: string }>>;
}
export interface RuntimeOutcome {
  id: string;
  state: "running" | "completed" | "rejected" | "unknown";
  result?: unknown;
}
interface MutationRow {
  id: string;
  principal: string;
  adapter: string;
  session: string;
  fingerprint: string;
  state: RuntimeOutcome["state"];
  result: string | null;
  at: number;
}
export class RuntimeRejected extends Error {}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
/** Existing provider/ACP connections are injected; no second agent runtime or daemon is spawned here. */
export class RuntimeBridge {
  private readonly now: () => number;
  constructor(
    private readonly options: {
      database: DaemonDatabase;
      adapters: Record<string, RuntimeAdapter>;
      now?: () => number;
    },
  ) {
    this.now = options.now ?? Date.now;
    if (Object.keys(options.adapters).length > 64) throw new Error("Runtime adapter limit");
  }
  private adapter(id: string): RuntimeAdapter {
    MeshIdSchema.parse(id);
    const adapter = this.options.adapters[id];
    if (!adapter) throw new Error("Runtime adapter unavailable");
    return adapter;
  }
  private async inspect(adapter: RuntimeAdapter, session: string, principal: string) {
    MeshIdSchema.parse(session);
    MeshIdSchema.parse(principal);
    const state = await deadline(adapter.inspect(session), 10000);
    if (state.owner !== principal || !Number.isSafeInteger(state.revision) || state.revision < 0)
      throw new Error("Runtime owner denied");
    return state;
  }
  async history(
    adapterId: string,
    sessionId: string,
    principal: string,
    input: MeshHistoryQuery,
  ): Promise<{ items: MeshHistoryItem[]; cursor?: string }> {
    const query = MeshHistoryQuerySchema.parse(input);
    const adapter = this.adapter(adapterId);
    await this.inspect(adapter, sessionId, principal);
    const records = await deadline(adapter.history(sessionId, query), 10000);
    if (records.length > 5000) throw new Error("Runtime history source exceeds bounds");
    assertBoundedJson(records, 4 * 1024 * 1024);
    const items = records
      .map((v) => MeshHistoryItemSchema.parse(v))
      .filter(
        (v) => v.sessionId === sessionId && !v.deleted && v.at >= query.since && v.at < query.until,
      )
      .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    if (new Set(items.map((v) => v.id)).size !== items.length)
      throw new Error("Duplicate native history ID");
    let after: { at: number; id: string } | undefined;
    if (query.cursor) {
      const decoded: unknown = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8"));
      if (!decoded || typeof decoded !== "object") throw new Error("Invalid history cursor");
      const cursor = decoded as {
        adapter: string;
        session: string;
        principal: string;
        since: number;
        until: number;
        at: number;
        id: string;
      };
      if (
        cursor.adapter !== adapterId ||
        cursor.session !== sessionId ||
        cursor.principal !== principal ||
        cursor.since !== query.since ||
        cursor.until !== query.until ||
        !Number.isSafeInteger(cursor.at) ||
        typeof cursor.id !== "string"
      )
        throw new Error("History cursor identity mismatch");
      after = cursor;
    }
    const remaining = after
      ? items.filter((v) => v.at < after!.at || (v.at === after!.at && v.id > after!.id))
      : items;
    const page = remaining.slice(0, query.limit);
    const last = page.at(-1);
    await this.inspect(adapter, sessionId, principal);
    return {
      items: page,
      ...(remaining.length > page.length && last
        ? {
            cursor: Buffer.from(
              JSON.stringify({
                adapter: adapterId,
                session: sessionId,
                principal,
                since: query.since,
                until: query.until,
                at: last.at,
                id: last.id,
              }),
            ).toString("base64url"),
          }
        : {}),
    };
  }
  async mutate(input: MeshMutation, guard?: () => void): Promise<RuntimeOutcome> {
    const command = MeshMutationSchema.parse(input);
    assertBoundedJson(command.params, 128 * 1024);
    guard?.();
    const fingerprint = createHash("sha256").update(canonical(command)).digest("hex");
    const existing = this.options.database.read((sql) =>
      sql.get<MutationRow>("SELECT * FROM execution_mesh_mutations WHERE id=?", command.id),
    );
    if (existing) {
      if (existing.principal !== command.principal || existing.fingerprint !== fingerprint)
        throw new Error("Mutation identity conflict");
      return this.outcome(existing);
    }
    const adapter = this.adapter(command.adapter);
    const state = await this.inspect(adapter, command.sessionId, command.principal);
    if (
      !adapter.capabilities.includes(command.method) ||
      state.revision !== command.expectedRevision ||
      (command.method === "takeover" && !state.takeover)
    )
      throw new Error("Runtime capability/revision/takeover denied");
    guard?.();
    const prior = this.options.database.write((sql) => {
      const duplicate = sql.get<MutationRow>(
        "SELECT * FROM execution_mesh_mutations WHERE id=?",
        command.id,
      );
      if (duplicate) {
        if (duplicate.fingerprint !== fingerprint || duplicate.principal !== command.principal)
          throw new Error("Mutation identity conflict");
        return duplicate;
      }
      const lane =
        command.method === "prompt" || command.method === "takeover"
          ? "('prompt','takeover')"
          : "('cancel','approve')";
      if (
        sql.get(
          `SELECT id FROM execution_mesh_mutations WHERE adapter=? AND session=? AND state IN ('running','unknown') AND method IN ${lane}`,
          command.adapter,
          command.sessionId,
        )
      )
        throw new Error("Runtime session has running or unknown mutation in this control lane");
      if (sql.get<{ n: number }>("SELECT count(*) n FROM execution_mesh_mutations")!.n >= 10000)
        throw new Error("Runtime mutation ledger capacity");
      sql.run(
        "INSERT INTO execution_mesh_mutations(id,principal,adapter,session,method,fingerprint,state,at) VALUES (?,?,?,?,?,?,'running',?)",
        command.id,
        command.principal,
        command.adapter,
        command.sessionId,
        command.method,
        fingerprint,
        this.now(),
      );
      return undefined;
    });
    if (prior) return this.outcome(prior);
    let result: unknown = null;
    let status: RuntimeOutcome["state"];
    try {
      guard?.();
      result = await deadline(adapter.mutate(command), 30000);
      assertBoundedJson(result, 1024 * 1024);
      guard?.();
      status = "completed";
    } catch (error) {
      status = error instanceof RuntimeRejected ? "rejected" : "unknown";
      result = null;
    }
    this.options.database.write((sql) => {
      sql.run(
        "UPDATE execution_mesh_mutations SET state=?,result=? WHERE id=? AND state='running'",
        status,
        JSON.stringify(result),
        command.id,
      );
    });
    return this.status(command.id, command.principal)!;
  }
  status(id: string, principal: string): RuntimeOutcome | undefined {
    return this.options.database.read((sql) => {
      const row = sql.get<MutationRow>("SELECT * FROM execution_mesh_mutations WHERE id=?", id);
      if (!row) return undefined;
      if (row.principal !== principal) throw new Error("Mutation principal denied");
      return this.outcome(row);
    });
  }
  /** Explicit authoritative reconciliation, not a retry. Caller must verify evidence via its provider adapter. */
  reconcile(id: string, principal: string, state: "completed" | "rejected", result: unknown): void {
    assertBoundedJson(result, 1024 * 1024);
    this.options.database.write((sql) => {
      if (
        !sql.run(
          "UPDATE execution_mesh_mutations SET state=?,result=? WHERE id=? AND principal=? AND state='unknown'",
          state,
          JSON.stringify(result),
          id,
          principal,
        ).changes
      )
        throw new Error("Mutation not uncertain or principal denied");
    });
  }
  private outcome(row: MutationRow): RuntimeOutcome {
    return {
      id: row.id,
      state: row.state,
      ...(row.result === null ? {} : { result: JSON.parse(row.result) as unknown }),
    };
  }
  async subagents(adapterId: string, sessionId: string, principal: string) {
    const adapter = this.adapter(adapterId);
    await this.inspect(adapter, sessionId, principal);
    if (!adapter.subagents) throw new Error("Native subagent capability unavailable");
    const items = await deadline(adapter.subagents(sessionId), 10000);
    assertBoundedJson(items, 128000);
    if (items.length > 128 || new Set(items.map((i) => i.sessionId)).size !== items.length)
      throw new Error("Subagent bounds/identity denied");
    for (const item of items) {
      MeshIdSchema.parse(item.sessionId);
      if (item.parentId !== sessionId || item.sessionId === sessionId)
        throw new Error("Subagent parent denied");
      const state = await this.inspect(adapter, item.sessionId, principal);
      if (state.parentId !== sessionId) throw new Error("Subagent native parent mismatch");
    }
    await this.inspect(adapter, sessionId, principal);
    return items;
  }
  /** Bounded polling observer. No timers survive cancellation or consumer disposal. */
  async *watch(
    adapterId: string,
    sessionId: string,
    principal: string,
    query: MeshHistoryQuery,
    signal: AbortSignal,
    options: { maxPolls?: number; intervalMs?: number } = {},
  ) {
    const max = options.maxPolls ?? 30;
    const interval = options.intervalMs ?? 1000;
    if (!Number.isInteger(max) || max < 1 || max > 300 || interval < 100 || interval > 30000)
      throw new Error("Runtime watch bounds");
    const seen = new Set<string>();
    for (let poll = 0; poll < max && !signal.aborted; poll++) {
      let cursor = query.cursor;
      let pages = 0;
      do {
        if (++pages > 50) throw new Error("Runtime watch page limit");
        const page = await this.history(adapterId, sessionId, principal, {
          ...query,
          cursor,
        });
        if (signal.aborted) return;
        for (const item of page.items) {
          if (seen.has(item.id)) continue;
          if (seen.size >= 5000) throw new Error("Runtime watch record limit");
          seen.add(item.id);
          yield item;
        }
        cursor = page.cursor;
      } while (cursor && !signal.aborted);
      if (poll + 1 < max)
        await sleep(interval, undefined, { signal }).catch((error) => {
          if (!signal.aborted) throw error;
        });
    }
  }
}

export async function readNativeHistory(root: string, file: string): Promise<MeshHistoryItem[]> {
  const handle = await openBoundFile(root, file);
  try {
    const stat = await handle.stat();
    if (stat.size > 1024 * 1024) throw new Error("Native history exceeds bounds");
    const bytes = Buffer.alloc(stat.size);
    const read = await handle.read(bytes, 0, bytes.length, 0);
    const raw: unknown = JSON.parse(bytes.subarray(0, read.bytesRead).toString("utf8"));
    assertBoundedJson(raw);
    if (!Array.isArray(raw) || raw.length > 5000)
      throw new Error("Native history records exceeded");
    return raw.map((item) => MeshHistoryItemSchema.parse(item));
  } finally {
    await handle.close();
  }
}

export function createExistingAcpAdapter(input: {
  request: AcpRequest;
  inspect: RuntimeAdapter["inspect"];
  history: RuntimeAdapter["history"];
  approve?: (command: MeshMutation) => Promise<unknown>;
  loadExisting?: boolean;
}): RuntimeAdapter {
  return {
    capabilities: [
      "prompt",
      "cancel",
      ...(input.approve ? ["approve" as const] : []),
      ...(input.loadExisting ? ["takeover" as const] : []),
    ],
    inspect: input.inspect,
    history: input.history,
    async mutate(command) {
      if (command.method === "approve") {
        if (!input.approve) throw new RuntimeRejected("ACP approval handler unavailable");
        return input.approve(command);
      }
      if (command.method === "takeover" && !input.loadExisting)
        throw new RuntimeRejected("Existing native session load unavailable");
      const method = {
        prompt: "session/prompt",
        cancel: "session/cancel",
        takeover: "session/load",
      }[command.method];
      const params =
        command.params && typeof command.params === "object" && !Array.isArray(command.params)
          ? command.params
          : {};
      return input.request(method, {
        ...params,
        sessionId: command.sessionId,
      } as JsonValue);
    },
  };
}
