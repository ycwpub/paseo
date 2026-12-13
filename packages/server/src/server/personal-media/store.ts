import { createHash } from "node:crypto";
import {
  MediaListSchema,
  MediaMutationSchema,
  MediaSyncSchema,
  type MediaMutation,
} from "@getpaseo/protocol/personal-media";
import type { DaemonDatabase, ReadSql, WriteSql } from "../database/index.js";

export class MediaError extends Error {
  constructor(
    readonly code: string,
    message = code,
  ) {
    super(message);
    this.name = "MediaError";
  }
}
export interface MediaEntity {
  ownerId: string;
  id: string;
  revision: number;
  deleted: boolean;
  updatedAt: string;
}
export type EntityKind = "recording" | "review" | "rule" | "call" | "subscription" | "schedule";
export interface PayloadRow {
  payload: string;
}
export function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export function encode(value: unknown): string {
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) > 2 * 1024 * 1024) throw new MediaError("PAYLOAD_TOO_LARGE");
  return json;
}
export function bounded(limit = 100): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new MediaError("BAD_LIMIT");
  return limit;
}
export function readEntity<T extends MediaEntity>(
  sql: ReadSql,
  kind: EntityKind,
  ownerId: string,
  id: string,
  allowDeleted = false,
): T {
  const row = sql.get<PayloadRow>(
    "SELECT payload FROM personal_media_entities WHERE owner_id=? AND kind=? AND id=?",
    ownerId,
    kind,
    id,
  );
  if (!row) throw new MediaError("NOT_FOUND");
  const entity = JSON.parse(row.payload) as T;
  if (entity.deleted && !allowDeleted) throw new MediaError("DELETED");
  return entity;
}
export class PersonalMediaStore {
  constructor(
    readonly database: DaemonDatabase,
    readonly now: () => string = () => new Date().toISOString(),
  ) {}
  get<T extends MediaEntity>(kind: EntityKind, ownerId: string, id: string): T {
    return this.database.read((sql) => readEntity<T>(sql, kind, ownerId, id));
  }
  list<T extends MediaEntity>(
    kind: EntityKind,
    raw: { ownerId: string; limit?: number; offset?: number },
  ): T[] {
    const input = MediaListSchema.parse(raw);
    return this.database.read((sql) =>
      sql
        .all<PayloadRow>(
          "SELECT payload FROM personal_media_entities WHERE owner_id=? AND kind=? AND deleted=0 ORDER BY updated_at DESC,id LIMIT ? OFFSET ?",
          input.ownerId,
          kind,
          bounded(input.limit),
          input.offset ?? 0,
        )
        .map((r) => JSON.parse(r.payload) as T),
    );
  }
  put<T extends MediaEntity>(sql: WriteSql, kind: EntityKind, entity: T): T {
    const payload = encode(entity);
    sql.run(
      "INSERT INTO personal_media_entities VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id,kind,id) DO UPDATE SET revision=excluded.revision,deleted=excluded.deleted,updated_at=excluded.updated_at,payload=excluded.payload",
      entity.ownerId,
      kind,
      entity.id,
      entity.revision,
      Number(entity.deleted),
      entity.updatedAt,
      payload,
    );
    sql.run(
      "INSERT INTO personal_media_changes(owner_id,kind,entity_id,revision,deleted,payload) VALUES(?,?,?,?,?,?)",
      entity.ownerId,
      kind,
      entity.id,
      entity.revision,
      Number(entity.deleted),
      entity.deleted
        ? encode({
            ownerId: entity.ownerId,
            id: entity.id,
            revision: entity.revision,
            deleted: true,
            updatedAt: entity.updatedAt,
          })
        : payload,
    );
    return entity;
  }
  create<T extends MediaEntity>(kind: EntityKind, entity: T): T {
    return this.database.write((sql) => {
      const row = sql.get<{ deleted: number }>(
        "SELECT deleted FROM personal_media_entities WHERE owner_id=? AND kind=? AND id=?",
        entity.ownerId,
        kind,
        entity.id,
      );
      if (row) throw new MediaError(row.deleted ? "DELETED" : "ALREADY_EXISTS");
      return this.put(sql, kind, entity);
    });
  }
  mutate<T extends MediaEntity>(
    kind: EntityKind,
    raw: MediaMutation,
    change: (entity: T, sql: WriteSql) => T,
  ): T {
    const input = MediaMutationSchema.parse(raw);
    return this.database.write((sql) => {
      const old = readEntity<T>(sql, kind, input.ownerId, input.id);
      if (old.revision !== input.expectedRevision) throw new MediaError("REVISION_CONFLICT");
      return this.put(sql, kind, {
        ...change(old, sql),
        ownerId: old.ownerId,
        id: old.id,
        revision: old.revision + 1,
        updatedAt: this.now(),
      });
    });
  }
  sync(raw: { ownerId: string; after: number; limit?: number }) {
    const input = MediaSyncSchema.parse(raw);
    return this.database.read((sql) => {
      const rows = sql.all<{
        sequence: number;
        kind: string;
        entity_id: string;
        revision: number;
        deleted: number;
        payload: string;
      }>(
        "SELECT * FROM personal_media_changes WHERE owner_id=? AND sequence>? ORDER BY sequence LIMIT ?",
        input.ownerId,
        input.after,
        bounded(input.limit),
      );
      return {
        cursor: rows.at(-1)?.sequence ?? input.after,
        changes: rows.map((r) => ({
          sequence: r.sequence,
          kind: r.kind,
          entityId: r.entity_id,
          revision: r.revision,
          deleted: !!r.deleted,
          entity: JSON.parse(r.payload) as unknown,
        })),
      };
    });
  }
  effectHealth(raw: { ownerId: string; limit?: number; offset?: number }) {
    const input = MediaListSchema.parse(raw);
    return this.database.read((sql) =>
      sql
        .all<{ kind: string; key: string; request: string; payload: string }>(
          "SELECT kind,key,request,payload FROM personal_media_receipts WHERE owner_id=? AND json_extract(payload,'$.status') IN ('claiming','unknown','done') ORDER BY kind,key LIMIT ? OFFSET ?",
          input.ownerId,
          bounded(input.limit),
          input.offset ?? 0,
        )
        .map((r) => ({
          kind: r.kind,
          key: r.key,
          requestHash: r.request,
          status: JSON.parse(r.payload).status as "claiming" | "unknown" | "done",
        })),
    );
  }
  replay<T>(ownerId: string, kind: string, key: string, request: unknown, execute: () => T): T {
    if (!key || key.length > 200) throw new MediaError("BAD_KEY");
    const signature = digest(request);
    return this.database.write((sql) => {
      const old = sql.get<{ request: string; payload: string }>(
        "SELECT request,payload FROM personal_media_receipts WHERE owner_id=? AND kind=? AND key=?",
        ownerId,
        kind,
        key,
      );
      if (old) {
        if (old.request !== signature) throw new MediaError("KEY_CONFLICT");
        return JSON.parse(old.payload) as T;
      }
      const result = execute();
      sql.run(
        "INSERT INTO personal_media_receipts VALUES(?,?,?,?,?)",
        ownerId,
        kind,
        key,
        signature,
        encode(result),
      );
      return result;
    });
  }
}
