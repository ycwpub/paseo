import {
  PersonalTaskDependencySchema,
  type PersonalTodo,
  type PersonalTaskDependency,
} from "@getpaseo/protocol/personal-tasks";
import type { ReadSql, WriteSql } from "../database/index.js";
import { PersonalTaskError } from "./task-errors.js";
import {
  readTodo,
  assertRevision,
  saveTodo,
  appendTaskEvent,
  type TaskMutation,
} from "./task-store.js";

export interface SetDependenciesInput extends TaskMutation {
  dependencies: PersonalTaskDependency[];
}
interface TargetRow {
  target_id: string;
}

export function isDependencyBlocked(sql: ReadSql, todo: PersonalTodo): boolean {
  const rows = sql.all<TargetRow>(
    "SELECT target_id FROM personal_tasks_dependencies WHERE todo_id = ? AND kind = 'after'",
    todo.id,
  );
  return rows.some((row) => {
    const target = readTodo(sql, {
      ownerId: todo.ownerId,
      todoId: row.target_id,
    });
    return (
      target.state !== "completed" ||
      !(target.completionKind === "manual" || target.acceptedReviewId)
    );
  });
}

export function replaceDependencies(
  sql: WriteSql,
  input: SetDependenciesInput,
  at: string,
): PersonalTodo {
  const parsed = PersonalTaskDependencySchema.array().max(100).safeParse(input.dependencies);
  if (!parsed.success)
    throw new PersonalTaskError("INVALID_INPUT", input.todoId, parsed.error.message);
  const todo = readTodo(sql, input);
  assertRevision(todo, input.expectedRevision);
  if (todo.activeRunId || ["running", "review", "completed", "canceled"].includes(todo.state))
    throw new PersonalTaskError(
      "INVALID_STATE",
      todo.id,
      "Cannot replace dependencies in this state",
    );
  sql.run("DELETE FROM personal_tasks_dependencies WHERE todo_id = ?", todo.id);
  const seen = new Set<string>();
  for (const dependency of parsed.data) {
    readTodo(sql, { ownerId: todo.ownerId, todoId: dependency.todoId });
    const key = `${dependency.kind}:${dependency.todoId}`;
    if (seen.has(key))
      throw new PersonalTaskError("INVALID_INPUT", todo.id, "Duplicate dependency");
    seen.add(key);
    const reachesSelf = sql.get<{ id: string }>(
      `WITH RECURSIVE reachable(id) AS (
      SELECT ? UNION SELECT d.target_id FROM personal_tasks_dependencies d JOIN reachable r ON d.todo_id = r.id
    ) SELECT id FROM reachable WHERE id = ? LIMIT 1`,
      dependency.todoId,
      todo.id,
    );
    if (reachesSelf)
      throw new PersonalTaskError("DEPENDENCY_CYCLE", todo.id, "Dependency creates a cycle");
    sql.run(
      "INSERT INTO personal_tasks_dependencies(todo_id, target_id, kind) VALUES (?, ?, ?)",
      todo.id,
      dependency.todoId,
      dependency.kind,
    );
  }
  const blocked = isDependencyBlocked(sql, todo);
  let state = todo.state;
  if (state === "ready" && blocked) state = "waiting_external";
  if (todo.blockedByDependencies && !blocked) state = "ready";
  const next = saveTodo(sql, {
    ...todo,
    dependencies: parsed.data,
    state,
    blockedByDependencies: state === "waiting_external" && blocked,
    revision: todo.revision + 1,
    updatedAt: at,
  });
  appendTaskEvent(sql, {
    ownerId: todo.ownerId,
    entityId: todo.id,
    kind: "todo.dependencies_changed",
    revision: next.revision,
    at,
    detail: { dependencies: parsed.data },
  });
  return next;
}

export function refreshDependents(sql: WriteSql, todo: PersonalTodo, at: string): void {
  const rows = sql.all<{ todo_id: string }>(
    "SELECT todo_id FROM personal_tasks_dependencies WHERE target_id = ? AND kind = 'after'",
    todo.id,
  );
  for (const row of rows) {
    const dependent = readTodo(sql, {
      ownerId: todo.ownerId,
      todoId: row.todo_id,
    });
    const blocked = isDependencyBlocked(sql, dependent);
    const releases = dependent.blockedByDependencies && !blocked;
    const revokes = dependent.state === "ready" && blocked;
    if (!releases && !revokes) continue;
    const state = releases ? "ready" : "waiting_external";
    const next = saveTodo(sql, {
      ...dependent,
      state,
      blockedByDependencies: blocked,
      revision: dependent.revision + 1,
      updatedAt: at,
    });
    appendTaskEvent(sql, {
      ownerId: todo.ownerId,
      entityId: next.id,
      kind: "todo.dependencies_refreshed",
      revision: next.revision,
      at,
      detail: { state, predecessorId: todo.id },
    });
  }
}
