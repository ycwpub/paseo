import { createHash } from "node:crypto";
import { z } from "zod";
import {
  InboxActionSchema,
  InboxSendSchema,
  InboxTodoRequestSchema,
  type InboxAction,
  type InboxExternalOperation,
  type InboxItem,
  type InboxSend,
  type InboxSource,
  type InboxTodoRequest,
} from "@getpaseo/protocol/personal-inbox";
import type { DaemonDatabase, WriteSql } from "../database/index.js";
import { InboxError, loadItem, record, requireItem, version } from "./store.js";
import {
  claimOperation,
  externalOperation,
  saveExternalOperation,
  saveTodoLink,
  todoLink,
  unresolvedDelivery,
} from "./external-store.js";

export interface InboxTodoAdapter {
  /** Must atomically create-or-find by idempotencyKey and retain the supplied Inbox backlink. */
  ensureTodo(input: {
    ownerId: string;
    scopeId: string;
    key: string;
    source: InboxSource;
    sourceVersion: string;
    sourceUrl: string;
    title: string;
    idempotencyKey: string;
  }): Promise<{ todoId: string }>;
}
const DeliveryResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("succeeded"), externalId: z.string().min(1) }),
  z.object({ status: z.literal("failed"), error: z.string() }),
  z.object({ status: z.literal("unknown"), error: z.string() }),
]);
export interface InboxDeliveryRequest extends InboxSend {
  kind: "reply" | "forward";
  item: InboxItem;
}
export interface InboxDeliveryAdapter {
  /** Resolve the ORIGINAL channel/Agent permission; do not create an Inbox approval substitute. */
  authorize(input: InboxDeliveryRequest): Promise<boolean>;
  /** Enforce that same permission at dispatch. A failed result guarantees no remote side effect. */
  send(input: InboxDeliveryRequest): Promise<z.infer<typeof DeliveryResultSchema>>;
  /** Read-only lookup: absence is not proof of non-delivery. Never dispatch or release an uncertain claim. */
  reconcile?(input: {
    operation: InboxExternalOperation;
    source: InboxSource;
  }): Promise<{ status: "succeeded"; externalId: string } | null>;
}
export interface ExternalOptions {
  database: DaemonDatabase;
  now: () => number;
  newId: () => string;
  todoAdapter?: InboxTodoAdapter;
  deliveryAdapter?: InboxDeliveryAdapter;
}
function previous(
  options: ExternalOptions,
  input: InboxSend | InboxTodoRequest,
  kind: InboxExternalOperation["kind"],
) {
  const value = options.database.read((sql) => externalOperation(sql, input, input.actionId));
  if (value && (value.kind !== kind || value.fingerprint !== JSON.stringify(input))) {
    throw new InboxError("ACTION_CONFLICT", "Action ID already has a different request");
  }
  return value;
}
function receipt(
  options: ExternalOptions,
  input: InboxSend | InboxTodoRequest,
  kind: InboxExternalOperation["kind"],
  item: InboxItem,
): InboxExternalOperation {
  return {
    ownerId: input.ownerId,
    scopeId: input.scopeId,
    actionId: input.actionId,
    kind,
    key: item.key,
    version: item.version,
    revision: item.revision,
    fingerprint: JSON.stringify(input),
    status: "claimed",
    at: options.now(),
  };
}
function finish(options: ExternalOptions, result: InboxExternalOperation) {
  return options.database.write((sql) => settle(sql, options, result));
}
function settle(sql: WriteSql, options: ExternalOptions, result: InboxExternalOperation) {
  const current = externalOperation(sql, result, result.actionId);
  if (!current) throw new InboxError("NOT_FOUND", "External claim not found");
  if (current.status === "succeeded") {
    if (result.status === "succeeded" && current.externalId !== result.externalId)
      throw new InboxError("RESULT_CONFLICT", "Adapter returned a different external result");
    return current;
  }
  saveExternalOperation(sql, result);
  record(sql, result, {
    actionId: options.newId(),
    kind: `${result.kind}_result`,
    at: options.now(),
    data: result,
  });
  return result;
}
function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export async function convertToTodo(
  options: ExternalOptions,
  raw: InboxTodoRequest,
): Promise<InboxExternalOperation> {
  const input = InboxTodoRequestSchema.parse(raw);
  const existing = previous(options, input, "todo");
  if (existing?.status === "succeeded") return existing;
  const adapter = options.todoAdapter;
  if (!adapter) throw new InboxError("ADAPTER_UNAVAILABLE", "Todo adapter is not configured");
  const claim = options.database.write((sql) => {
    const current = externalOperation(sql, input, input.actionId);
    if (current) return current;
    const item = requireItem(sql, input);
    const value = receipt(options, input, "todo", item);
    claimOperation(sql, value);
    return value;
  });
  const linked = options.database.read((sql) => todoLink(sql, input, input.key));
  if (linked)
    return finish(options, {
      ...claim,
      status: "succeeded",
      externalId: linked.todoId,
      error: undefined,
    });
  const origin = options.database.read((sql) => version(sql, input, input.key, claim.version));
  if (!origin) throw new InboxError("NOT_FOUND", "Claimed source version not found");
  const idempotencyKey = `inbox-todo:${createHash("sha256")
    .update(JSON.stringify([input.ownerId, input.scopeId, input.key]))
    .digest("hex")}`;
  let todoId: string;
  try {
    ({ todoId } = z.object({ todoId: z.string().min(1) }).parse(
      await adapter.ensureTodo({
        ownerId: input.ownerId,
        scopeId: input.scopeId,
        key: input.key,
        source: origin.source,
        sourceVersion: origin.version,
        sourceUrl: origin.sourceUrl,
        title: input.title ?? (origin.body || "Inbox item"),
        idempotencyKey,
      }),
    ));
  } catch (error) {
    return finish(options, { ...claim, status: "failed", error: message(error) });
  }
  const result: InboxExternalOperation = {
    ...claim,
    status: "succeeded",
    externalId: todoId,
    error: undefined,
  };
  return options.database.write((sql) => {
    saveTodoLink(sql, {
      ownerId: input.ownerId,
      scopeId: input.scopeId,
      key: input.key,
      todoId,
      sourceVersion: claim.version,
      idempotencyKey,
    });
    return settle(sql, options, result);
  });
}

