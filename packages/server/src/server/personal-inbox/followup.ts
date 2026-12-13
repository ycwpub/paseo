import { createHash } from "node:crypto";
import { z } from "zod";
import {
  InboxActionSchema,
  InboxFollowupRequestSchema,
  InboxFollowupSchema,
  InboxFollowupTargetSchema,
  type InboxAction,
  type InboxContext,
  type InboxEvent,
  type InboxExternalOperation,
  type InboxFollow,
  type InboxFollowup,
  type InboxFollowupRequest,
  type InboxFollowupTarget,
  type InboxItem,
} from "@getpaseo/protocol/personal-inbox";
import type { DaemonDatabase, ReadSql, WriteSql } from "../database/index.js";
import { InboxError, loadItem, record, requireItem, saveItem, version } from "./store.js";
import {
  claimOperation,
  externalOperation,
  saveExternalOperation,
  unresolvedFollowup,
} from "./external-store.js";

export type { InboxFollowupTarget } from "@getpaseo/protocol/personal-inbox";

export const FollowupResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("succeeded"), externalId: z.string().min(1) }),
  z.object({ status: z.literal("failed"), error: z.string() }),
  z.object({ status: z.literal("unknown"), error: z.string() }),
]);
export type FollowupResult = z.infer<typeof FollowupResultSchema>;

export interface InboxFollowupDelivery {
  context: InboxContext;
  item: InboxItem;
  event: InboxEvent;
  target: InboxFollowupTarget;
  operation: InboxExternalOperation;
}

export interface InboxFollowupAdapter {
  /** Resolve existing open waiting tasks/Agents whose registered links match this item. */
  matchWaiting(input: {
    context: InboxContext;
    item: InboxItem;
    event: InboxEvent;
  }): Promise<InboxFollowupTarget[]>;
  /** Deliver the enveloped item to one target. Only explicit "failed" guarantees no remote effect. */
  deliver(input: InboxFollowupDelivery): Promise<FollowupResult>;
  /** Read-only receipt lookup: absence never settles an unknown claim. */
  reconcile?(input: {
    context: InboxContext;
    operation: InboxExternalOperation;
  }): Promise<{ status: "succeeded"; externalId: string } | null>;
}

export interface FollowupOptions {
  database: DaemonDatabase;
  now: () => number;
  newId: () => string;
  followupAdapter?: InboxFollowupAdapter;
}

