import {
  LaunchPersonalTaskSchema,
  ListPersonalTaskRunsSchema,
  PersonalTaskRunSchema,
  RecordPersonalTaskResultSchema,
  type LaunchPersonalTask,
  type ListPersonalTaskRuns,
  type PersonalTaskRun,
  type PersonalTaskRunStatus,
  type RecordPersonalTaskResult,
} from "@getpaseo/protocol/personal-tasks";
import type { ReadSql, WriteSql } from "../database/index.js";
import { PersonalTaskError } from "./task-errors.js";
import { isDependencyBlocked } from "./task-dependencies.js";
import { readPlan } from "./task-plans.js";
import {
  readTodo,
  assertRevision,
  saveTodo,
  appendTaskEvent,
  taskListLimit,
} from "./task-store.js";

export interface RunIdentity {
  ownerId: string;
  runId: string;
}
export interface ClaimRunInput extends LaunchPersonalTask {
  planId?: string;
  planVersion?: number;
}
interface PayloadRow {
  payload: string;
}
export const recoverableRunStatuses: readonly PersonalTaskRunStatus[] = [
  "claimed",
  "running",
  "uncertain",
];

export function readRun(sql: ReadSql, input: RunIdentity): PersonalTaskRun {
  const row = sql.get<PayloadRow>(
    "SELECT payload FROM personal_tasks_runs WHERE id = ?",
    input.runId,
  );
  if (!row) throw new PersonalTaskError("NOT_FOUND", input.runId, "Run not found");
  const run = PersonalTaskRunSchema.parse(JSON.parse(row.payload));
  if (run.ownerId !== input.ownerId)
    throw new PersonalTaskError("FORBIDDEN", run.id, "Run belongs to another owner");
  return run;
}

export function findRun(
  sql: ReadSql,
  input: { ownerId: string; idempotencyKey: string },
): PersonalTaskRun | undefined {
  const row = sql.get<PayloadRow>(
    "SELECT payload FROM personal_tasks_runs WHERE owner_id = ? AND idempotency_key = ?",
    input.ownerId,
    input.idempotencyKey,
  );
  return row ? PersonalTaskRunSchema.parse(JSON.parse(row.payload)) : undefined;
}

function runListPosition(sql: ReadSql, input: ListPersonalTaskRuns) {
  const parsed = ListPersonalTaskRunsSchema.safeParse(input);
  if (!parsed.success) throw new PersonalTaskError("INVALID_INPUT", "runs", parsed.error.message);
  const i = parsed.data;
  if (i.todoId) readTodo(sql, { ownerId: i.ownerId, todoId: i.todoId });
  let afterSequence = 0;
  if (i.afterRunId) {
    const cursor = sql.get<{ sequence: number }>(
      `SELECT rowid AS sequence FROM personal_tasks_runs
       WHERE id = ? AND owner_id = ?${i.todoId ? " AND todo_id = ?" : ""}`,
      i.afterRunId,
      i.ownerId,
      ...(i.todoId ? [i.todoId] : []),
    );
    if (!cursor)
      throw new PersonalTaskError(
        "INVALID_INPUT",
        i.afterRunId,
        "Cursor does not belong to this run list",
      );
    afterSequence = cursor.sequence;
  }
  return { ...i, afterSequence, limit: taskListLimit(i.limit) };
}

export function listRuns(sql: ReadSql, input: ListPersonalTaskRuns): PersonalTaskRun[] {
  const i = runListPosition(sql, input);
  return sql
    .all<PayloadRow>(
      `SELECT payload FROM personal_tasks_runs WHERE owner_id = ?
       AND rowid > ?${i.todoId ? " AND todo_id = ?" : ""}
       ORDER BY rowid LIMIT ?`,
      i.ownerId,
      i.afterSequence,
      ...(i.todoId ? [i.todoId] : []),
      i.limit,
    )
    .map((row) => PersonalTaskRunSchema.parse(JSON.parse(row.payload)));
}

export function listRecoverableRuns(
  sql: ReadSql,
  input: Omit<ListPersonalTaskRuns, "todoId">,
): PersonalTaskRun[] {
  const i = runListPosition(sql, input);
  return sql
    .all<PayloadRow>(
      `SELECT r.payload FROM personal_tasks_runs r
       JOIN personal_tasks_todos t ON t.id = r.todo_id AND t.owner_id = r.owner_id
       WHERE r.owner_id = ? AND r.rowid > ?
       AND r.status IN ('claimed', 'running', 'uncertain')
       AND json_extract(t.payload, '$.activeRunId') = r.id
       ORDER BY r.rowid LIMIT ?`,
      i.ownerId,
      i.afterSequence,
      i.limit,
    )
    .map((row) => PersonalTaskRunSchema.parse(JSON.parse(row.payload)));
}

