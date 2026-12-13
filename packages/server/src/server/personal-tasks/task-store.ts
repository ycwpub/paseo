import { randomUUID } from "node:crypto";
import {
  CreatePersonalTodoSchema,
  PersonalTodoSchema,
  PersonalTaskEventSchema,
  UpdatePersonalTodoSchema,
  PersonalTaskMutationSchema,
  PersonalTaskTimeSchema,
  type UpdatePersonalTodo,
  type CreatePersonalTodo,
  type PersonalTodo,
  type PersonalTaskEvent,
  type PersonalTaskState,
  type CreatePersonalTaskPlan,
  type PersonalTaskPlan,
  type PersonalTaskRun,
  type PersonalTaskReview,
  type RecordPersonalTaskResult,
  type ReviewPersonalTask,
  type PersonalTaskControl,
} from "@getpaseo/protocol/personal-tasks";
import type { DaemonDatabase, ReadSql, WriteSql } from "../database/index.js";
import { PersonalTaskError } from "./task-errors.js";
import {
  isDependencyBlocked,
  replaceDependencies,
  refreshDependents,
  type SetDependenciesInput,
} from "./task-dependencies.js";
import {
  createPlan,
  editPlan,
  publishPlan,
  readPlan,
  listPlans,
  type PlanIdentity,
  type EditPlanInput,
  type PublishPlanInput,
} from "./task-plans.js";
import * as runs from "./task-runs.js";
import { reviewTask, controlTask, listReviews } from "./task-reviews.js";

export interface TaskIdentity {
  ownerId: string;
  todoId: string;
}
export interface TaskMutation extends TaskIdentity {
  expectedRevision: number;
}
export interface UpdateTodoInput extends TaskMutation {
  patch: UpdatePersonalTodo;
}
export interface TransitionTodoInput extends TaskMutation {
  state: PersonalTaskState;
}
export interface TaskStoreOptions {
  now?: () => string;
  id?: () => string;
}
interface PayloadRow {
  payload: string;
}
interface ReminderRow {
  todo_id: string;
  reminder_at: string;
}
export interface TaskReminder {
  todoId: string;
  reminderAt: string;
  revision: number;
}
export interface TaskDeadline {
  todoId: string;
  dueAt: string;
  revision: number;
}
export interface ClaimTaskTimesInput {
  ownerId: string;
  now: string;
  limit?: number;
}
interface EventRow {
  sequence: number;
  owner_id: string;
  entity_id: string;
  kind: string;
  revision: number;
  at: string;
  detail: string;
}

export function readTodo(sql: ReadSql, input: TaskIdentity): PersonalTodo {
  const row = sql.get<PayloadRow>(
    "SELECT payload FROM personal_tasks_todos WHERE id = ?",
    input.todoId,
  );
  if (!row) throw new PersonalTaskError("NOT_FOUND", input.todoId, "Todo not found");
  const todo = PersonalTodoSchema.parse(JSON.parse(row.payload));
  if (todo.ownerId !== input.ownerId)
    throw new PersonalTaskError("FORBIDDEN", input.todoId, "Todo belongs to another owner");
  return todo;
}

export function appendTaskEvent(sql: WriteSql, event: Omit<PersonalTaskEvent, "sequence">): void {
  sql.run(
    "INSERT INTO personal_tasks_events(owner_id, entity_id, kind, revision, at, detail) VALUES (?, ?, ?, ?, ?, ?)",
    event.ownerId,
    event.entityId,
    event.kind,
    event.revision,
    event.at,
    JSON.stringify(event.detail),
  );
}

export function assertRevision(entity: { id: string; revision: number }, expected: number): void {
  if (!Number.isInteger(expected) || expected < 1)
    throw new PersonalTaskError(
      "INVALID_INPUT",
      entity.id,
      "Expected revision must be a positive integer",
    );
  if (entity.revision !== expected)
    throw new PersonalTaskError(
      "REVISION_CONFLICT",
      entity.id,
      "Revision changed",
      expected,
      entity.revision,
    );
}

export function saveTodo(sql: WriteSql, todo: PersonalTodo): PersonalTodo {
  const parsed = PersonalTodoSchema.parse(todo);
  sql.run(
    "UPDATE personal_tasks_todos SET state = ?, revision = ?, payload = ? WHERE id = ?",
    parsed.state,
    parsed.revision,
    JSON.stringify(parsed),
    parsed.id,
  );
  return parsed;
}

