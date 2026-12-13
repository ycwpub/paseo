import {
  InboxExternalOperationSchema,
  InboxTodoLinkSchema,
  type InboxContext,
  type InboxExternalOperation,
  type InboxTodoLink,
} from "@getpaseo/protocol/personal-inbox";
import type { ReadSql, WriteSql } from "../database/index.js";
import { InboxError, operation, record } from "./store.js";

interface JsonRow {
  data: string;
}
export function externalOperation(
  sql: ReadSql,
  context: InboxContext,
  actionId: string,
): InboxExternalOperation | null {
  const row = sql.get<JsonRow>(
    "SELECT data FROM personal_inbox_external_operations WHERE owner=? AND scope=? AND action_id=?",
    context.ownerId,
    context.scopeId,
    actionId,
  );
  return row ? InboxExternalOperationSchema.parse(JSON.parse(row.data)) : null;
}
export function saveExternalOperation(sql: WriteSql, value: InboxExternalOperation) {
  sql.run(
    "UPDATE personal_inbox_external_operations SET data=? WHERE owner=? AND scope=? AND action_id=?",
    JSON.stringify(value),
    value.ownerId,
    value.scopeId,
    value.actionId,
  );
}
export function claimOperation(sql: WriteSql, value: InboxExternalOperation) {
  if (operation(sql, value, value.actionId))
    throw new InboxError("ACTION_CONFLICT", "Action ID already has a different request");
  sql.run(
    "INSERT INTO personal_inbox_external_operations VALUES (?,?,?,?,?)",
    value.ownerId,
    value.scopeId,
    value.actionId,
    value.key,
    JSON.stringify(value),
  );
  record(sql, value, {
    actionId: value.actionId,
    kind: `${value.kind}_claim`,
    at: value.at,
    data: value,
  });
}
export function unresolvedDelivery(sql: ReadSql, context: InboxContext, key: string) {
  return sql.get<JsonRow>(
    `SELECT data FROM personal_inbox_external_operations WHERE owner=? AND scope=? AND key=?
    AND json_extract(data,'$.kind') IN ('reply','forward') AND json_extract(data,'$.status') IN ('claimed','unknown') LIMIT 1`,
    context.ownerId,
    context.scopeId,
    key,
  );
}
export function unresolvedFollowup(sql: ReadSql, context: InboxContext, key: string) {
  return sql.get<JsonRow>(
    `SELECT data FROM personal_inbox_external_operations WHERE owner=? AND scope=? AND key=?
    AND json_extract(data,'$.kind')='followup' AND json_extract(data,'$.status') IN ('claimed','unknown') LIMIT 1`,
    context.ownerId,
    context.scopeId,
    key,
  );
}
export function todoLink(sql: ReadSql, context: InboxContext, key: string): InboxTodoLink | null {
  const row = sql.get<JsonRow>(
    "SELECT data FROM personal_inbox_todo_links WHERE owner=? AND scope=? AND key=?",
    context.ownerId,
    context.scopeId,
    key,
  );
  return row ? InboxTodoLinkSchema.parse(JSON.parse(row.data)) : null;
}
export function todoSources(sql: ReadSql, context: InboxContext, todoId: string): InboxTodoLink[] {
  return sql
    .all<JsonRow>(
      "SELECT data FROM personal_inbox_todo_links WHERE owner=? AND scope=? AND todo_id=? ORDER BY key LIMIT 200",
      context.ownerId,
      context.scopeId,
      todoId,
    )
    .map((row) => InboxTodoLinkSchema.parse(JSON.parse(row.data)));
}
export function saveTodoLink(sql: WriteSql, link: InboxTodoLink) {
  const existing = todoLink(sql, link, link.key);
  if (existing) {
    if (existing.todoId !== link.todoId)
      throw new InboxError(
        "TODO_CONFLICT",
        "Adapter returned a different Todo for the same origin",
      );
    return;
  }
  sql.run(
    "INSERT INTO personal_inbox_todo_links VALUES (?,?,?,?,?)",
    link.ownerId,
    link.scopeId,
    link.key,
    link.todoId,
    JSON.stringify(link),
  );
}