export function saveRun(sql: WriteSql, run: PersonalTaskRun): PersonalTaskRun {
  const parsed = PersonalTaskRunSchema.parse(run);
  sql.run(
    "UPDATE personal_tasks_runs SET status = ?, payload = ? WHERE id = ?",
    parsed.status,
    JSON.stringify(parsed),
    parsed.id,
  );
  return parsed;
}

export function journalRun(sql: WriteSql, run: PersonalTaskRun, kind: string): PersonalTaskRun {
  appendTaskEvent(sql, {
    ownerId: run.ownerId,
    entityId: run.id,
    kind,
    revision: run.revision,
    at: run.updatedAt,
    detail: {
      todoId: run.todoId,
      agentId: run.agentId,
      status: run.status,
      error: run.error,
    },
  });
  return run;
}

export function assertRunBinding(run: PersonalTaskRun, input: ClaimRunInput): void {
  if (
    run.todoId !== input.todoId ||
    run.todoRevision !== input.expectedRevision ||
    run.planId !== input.planId ||
    run.planVersion !== input.planVersion
  ) {
    throw new PersonalTaskError(
      "IDEMPOTENCY_CONFLICT",
      run.id,
      "Launch key was used for different input",
    );
  }
}

export function claimRun(
  sql: WriteSql,
  input: ClaimRunInput,
  id: string,
  agentId: string,
  at: string,
): PersonalTaskRun {
  const parsed = LaunchPersonalTaskSchema.safeParse(input);
  if (!parsed.success)
    throw new PersonalTaskError("INVALID_INPUT", input.todoId, parsed.error.message);
  const existing = findRun(sql, input);
  if (existing) {
    assertRunBinding(existing, input);
    return existing;
  }
  const todo = readTodo(sql, input);
  assertRevision(todo, input.expectedRevision);
  if (todo.state !== "ready" || todo.activeRunId)
    throw new PersonalTaskError(
      "INVALID_STATE",
      todo.id,
      "Only ready todos without an active run can launch",
    );
  if (isDependencyBlocked(sql, todo))
    throw new PersonalTaskError("DEPENDENCY_BLOCKED", todo.id, "Predecessors are not complete");
  if ((input.planId === undefined) !== (input.planVersion === undefined))
    throw new PersonalTaskError(
      "INVALID_INPUT",
      todo.id,
      "Plan ID and version must be supplied together",
    );
  if (input.planId) {
    const plan = readPlan(sql, {
      ownerId: input.ownerId,
      planId: input.planId,
      version: input.planVersion,
    });
    const item = plan.items.find((planItem) => planItem.todoId === todo.id);
    if (plan.state !== "published" || item?.expectedRevision !== input.expectedRevision) {
      throw new PersonalTaskError(
        "INVALID_STATE",
        plan.id,
        "Launch must match a published plan item",
      );
    }
  }
  const run = PersonalTaskRunSchema.parse({
    id,
    agentId,
    ownerId: todo.ownerId,
    todoId: todo.id,
    idempotencyKey: input.idempotencyKey,
    todoRevision: todo.revision,
    revision: 1,
    status: "claimed",
    createdAt: at,
    updatedAt: at,
    planId: input.planId,
    planVersion: input.planVersion,
    evidence: [],
    todoSnapshot: todo,
  });
  sql.run(
    "INSERT INTO personal_tasks_runs(id, owner_id, todo_id, agent_id, idempotency_key, status, payload) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    run.ownerId,
    run.todoId,
    agentId,
    run.idempotencyKey,
    run.status,
    JSON.stringify(run),
  );
  const next = saveTodo(sql, {
    ...todo,
    state: "running",
    activeRunId: id,
    latestRunId: id,
    acceptedReviewId: undefined,
    completionKind: undefined,
    revision: todo.revision + 1,
    updatedAt: at,
  });
  appendTaskEvent(sql, {
    ownerId: next.ownerId,
    entityId: next.id,
    kind: "todo.started",
    revision: next.revision,
    at,
    detail: { runId: id, agentId },
  });
  return journalRun(sql, run, "run.claimed");
}