/** Version-bound custody identity: a new source version mints a fresh follow-up and never reuses an older one. */
export function followupId(
  input: InboxContext & { key: string; version: string; target: InboxFollowupTarget },
): string {
  return `followup:${createHash("sha256")
    .update(
      JSON.stringify([
        input.ownerId,
        input.scopeId,
        input.key,
        input.version,
        input.target.targetType,
        input.target.targetId,
      ]),
    )
    .digest("hex")}`;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function followup(sql: ReadSql, context: InboxContext, id: string): InboxFollowup | null {
  const row = sql.get<{ data: string }>(
    "SELECT data FROM personal_inbox_followups WHERE owner=? AND scope=? AND followup_id=?",
    context.ownerId,
    context.scopeId,
    id,
  );
  return row ? InboxFollowupSchema.parse(JSON.parse(row.data)) : null;
}
export function getFollowup(sql: ReadSql, context: InboxContext, id: string): InboxFollowup | null {
  return followup(sql, context, id);
}
export function listFollowups(sql: ReadSql, context: InboxContext, key: string): InboxFollowup[] {
  return sql
    .all<{ data: string }>(
      "SELECT data FROM personal_inbox_followups WHERE owner=? AND scope=? AND key=? ORDER BY rowid LIMIT 200",
      context.ownerId,
      context.scopeId,
      key,
    )
    .map((row) => InboxFollowupSchema.parse(JSON.parse(row.data)));
}
function saveFollowup(sql: WriteSql, value: InboxFollowup) {
  sql.run(
    "INSERT INTO personal_inbox_followups VALUES (?,?,?,?,?) ON CONFLICT(owner,scope,followup_id) DO UPDATE SET key=excluded.key,data=excluded.data",
    value.ownerId,
    value.scopeId,
    value.followupId,
    value.key,
    JSON.stringify(value),
  );
}

function settle(sql: WriteSql, options: FollowupOptions, result: InboxExternalOperation) {
  const current = externalOperation(sql, result, result.actionId);
  if (!current) throw new InboxError("NOT_FOUND", "Followup claim not found");
  if (current.status === "succeeded") {
    if (result.status === "succeeded" && current.externalId !== result.externalId)
      throw new InboxError("RESULT_CONFLICT", "Adapter returned a different external result");
    return current;
  }
  saveExternalOperation(sql, result);
  record(sql, result, {
    actionId: options.newId(),
    kind: "followup_result",
    at: options.now(),
    data: result,
  });
  return result;
}

async function forwardOne(
  options: FollowupOptions,
  adapter: InboxFollowupAdapter,
  context: InboxContext,
  id: string,
  item: InboxItem,
  event: InboxEvent,
  target: InboxFollowupTarget,
): Promise<InboxExternalOperation> {
  const actionId = `${id}:${target.targetType}:${target.targetId}`;
  const requested: InboxExternalOperation = {
    ownerId: context.ownerId,
    scopeId: context.scopeId,
    actionId,
    kind: "followup",
    key: item.key,
    version: item.version,
    revision: item.revision,
    fingerprint: JSON.stringify({ target, version: item.version }),
    status: "claimed",
    at: options.now(),
  };
  const existing = options.database.read((sql) => externalOperation(sql, context, actionId));
  if (existing) {
    if (existing.kind !== "followup" || existing.fingerprint !== requested.fingerprint)
      throw new InboxError("ACTION_CONFLICT", "Action ID already has a different request");
    if (existing.status !== "failed") return existing; // claimed/succeeded/unknown never dispatch again
  }
  const claim = options.database.write((sql) => {
    const current = externalOperation(sql, context, actionId);
    if (current) {
      if (current.status !== "failed") return current;
      if (unresolvedFollowup(sql, context, item.key))
        throw new InboxError(
          "FOLLOWUP_UNRESOLVED",
          "An earlier follow-up outcome is unknown; reconcile it before forwarding",
        );
      saveExternalOperation(sql, requested);
      record(sql, context, {
        actionId: options.newId(),
        kind: "followup_retry_claim",
        at: options.now(),
        data: requested,
      });
      return requested;
    }
    claimOperation(sql, requested);
    return requested;
  });
  let result: FollowupResult;
  try {
    result = FollowupResultSchema.parse(
      await adapter.deliver({ context, item, event, target, operation: claim }),
    );
  } catch (error) {
    result = { status: "unknown", error: message(error) };
  }
  const finished = options.database.write((sql) => settle(sql, options, { ...claim, ...result }));
  saveFollowupStore(options, context, id, item, target, finished);
  return finished;
}

function saveFollowupStore(
  options: FollowupOptions,
  context: InboxContext,
  id: string,
  item: InboxItem,
  target: InboxFollowupTarget,
  result: InboxExternalOperation,
) {
  options.database.write((sql) => {
    saveFollowup(sql, {
      ownerId: context.ownerId,
      scopeId: context.scopeId,
      followupId: id,
      key: item.key,
      targetType: target.targetType,
      targetId: target.targetId,
      status: result.status === "succeeded" ? "settled" : result.status,
      version: item.version,
      revision: item.revision,
      at: options.now(),
      reason: result.error,
      url: target.url,
    });
  });
}

function aggregateStatus(deliveries: InboxExternalOperation[]): InboxFollow["status"] {
  if (deliveries.every((d) => d.status === "succeeded")) return "settled";
  if (deliveries.some((d) => d.status === "unknown")) return "unknown";
  if (deliveries.some((d) => d.status === "claimed")) return "claimed";
  return "waiting";
}

function summary(
  deliveries: InboxExternalOperation[],
  baseId: string,
  first: InboxFollowupTarget,
): InboxFollow | null {
  if (deliveries.length === 0) return null;
  const status = aggregateStatus(deliveries);
  return {
    followupId: baseId,
    targetType: first.targetType,
    targetId: first.targetId,
    status,
    version: deliveries[0]!.version,
    at: deliveries[0]!.at,
  };
}

/** Forward an open item to its existing waiting tasks/Agents and persist the follow-up custody chain. */
export async function runFollowup(
  options: FollowupOptions,
  raw: InboxFollowupRequest,
): Promise<{ followupId: string; deliveries: InboxExternalOperation[] }> {
  const input = InboxFollowupRequestSchema.parse(raw);
  const adapter = options.followupAdapter;
  if (!adapter) throw new InboxError("ADAPTER_UNAVAILABLE", "Followup adapter is not configured");
  const item = options.database.read((sql) => requireItem(sql, input));
  const event = options.database.read((sql) => version(sql, input, item.key, item.version));
  if (!event) throw new InboxError("NOT_FOUND", "Current source version not found");
  if (item.done) return { followupId: input.followupId ?? "", deliveries: [] };
  const targets = z
    .array(InboxFollowupTargetSchema)
    .max(20)
    .parse(await adapter.matchWaiting({ context: input, item, event }));
  if (targets.length === 0) return { followupId: input.followupId ?? "", deliveries: [] };
  const id =
    input.followupId ??
    followupId({
      ownerId: input.ownerId,
      scopeId: input.scopeId,
      key: item.key,
      version: item.version,
      target: targets[0]!,
    });
  const deliveries: InboxExternalOperation[] = [];
  for (const target of targets) {
    const ownId = followupId({
      ownerId: input.ownerId,
      scopeId: input.scopeId,
      key: item.key,
      version: item.version,
      target,
    });
    deliveries.push(await forwardOne(options, adapter, input, ownId, item, event, target));
  }
  const follow = summary(deliveries, id, targets[0]!);
  options.database.write((sql) => {
    const current = loadItem(sql, input, item.key);
    // A newer source version must not adopt the old operation's custody result.
    if (!current || current.version !== item.version || current.revision !== item.revision) return;
    current.follow = follow;
    current.revision++;
    saveItem(sql, current);
  });
  return { followupId: id, deliveries };
}

export async function reconcileFollowup(
  options: FollowupOptions,
  raw: InboxAction,
): Promise<InboxExternalOperation> {
  const input = InboxActionSchema.parse(raw);
  const claim = options.database.read((sql) => externalOperation(sql, input, input.actionId));
  if (!claim || claim.kind !== "followup")
    throw new InboxError("NOT_FOUND", "Followup claim not found");
  if (claim.status === "succeeded" || claim.status === "failed") return claim;
  const adapter = options.followupAdapter;
  if (!adapter?.reconcile)
    throw new InboxError("ADAPTER_UNAVAILABLE", "Followup receipt lookup is not configured");
  const result = await adapter.reconcile({ context: input, operation: claim });
  if (!result) return claim;
  const confirmed = z
    .object({ status: z.literal("succeeded"), externalId: z.string().min(1) })
    .parse(result);
  return options.database.write((sql) =>
    settle(sql, options, { ...claim, ...confirmed, error: undefined }),
  );
}
