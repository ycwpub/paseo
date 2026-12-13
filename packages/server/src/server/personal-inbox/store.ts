import {
  InboxEventSchema,
  InboxItemSchema,
  InboxSettingsSchema,
  InboxJournalSchema,
  type InboxContext,
  type InboxEvent,
  type InboxItem,
  type InboxSource,
  type InboxSettings,
  type InboxList,
  type InboxHistory,
} from "@getpaseo/protocol/personal-inbox";
import type { ReadSql, WriteSql } from "../database/index.js";

interface JsonRow {
  data: string;
}

export function sourceKey(source: InboxSource): string {
  return JSON.stringify([source.kind, source.account, source.item]);
}

export function loadItem(sql: ReadSql, context: InboxContext, key: string): InboxItem | null {
  const row = sql.get<JsonRow>(
    "SELECT data FROM personal_inbox_items WHERE owner=? AND scope=? AND key=?",
    context.ownerId,
    context.scopeId,
    key,
  );
  return row ? InboxItemSchema.parse(JSON.parse(row.data)) : null;
}

export function saveItem(sql: WriteSql, item: InboxItem): void {
  sql.run(
    "INSERT INTO personal_inbox_items VALUES (?,?,?,?) ON CONFLICT(owner,scope,key) DO UPDATE SET data=excluded.data",
    item.ownerId,
    item.scopeId,
    item.key,
    JSON.stringify(item),
  );
}

export function listItems(sql: ReadSql, context: InboxList): InboxItem[] {
  const where = ["owner=?", "scope=?", "key>?"];
  const params: import("../database/index.js").SqlValue[] = [
    context.ownerId,
    context.scopeId,
    context.afterKey ?? "",
  ];
  if (!context.includeMerged) where.push("json_extract(data,'$.mergedInto') IS NULL");
  for (const field of ["tier", "folderId", "muted"] as const) {
    if (context[field] !== undefined) {
      where.push(`json_extract(data,'$.${field}')=?`);
      params.push(field === "muted" ? Number(context[field]) : context[field]);
    }
  }
  if (context.done !== undefined)
    where.push(
      context.done
        ? "json_extract(data,'$.done') IS NOT NULL"
        : "json_extract(data,'$.done') IS NULL",
    );
  return sql
    .all<JsonRow>(
      `SELECT data FROM personal_inbox_items WHERE ${where.join(" AND ")} ORDER BY key LIMIT ?`,
      ...params,
      context.limit ?? 100,
    )
    .map((row) => InboxItemSchema.parse(JSON.parse(row.data)));
}

export function history(sql: ReadSql, context: InboxHistory, key: string): InboxEvent[] {
  return sql
    .all<JsonRow>(
      "SELECT data FROM personal_inbox_versions WHERE owner=? AND scope=? AND key=? AND rowid<? ORDER BY rowid DESC LIMIT ?",
      context.ownerId,
      context.scopeId,
      key,
      context.beforeSequence ?? Number.MAX_SAFE_INTEGER,
      context.limit ?? 100,
    )
    .map((row) => InboxEventSchema.parse(JSON.parse(row.data)));
}

export function historyPage(sql: ReadSql, context: InboxHistory) {
  const limit = context.limit ?? 100;
  const rows = sql.all<JsonRow & { sequence: number }>(
    "SELECT rowid AS sequence,data FROM personal_inbox_versions WHERE owner=? AND scope=? AND key=? AND rowid<? ORDER BY rowid DESC LIMIT ?",
    context.ownerId,
    context.scopeId,
    context.key,
    context.beforeSequence ?? Number.MAX_SAFE_INTEGER,
    limit + 1,
  );
  const entries = rows.slice(0, limit).map((row) => ({
    sequence: row.sequence,
    event: InboxEventSchema.parse(JSON.parse(row.data)),
  }));
  return { entries, nextBeforeSequence: rows.length > limit ? entries.at(-1)!.sequence : null };
}