export async function deliver(
  options: ExternalOptions,
  raw: InboxSend,
  kind: "reply" | "forward",
): Promise<InboxExternalOperation> {
  const input = InboxSendSchema.parse(raw);
  if (kind === "forward" && !input.destination)
    throw new InboxError(
      "DESTINATION_REQUIRED",
      "Forward requires an original-channel destination",
    );
  const existing = previous(options, input, kind);
  if (existing && existing.status !== "failed") return existing;
  const adapter = options.deliveryAdapter;
  if (!adapter) throw new InboxError("ADAPTER_UNAVAILABLE", "Delivery adapter is not configured");
  const item = options.database.read((sql) => requireItem(sql, input));
  const request: InboxDeliveryRequest = { ...input, kind, item };
  if (!(await adapter.authorize(request)))
    throw new InboxError("PERMISSION_DENIED", "Original source permission is required");
  const claimed = options.database.write((sql) => {
    const current = externalOperation(sql, input, input.actionId);
    if (current) {
      if (current.fingerprint !== JSON.stringify(input) || current.kind !== kind)
        throw new InboxError("ACTION_CONFLICT", "Action ID already has a different request");
      if (current.status !== "failed") return { value: current, dispatch: false };
    }
    const currentItem = requireItem(sql, { ...input, expectedRevision: item.revision });
    if (currentItem.provenance?.deleted)
      throw new InboxError("SOURCE_DELETED", "Cannot send from a deleted source");
    if (unresolvedDelivery(sql, input, input.key))
      throw new InboxError(
        "DELIVERY_UNRESOLVED",
        "An earlier delivery result is unknown; reconcile it before sending",
      );
    const value = receipt(options, input, kind, currentItem);
    if (current) {
      saveExternalOperation(sql, value);
      record(sql, input, {
        actionId: options.newId(),
        kind: `${kind}_retry_claim`,
        at: options.now(),
        data: value,
      });
    } else claimOperation(sql, value);
    return { value, dispatch: true };
  });
  if (!claimed.dispatch) return claimed.value;
  let result: z.infer<typeof DeliveryResultSchema>;
  try {
    result = DeliveryResultSchema.parse(await adapter.send(request));
  } catch (error) {
    result = { status: "unknown", error: message(error) };
  }
  // Persistence failures deliberately leave the committed claim. Never retry dispatch.
  return finish(options, { ...claimed.value, ...result });
}

export async function reconcileDelivery(
  options: ExternalOptions,
  raw: InboxAction,
): Promise<InboxExternalOperation> {
  const input = InboxActionSchema.parse(raw);
  const claim = options.database.read((sql) => externalOperation(sql, input, input.actionId));
  if (!claim || claim.kind === "todo" || claim.kind === "followup")
    throw new InboxError("NOT_FOUND", "Delivery claim not found");
  if (claim.status === "succeeded" || claim.status === "failed") return claim;
  const adapter = options.deliveryAdapter;
  if (!adapter?.reconcile)
    throw new InboxError("ADAPTER_UNAVAILABLE", "Delivery receipt lookup is not configured");
  const original = InboxSendSchema.parse(JSON.parse(claim.fingerprint));
  const item = options.database.read((sql) => {
    const current = loadItem(sql, input, claim.key);
    const origin = version(sql, input, claim.key, claim.version);
    if (!current || !origin) throw new InboxError("NOT_FOUND", "Claimed source version not found");
    return { ...current, ...origin, revision: claim.revision };
  });
  if (!(await adapter.authorize({ ...original, kind: claim.kind, item })))
    throw new InboxError("PERMISSION_DENIED", "Original source permission is required");
  const result = await adapter.reconcile({ operation: claim, source: item.source });
  if (!result) return claim;
  const confirmed = z
    .object({ status: z.literal("succeeded"), externalId: z.string().min(1) })
    .parse(result);
  return finish(options, { ...claim, ...confirmed, error: undefined });
}
