import {
  DeviceRegistrationSchema,
  DeviceToolRequestSchema,
  DeviceToolReceiptSchema,
  deviceToolCanonicalJson,
  isDeviceToolWrite,
  type DeviceRegistration,
  type DeviceToolRequest,
  type DeviceToolReceipt,
} from "../../../../protocol/src/device-tools.js";
import type { ReadSql, SqlValue, WriteSql } from "../database/index.js";

export const REQUEST_BATCH_SIZE = 100;
export interface RequestScope {
  ownerId?: string;
  deviceId?: string;
  requestId?: string;
}
const activeStates = "state IN ('pending','confirmed','executing')";

export interface StoredDevice {
  device_id: string;
  owner_id: string;
  registration: string;
  revision: number;
  revoked: number;
  is_primary: number;
  updated_at: number;
  connection_id: string | null;
  advertised: string;
}
export function device(sql: ReadSql, owner: string, id: string): StoredDevice {
  const row = sql.get<StoredDevice>(
    "SELECT * FROM device_tools_devices WHERE owner_id = ? AND device_id = ?",
    owner,
    id,
  );
  if (!row) throw new Error("Device not found");
  return row;
}
export function registration(row: StoredDevice): DeviceRegistration {
  return DeviceRegistrationSchema.parse(JSON.parse(row.registration));
}
export function devices(sql: ReadSql, owner: string): StoredDevice[] {
  return sql.all<StoredDevice>(
    "SELECT * FROM device_tools_devices WHERE owner_id = ? ORDER BY updated_at DESC, device_id",
    owner,
  );
}
export function findRequest(sql: ReadSql, owner: string, id: string): DeviceToolRequest | null {
  const row = sql.get<{ request: string }>(
    "SELECT request FROM device_tools_requests WHERE owner_id = ? AND request_id = ?",
    owner,
    id,
  );
  return row ? DeviceToolRequestSchema.parse(JSON.parse(row.request)) : null;
}
export function request(sql: ReadSql, owner: string, id: string): DeviceToolRequest {
  const value = findRequest(sql, owner, id);
  if (!value) throw new Error("Request not found");
  return value;
}
export function result(sql: ReadSql, r: DeviceToolRequest): DeviceToolReceipt | null {
  if (!r.claimId || !["succeeded", "failed", "unknown"].includes(r.state)) return null;
  const row = sql.get<{ receipt: string }>(
    `SELECT receipt FROM device_tools_results
    WHERE owner_id = ? AND device_id = ? AND request_id = ? AND revision = ? AND claim_id = ?
      AND json_extract(receipt, '$.status') = ? ORDER BY rowid DESC LIMIT 1`,
    r.ownerId,
    r.deviceId,
    r.requestId,
    r.revision,
    r.claimId,
    r.state,
  );
  if (!row) return null;
  const receipt = DeviceToolReceiptSchema.parse(JSON.parse(row.receipt));
  return receipt.requestId === r.requestId &&
    receipt.revision === r.revision &&
    receipt.claimId === r.claimId &&
    receipt.status === r.state
    ? receipt
    : null;
}
export function activeRequestBatch(sql: ReadSql, scope: RequestScope, afterSequence = 0) {
  const conditions = [activeStates, "sequence > ?"];
  const params: SqlValue[] = [afterSequence];
  for (const [column, value] of [
    ["owner_id", scope.ownerId],
    ["device_id", scope.deviceId],
    ["request_id", scope.requestId],
  ] as const) {
    if (value !== undefined) {
      conditions.push(`${column} = ?`);
      params.push(value);
    }
  }
  return sql
    .all<{ sequence: number; request: string }>(
      `SELECT sequence, request FROM device_tools_requests WHERE ${conditions.join(" AND ")} ORDER BY sequence LIMIT ?`,
      ...params,
      REQUEST_BATCH_SIZE,
    )
    .map((row) => ({
      sequence: row.sequence,
      request: DeviceToolRequestSchema.parse(JSON.parse(row.request)),
    }));
}
function* activeRequests(sql: ReadSql, scope: RequestScope): Iterable<DeviceToolRequest> {
  let afterSequence = 0;
  while (true) {
    const batch = activeRequestBatch(sql, scope, afterSequence);
    for (const row of batch) yield row.request;
    if (batch.length < REQUEST_BATCH_SIZE) return;
    afterSequence = batch[batch.length - 1].sequence;
  }
}
export function unknownRequests(
  sql: ReadSql,
  owner: string,
  deviceId: string,
): DeviceToolRequest[] {
  return Array.from(
    sql.iterate<{ request: string }>(
      "SELECT request FROM device_tools_requests WHERE owner_id = ? AND device_id = ? AND state = 'unknown' ORDER BY sequence",
      owner,
      deviceId,
    ),
    (row) => DeviceToolRequestSchema.parse(JSON.parse(row.request)),
  );
}
export function save(sql: WriteSql, value: DeviceToolRequest): DeviceToolRequest {
  const parsed = DeviceToolRequestSchema.parse(value);
  sql.run(
    "UPDATE device_tools_requests SET state = ?, deadline = ?, is_write = ?, request = ? WHERE owner_id = ? AND request_id = ?",
    parsed.state,
    parsed.deadline,
    Number(isDeviceToolWrite(parsed.call.tool)),
    deviceToolCanonicalJson(parsed),
    parsed.ownerId,
    parsed.requestId,
  );
  return parsed;
}
export function invalidate(sql: WriteSql, owner: string, deviceId: string, reason: string) {
  for (const r of activeRequests(sql, { ownerId: owner, deviceId })) {
    save(sql, {
      ...r,
      state: r.state === "executing" && isDeviceToolWrite(r.call.tool) ? "unknown" : "failed",
      reason,
      confirmationId: null,
    });
  }
}
export function firstWrite(
  sql: ReadSql,
  owner: string,
  deviceId: string,
): DeviceToolRequest | undefined {
  const row = sql.get<{ request: string }>(
    `SELECT request FROM device_tools_requests WHERE owner_id = ? AND device_id = ?
      AND is_write = 1 AND state IN ('pending','confirmed','executing','unknown')
      ORDER BY sequence LIMIT 1`,
    owner,
    deviceId,
  );
  return row ? DeviceToolRequestSchema.parse(JSON.parse(row.request)) : undefined;
}
export function nextClaim(sql: ReadSql, owner: string, deviceId: string): DeviceToolRequest | null {
  const first = firstWrite(sql, owner, deviceId);
  const row = sql.get<{ request: string }>(
    `SELECT request FROM device_tools_requests WHERE owner_id = ? AND device_id = ?
      AND state IN ('pending','confirmed')
      AND ((is_write = 0 AND state = 'pending') OR (is_write = 1 AND state = 'confirmed' AND request_id = ?))
      ORDER BY sequence LIMIT 1`,
    owner,
    deviceId,
    first?.requestId ?? null,
  );
  return row ? DeviceToolRequestSchema.parse(JSON.parse(row.request)) : null;
}
export function disconnectRequest(
  sql: WriteSql,
  r: DeviceToolRequest,
  reason: string,
): DeviceToolRequest {
  if (r.state === "executing") {
    return save(sql, {
      ...r,
      state: isDeviceToolWrite(r.call.tool) ? "unknown" : "failed",
      reason,
      confirmationId: null,
    });
  }
  if (r.state === "confirmed" || (r.state === "pending" && r.confirmationId)) {
    return save(sql, { ...r, state: "pending", confirmationId: null, claimId: null });
  }
  return r;
}

/** Lose transient approval, not queued intent; dispatched writes may already have effects. */
export function disconnectRequests(
  sql: WriteSql,
  owner: string,
  deviceId: string,
  reason: string,
): void {
  for (const r of activeRequests(sql, { ownerId: owner, deviceId })) {
    disconnectRequest(sql, r, reason);
  }
}