function saveReminder(sql: WriteSql, todo: PersonalTodo): void {
  if (!todo.reminderAt) {
    sql.run("DELETE FROM personal_tasks_reminders WHERE todo_id = ?", todo.id);
    return;
  }
  sql.run(
    `INSERT INTO personal_tasks_reminders(todo_id, owner_id, reminder_at, due_ms) VALUES (?, ?, ?, ?)
    ON CONFLICT(todo_id) DO UPDATE SET reminder_at = excluded.reminder_at, due_ms = excluded.due_ms, claimed = 0
    WHERE personal_tasks_reminders.due_ms != excluded.due_ms`,
    todo.id,
    todo.ownerId,
    todo.reminderAt,
    Date.parse(todo.reminderAt),
  );
}

function saveDeadline(sql: WriteSql, todo: PersonalTodo): void {
  if (!todo.dueAt) {
    sql.run("DELETE FROM personal_tasks_deadlines WHERE todo_id = ?", todo.id);
    return;
  }
  sql.run(
    `INSERT INTO personal_tasks_deadlines(todo_id, owner_id, due_at, due_ms) VALUES (?, ?, ?, ?)
    ON CONFLICT(todo_id) DO UPDATE SET due_at = excluded.due_at, due_ms = excluded.due_ms, claimed = 0
    WHERE personal_tasks_deadlines.due_ms != excluded.due_ms`,
    todo.id,
    todo.ownerId,
    todo.dueAt,
    Date.parse(todo.dueAt),
  );
}

export function taskListLimit(limit?: number): number {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new PersonalTaskError("INVALID_INPUT", "limit", "Limit must be a positive integer");
  }
  return Math.min(limit ?? 100, 500);
}

function validateMutation(input: TaskMutation): void {
  const parsed = PersonalTaskMutationSchema.safeParse(input);
  if (!parsed.success)
    throw new PersonalTaskError("INVALID_INPUT", input.todoId, parsed.error.message);
}