export function reserveDispatch(
  sql: WriteSql,
  input: RunIdentity,
  at: string,
): PersonalTaskRun | undefined {
  const run = readRun(sql, input);
  const todo = readTodo(sql, { ownerId: run.ownerId, todoId: run.todoId });
  // Recovery can fail before dispatch; only a reserved attempt forbids retrying an uncertain run.
  if (
    (run.status !== "claimed" && run.status !== "uncertain") ||
    run.dispatchedAt ||
    todo.activeRunId !== run.id
  )
    return undefined;
  if (isDependencyBlocked(sql, todo))
    throw new PersonalTaskError(
      "DEPENDENCY_BLOCKED",
      todo.id,
      "Predecessor reopened before dispatch",
    );
  // Commit the attempt before calling the adapter. A crash here is uncertain, never a fresh launch.
  return journalRun(
    sql,
    saveRun(sql, {
      ...run,
      dispatchedAt: at,
      updatedAt: at,
      revision: run.revision + 1,
    }),
    "run.dispatch_reserved",
  );
}

export function reconcileRun(
  sql: WriteSql,
  input: RunIdentity & {
    expectedRevision: number;
    status: "running" | "uncertain";
    error?: string;
    recovered?: boolean;
  },
  at: string,
): PersonalTaskRun {
  const run = readRun(sql, input);
  const todo = readTodo(sql, { ownerId: run.ownerId, todoId: run.todoId });
  // A user decision or another callback wins over a delayed adapter acknowledgement.
  if (
    run.revision !== input.expectedRevision ||
    !recoverableRunStatuses.includes(run.status) ||
    todo.activeRunId !== run.id
  )
    return run;
  const next = saveRun(sql, {
    ...run,
    status: input.status,
    error: input.error,
    revision: run.revision + 1,
    updatedAt: at,
  });
  const state = input.status === "running" ? "running" : "waiting_user";
  if (todo.state !== state) {
    const changed = saveTodo(sql, {
      ...todo,
      state,
      revision: todo.revision + 1,
      updatedAt: at,
    });
    appendTaskEvent(sql, {
      ownerId: todo.ownerId,
      entityId: todo.id,
      kind: "todo.execution_changed",
      revision: changed.revision,
      at,
      detail: { state, runId: run.id },
    });
  }
  return journalRun(sql, next, input.recovered ? "run.recovered" : `run.${input.status}`);
}

export function recordResult(
  sql: WriteSql,
  input: RecordPersonalTaskResult,
  at: string,
): PersonalTaskRun {
  const parsed = RecordPersonalTaskResultSchema.safeParse(input);
  if (!parsed.success)
    throw new PersonalTaskError("INVALID_INPUT", input.runId, parsed.error.message);
  const run = readRun(sql, parsed.data);
  const todo = readTodo(sql, { ownerId: run.ownerId, todoId: run.todoId });
  if (run.agentId !== input.agentId)
    throw new PersonalTaskError("FORBIDDEN", run.id, "Result came from another Agent");
  if (
    todo.activeRunId !== run.id ||
    !recoverableRunStatuses.includes(run.status) ||
    !run.dispatchedAt
  ) {
    throw new PersonalTaskError("STALE_RUN", run.id, "Run no longer owns this todo");
  }
  assertRevision(run, input.expectedRevision);
  const ids = parsed.data.evidence.map((evidence) => evidence.id);
  if (new Set(ids).size !== ids.length)
    throw new PersonalTaskError("INVALID_INPUT", run.id, "Duplicate evidence ID");
  const next = saveRun(sql, {
    ...run,
    status: input.outcome,
    summary: parsed.data.summary,
    evidence: parsed.data.evidence,
    error: undefined,
    finishedAt: at,
    updatedAt: at,
    revision: run.revision + 1,
  });
  const state = input.outcome === "succeeded" ? "review" : "waiting_user";
  const changed = saveTodo(sql, {
    ...todo,
    state,
    activeRunId: undefined,
    revision: todo.revision + 1,
    updatedAt: at,
  });
  appendTaskEvent(sql, {
    ownerId: todo.ownerId,
    entityId: todo.id,
    kind: "todo.execution_finished",
    revision: changed.revision,
    at,
    detail: { runId: run.id, state },
  });
  return journalRun(sql, next, "run.finished");
}

export function retireRun(
  sql: WriteSql,
  input: { ownerId: string; runId?: string; status: PersonalTaskRunStatus },
  at: string,
): void {
  if (!input.runId) return;
  const run = readRun(sql, { ownerId: input.ownerId, runId: input.runId });
  if (run.status === input.status) return;
  journalRun(
    sql,
    saveRun(sql, {
      ...run,
      status: input.status,
      revision: run.revision + 1,
      updatedAt: at,
      finishedAt: run.finishedAt ?? at,
    }),
    `run.${input.status}`,
  );
}