export function version(
  sql: ReadSql,
  context: InboxContext,
  key: string,
  versionId: string,
): InboxEvent | null {
  const row = sql.get<JsonRow>(
    "SELECT data FROM personal_inbox_versions WHERE owner=? AND scope=? AND key=? AND version=?",
    context.ownerId,
    context.scopeId,
    key,
    versionId,
  );
  return row ? InboxEventSchema.parse(JSON.parse(row.data)) : null;
}

export interface CursorContext extends InboxContext {
  kind: string;
  account: string;
}
export function cursor(sql: ReadSql, context: CursorContext): string | null {
  const row = sql.get<{ cursor: string }>(
    "SELECT cursor FROM personal_inbox_cursors WHERE owner=? AND scope=? AND kind=? AND account=?",
    context.ownerId,
    context.scopeId,
    context.kind,
    context.account,
  );
  return row ? row.cursor : null;
}

export class InboxError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "InboxError";
  }
}

export function requireItem(
  sql: ReadSql,
  input: InboxContext & { key: string; expectedVersion: string; expectedRevision?: number },
): InboxItem {
  const item = loadItem(sql, input, input.key);
  if (!item) throw new InboxError("NOT_FOUND", "Inbox item not found in this owner and scope");
  if (item.version !== input.expectedVersion)
    throw new InboxError("STALE_VERSION", "The source version changed");
  if (input.expectedRevision !== undefined && item.revision !== input.expectedRevision)
    throw new InboxError("STALE_REVISION", "The item revision changed");
  return item;
}

export function settings(sql: ReadSql, context: InboxContext): InboxSettings {
  const row = sql.get<JsonRow>(
    "SELECT data FROM personal_inbox_settings WHERE owner=? AND scope=?",
    context.ownerId,
    context.scopeId,
  );
  return row
    ? InboxSettingsSchema.parse(JSON.parse(row.data))
    : { rules: [], folders: [], revision: 0 };
}

export function saveSettings(sql: WriteSql, context: InboxContext, data: InboxSettings): void {
  sql.run(
    "INSERT INTO personal_inbox_settings VALUES (?,?,?) ON CONFLICT(owner,scope) DO UPDATE SET data=excluded.data",
    context.ownerId,
    context.scopeId,
    JSON.stringify(data),
  );
}

export function record(
  sql: WriteSql,
  context: InboxContext,
  input: { actionId: string; kind: string; at: number; data: unknown },
): void {
  sql.run(
    "INSERT INTO personal_inbox_journal(owner,scope,action_id,kind,at,data) VALUES (?,?,?,?,?,?)",
    context.ownerId,
    context.scopeId,
    input.actionId,
    input.kind,
    input.at,
    JSON.stringify(input.data),
  );
}

export function journal(
  sql: ReadSql,
  context: InboxContext & { afterSequence?: number; limit?: number },
) {
  interface Row {
    sequence: number;
    action_id: string;
    kind: string;
    at: number;
    data: string;
  }
  return sql
    .all<Row>(
      "SELECT sequence,action_id,kind,at,data FROM personal_inbox_journal WHERE owner=? AND scope=? AND sequence>? ORDER BY sequence LIMIT ?",
      context.ownerId,
      context.scopeId,
      context.afterSequence ?? 0,
      Math.min(context.limit ?? 100, 200),
    )
    .map((row) =>
      InboxJournalSchema.parse({
        ...context,
        sequence: row.sequence,
        actionId: row.action_id,
        kind: row.kind,
        at: row.at,
        data: JSON.parse(row.data),
      }),
    );
}

export function operation(sql: ReadSql, context: InboxContext, actionId: string) {
  return sql.get<{ kind: string; data: string }>(
    "SELECT kind,data FROM personal_inbox_journal WHERE owner=? AND scope=? AND action_id=?",
    context.ownerId,
    context.scopeId,
    actionId,
  );
}
