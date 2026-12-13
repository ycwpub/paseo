import {
  ArchiveAccessSchema,
  ArchiveSourceSchema,
  type ArchiveAccess,
  type ArchiveScope,
  type ArchiveSource,
} from "@getpaseo/protocol/knowledge-archive";
import type { ReadSql, SqlValue } from "../database/index.js";

export class ArchiveError extends Error {
  constructor(
    readonly code: "not-found" | "forbidden" | "disabled" | "conflict" | "locked",
    message: string,
  ) {
    super(message);
    this.name = "ArchiveError";
  }
}
export function readSource(sql: ReadSql, id: string): ArchiveSource {
  const row = sql.get<{ payload: string }>(
    "SELECT payload FROM knowledge_archive_sources WHERE id = ?",
    id,
  );
  if (!row) throw new ArchiveError("not-found", "Source not found");
  return ArchiveSourceSchema.parse(JSON.parse(row.payload));
}
export function authorizeScope(access: ArchiveAccess, source: ArchiveSource): void {
  ArchiveAccessSchema.parse(access);
  const scope = source.scope;
  if (
    access.ownerId !== source.ownerId ||
    !(
      scope.type === "owner" ||
      (scope.type === "project" && access.projectIds.includes(scope.id)) ||
      (scope.type === "assistant" && access.assistantIds.includes(scope.id))
    )
  )
    throw new ArchiveError("forbidden", "Source scope is not authorized");
}
export function authorize(access: ArchiveAccess, source: ArchiveSource): void {
  authorizeScope(access, source);
  if (!source.enabled || source.forgotten)
    throw new ArchiveError("disabled", "Source is disabled or forgotten");
}
export function visibleSources(
  access: ArchiveAccess,
  scope?: ArchiveScope,
  includeDisabled = false,
): { clause: string; values: SqlValue[] } {
  ArchiveAccessSchema.parse(access);
  const values: SqlValue[] = [
    access.ownerId,
    JSON.stringify(access.projectIds),
    JSON.stringify(access.assistantIds),
  ];
  let clause = `s.owner_id = ? AND (s.scope_type = 'owner' OR
    (s.scope_type = 'project' AND s.scope_id IN (SELECT value FROM json_each(?))) OR
    (s.scope_type = 'assistant' AND s.scope_id IN (SELECT value FROM json_each(?))))`;
  if (!includeDisabled)
    clause +=
      " AND json_extract(s.payload, '$.enabled') = 1 AND json_extract(s.payload, '$.forgotten') = 0";
  if (scope) {
    clause += " AND s.scope_type = ? AND s.scope_id = ?";
    values.push(scope.type, scope.type === "owner" ? "" : scope.id);
  }
  return { clause, values };
}
export type SerializeArchive = <T>(operation: () => Promise<T>) => Promise<T>;