export class PersonalTaskStore {
  readonly now: () => string;
  readonly id: () => string;
  constructor(
    readonly database: DaemonDatabase,
    options: TaskStoreOptions = {},
  ) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.id = options.id ?? randomUUID;
  }

  createTodo(input: CreatePersonalTodo): PersonalTodo {
    const parsed = CreatePersonalTodoSchema.safeParse(input);
    if (!parsed.success) throw new PersonalTaskError("INVALID_INPUT", "todo", parsed.error.message);
    const at = this.now();
    const todo = PersonalTodoSchema.parse({
      ...parsed.data,
      id: this.id(),
      state: "draft",
      revision: 1,
      priority: parsed.data.priority ?? "normal",
      someday: parsed.data.someday ?? false,
      createdAt: at,
      updatedAt: at,
      dependencies: [],
      blockedByDependencies: false,
    });
    return this.database.write((sql) => {
      sql.run(
        "INSERT INTO personal_tasks_todos(id, owner_id, state, revision, payload) VALUES (?, ?, ?, ?, ?)",
        todo.id,
        todo.ownerId,
        todo.state,
        todo.revision,
        JSON.stringify(todo),
      );
      saveReminder(sql, todo);
      saveDeadline(sql, todo);
      appendTaskEvent(sql, {
        ownerId: todo.ownerId,
        entityId: todo.id,
        kind: "todo.created",
        revision: 1,
        at,
        detail: {},
      });
      return todo;
    });
  }

  getTodo(input: TaskIdentity): PersonalTodo {
    return this.database.read((sql) => readTodo(sql, input));
  }

  setDependencies(input: SetDependenciesInput): PersonalTodo {
    return this.database.write((sql) => replaceDependencies(sql, input, this.now()));
  }

  transitionTodo(input: TransitionTodoInput): PersonalTodo {
    validateMutation(input);
    return this.database.write((sql) => {
      const todo = readTodo(sql, input);
      assertRevision(todo, input.expectedRevision);
      const allowed: Record<PersonalTaskState, readonly PersonalTaskState[]> = {
        draft: ["ready", "waiting_user", "waiting_external", "canceled"],
        ready: ["draft", "waiting_user", "waiting_external", "canceled"],
        running: ["waiting_user", "waiting_external", "canceled"],
        waiting_user: ["ready", "waiting_external", "canceled"],
        waiting_external: ["ready", "waiting_user", "canceled"],
        review: ["canceled"],
        completed: [],
        canceled: [],
      };
      if (!allowed[todo.state].includes(input.state))
        throw new PersonalTaskError(
          "INVALID_STATE",
          todo.id,
          "Transition requires execution or review",
        );
      const blocked = input.state === "ready" && isDependencyBlocked(sql, todo);
      const state = blocked ? "waiting_external" : input.state;
      const at = this.now();
      if (todo.activeRunId)
        runs.retireRun(
          sql,
          {
            ownerId: todo.ownerId,
            runId: todo.activeRunId,
            status: state === "canceled" ? "canceled" : "parked",
          },
          at,
        );
      const next = saveTodo(sql, {
        ...todo,
        state,
        activeRunId: undefined,
        blockedByDependencies: blocked,
        revision: todo.revision + 1,
        updatedAt: at,
      });
      appendTaskEvent(sql, {
        ownerId: todo.ownerId,
        entityId: todo.id,
        kind: "todo.transitioned",
        revision: next.revision,
        at: next.updatedAt,
        detail: { from: todo.state, state },
      });
      refreshDependents(sql, next, at);
      return next;
    });
  }

  updateTodo(input: UpdateTodoInput): PersonalTodo {
    validateMutation(input);
    const patch = UpdatePersonalTodoSchema.safeParse(input.patch);
    if (!patch.success)
      throw new PersonalTaskError("INVALID_INPUT", input.todoId, patch.error.message);
    return this.database.write((sql) => {
      const todo = readTodo(sql, input);
      assertRevision(todo, input.expectedRevision);
      if (
        ["running", "review"].includes(todo.state) ||
        todo.activeRunId ||
        todo.completionKind === "review"
      ) {
        throw new PersonalTaskError(
          "INVALID_STATE",
          todo.id,
          "Rework or reopen execution before changing its specification",
        );
      }
      const merged = { ...todo, ...patch.data };
      const next = PersonalTodoSchema.parse({
        ...merged,
        description: merged.description ?? undefined,
        dueAt: merged.dueAt ?? undefined,
        reminderAt: merged.reminderAt ?? undefined,
        projectId: merged.projectId ?? undefined,
        assistantId: merged.assistantId ?? undefined,
        inboxItemId: merged.inboxItemId ?? undefined,
        revision: todo.revision + 1,
        updatedAt: this.now(),
      });
      saveTodo(sql, next);
      saveReminder(sql, next);
      saveDeadline(sql, next);
      appendTaskEvent(sql, {
        ownerId: todo.ownerId,
        entityId: todo.id,
        kind: "todo.updated",
        revision: next.revision,
        at: next.updatedAt,
        detail: { patch: patch.data },
      });
      return next;
    });
  }

  completeTodo(input: TaskMutation): PersonalTodo {
    validateMutation(input);
    return this.database.write((sql) => {
      const todo = readTodo(sql, input);
      assertRevision(todo, input.expectedRevision);
      if (todo.latestRunId || ["running", "review", "completed", "canceled"].includes(todo.state)) {
        throw new PersonalTaskError(
          "INVALID_STATE",
          todo.id,
          "Only unexecuted standalone todos can complete manually",
        );
      }
      if (isDependencyBlocked(sql, todo))
        throw new PersonalTaskError("DEPENDENCY_BLOCKED", todo.id, "Predecessors are not complete");
      const at = this.now();
      const next = saveTodo(sql, {
        ...todo,
        state: "completed",
        completionKind: "manual",
        blockedByDependencies: false,
        revision: todo.revision + 1,
        updatedAt: at,
      });
      appendTaskEvent(sql, {
        ownerId: todo.ownerId,
        entityId: todo.id,
        kind: "todo.completed",
        revision: next.revision,
        at,
        detail: { completionKind: "manual" },
      });
      refreshDependents(sql, next, at);
      return next;
    });
  }

  reopenTodo(input: TaskMutation): PersonalTodo {
    validateMutation(input);
    return this.database.write((sql) => {
      const todo = readTodo(sql, input);
      assertRevision(todo, input.expectedRevision);
      if (todo.state !== "completed")
        throw new PersonalTaskError("INVALID_STATE", todo.id, "Only completed todos can reopen");
      const at = this.now();
      const next = saveTodo(sql, {
        ...todo,
        state: "draft",
        completionKind: undefined,
        acceptedReviewId: undefined,
        activeRunId: undefined,
        blockedByDependencies: false,
        revision: todo.revision + 1,
        updatedAt: at,
      });
      appendTaskEvent(sql, {
        ownerId: todo.ownerId,
        entityId: todo.id,
        kind: "todo.reopened",
        revision: next.revision,
        at,
        detail: {},
      });
      refreshDependents(sql, next, at);
      return next;
    });
  }

  claimDeadlines(input: ClaimTaskTimesInput): TaskDeadline[] {
    const nowMs = Date.parse(input.now);
    if (!Number.isFinite(nowMs) || !PersonalTaskTimeSchema.safeParse(input.now).success)
      throw new PersonalTaskError("INVALID_INPUT", "deadline", "Invalid deadline clock");
    const limit = taskListLimit(input.limit);
    return this.database.write((sql) => {
      const rows = sql.all<{ todo_id: string; due_at: string }>(
        `SELECT d.todo_id, d.due_at FROM personal_tasks_deadlines d
        JOIN personal_tasks_todos t ON t.id = d.todo_id
        WHERE d.owner_id = ? AND d.claimed = 0 AND d.due_ms <= ? AND t.state NOT IN ('completed', 'canceled')
        AND NOT EXISTS (SELECT 1 FROM personal_tasks_time_claims c WHERE c.todo_id = d.todo_id AND c.kind = 'deadline' AND c.due_ms = d.due_ms)
        ORDER BY d.due_ms, d.todo_id LIMIT ?`,
        input.ownerId,
        nowMs,
        limit,
      );
      return rows.map((row) => {
        const todo = readTodo(sql, {
          ownerId: input.ownerId,
          todoId: row.todo_id,
        });
        sql.run("UPDATE personal_tasks_deadlines SET claimed = 1 WHERE todo_id = ?", todo.id);
        sql.run(
          "INSERT INTO personal_tasks_time_claims(todo_id, kind, due_ms, at) VALUES (?, 'deadline', ?, ?)",
          todo.id,
          Date.parse(row.due_at),
          input.now,
        );
        appendTaskEvent(sql, {
          ownerId: todo.ownerId,
          entityId: todo.id,
          kind: "deadline.claimed",
          revision: todo.revision,
          at: input.now,
          detail: { dueAt: row.due_at },
        });
        return { todoId: todo.id, dueAt: row.due_at, revision: todo.revision };
      });
    });
  }

  claimReminders(input: ClaimTaskTimesInput): TaskReminder[] {
    const nowMs = Date.parse(input.now);
    if (!Number.isFinite(nowMs) || !PersonalTaskTimeSchema.safeParse(input.now).success)
      throw new PersonalTaskError("INVALID_INPUT", "reminder", "Invalid reminder clock");
    const limit = taskListLimit(input.limit);
    return this.database.write((sql) => {
      const rows = sql.all<ReminderRow>(
        `SELECT r.todo_id, r.reminder_at FROM personal_tasks_reminders r
        JOIN personal_tasks_todos t ON t.id = r.todo_id
        WHERE r.owner_id = ? AND r.claimed = 0 AND r.due_ms <= ? AND t.state NOT IN ('completed', 'canceled')
        AND NOT EXISTS (SELECT 1 FROM personal_tasks_time_claims c WHERE c.todo_id = r.todo_id AND c.kind = 'reminder' AND c.due_ms = r.due_ms)
        ORDER BY r.due_ms, r.todo_id LIMIT ?`,
        input.ownerId,
        nowMs,
        limit,
      );
      return rows.map((row) => {
        const todo = readTodo(sql, {
          ownerId: input.ownerId,
          todoId: row.todo_id,
        });
        sql.run("UPDATE personal_tasks_reminders SET claimed = 1 WHERE todo_id = ?", todo.id);
        sql.run(
          "INSERT INTO personal_tasks_time_claims(todo_id, kind, due_ms, at) VALUES (?, 'reminder', ?, ?)",
          todo.id,
          Date.parse(row.reminder_at),
          input.now,
        );
        appendTaskEvent(sql, {
          ownerId: todo.ownerId,
          entityId: todo.id,
          kind: "reminder.claimed",
          revision: todo.revision,
          at: input.now,
          detail: { reminderAt: row.reminder_at },
        });
        return {
          todoId: todo.id,
          reminderAt: row.reminder_at,
          revision: todo.revision,
        };
      });
    });
  }

  listTodos(input: { ownerId: string }): PersonalTodo[] {
    return this.database.read((sql) =>
      sql
        .all<PayloadRow>(
          "SELECT payload FROM personal_tasks_todos WHERE owner_id = ? ORDER BY id",
          input.ownerId,
        )
        .map((row) => PersonalTodoSchema.parse(JSON.parse(row.payload))),
    );
  }

  createPlan(input: CreatePersonalTaskPlan): PersonalTaskPlan {
    return this.database.write((sql) => createPlan(sql, input, this.id(), this.now()));
  }
  editPlan(input: EditPlanInput): PersonalTaskPlan {
    return this.database.write((sql) => editPlan(sql, input, this.now()));
  }
  publishPlan(input: PublishPlanInput): PersonalTaskPlan {
    return this.database.write((sql) => publishPlan(sql, input, this.now()));
  }
  getPlan(input: PlanIdentity): PersonalTaskPlan {
    return this.database.read((sql) => readPlan(sql, input));
  }
  listPlans(input: { ownerId: string }): PersonalTaskPlan[] {
    return this.database.read((sql) => listPlans(sql, input.ownerId));
  }

  getRun(input: runs.RunIdentity): PersonalTaskRun {
    return this.database.read((sql) => runs.readRun(sql, input));
  }
  findRun(input: { ownerId: string; idempotencyKey: string }): PersonalTaskRun | undefined {
    return this.database.read((sql) => runs.findRun(sql, input));
  }
  listRuns(input: Parameters<typeof runs.listRuns>[1]): PersonalTaskRun[] {
    return this.database.read((sql) => runs.listRuns(sql, input));
  }
  listRecoverableRuns(input: Parameters<typeof runs.listRecoverableRuns>[1]): PersonalTaskRun[] {
    return this.database.read((sql) => runs.listRecoverableRuns(sql, input));
  }
  claimRun(input: runs.ClaimRunInput): PersonalTaskRun {
    return this.database.write((sql) =>
      runs.claimRun(sql, input, this.id(), this.id(), this.now()),
    );
  }
  reserveDispatch(input: runs.RunIdentity): PersonalTaskRun | undefined {
    return this.database.write((sql) => runs.reserveDispatch(sql, input, this.now()));
  }
  reconcileRun(input: Parameters<typeof runs.reconcileRun>[1]): PersonalTaskRun {
    return this.database.write((sql) => runs.reconcileRun(sql, input, this.now()));
  }
  recordResult(input: RecordPersonalTaskResult, recovered = false): PersonalTaskRun {
    return this.database.write((sql) => {
      const run = runs.recordResult(sql, input, this.now());
      return recovered ? runs.journalRun(sql, run, "run.recovered") : run;
    });
  }
  review(input: ReviewPersonalTask): PersonalTaskReview {
    return this.database.write((sql) => reviewTask(sql, input, this.id(), this.now()));
  }
  control(
    input: PersonalTaskControl,
    action: "park" | "takeover" | "cancel" | "rework",
  ): PersonalTodo {
    return this.database.write((sql) => controlTask(sql, input, action, this.now()));
  }
  listReviews(input: TaskIdentity): PersonalTaskReview[] {
    return this.database.read((sql) => listReviews(sql, input));
  }

  listEvents(input: {
    ownerId: string;
    afterSequence?: number;
    limit?: number;
  }): PersonalTaskEvent[] {
    if (
      input.afterSequence !== undefined &&
      (!Number.isInteger(input.afterSequence) || input.afterSequence < 0)
    ) {
      throw new PersonalTaskError(
        "INVALID_INPUT",
        "sequence",
        "Sequence must be a nonnegative integer",
      );
    }
    return this.database.read((sql) =>
      sql
        .all<EventRow>(
          "SELECT * FROM personal_tasks_events WHERE owner_id = ? AND sequence > ? ORDER BY sequence LIMIT ?",
          input.ownerId,
          input.afterSequence ?? 0,
          taskListLimit(input.limit),
        )
        .map((row) =>
          PersonalTaskEventSchema.parse({
            sequence: row.sequence,
            ownerId: row.owner_id,
            entityId: row.entity_id,
            kind: row.kind,
            revision: row.revision,
            at: row.at,
            detail: JSON.parse(row.detail),
          }),
        ),
    );
  }
}
