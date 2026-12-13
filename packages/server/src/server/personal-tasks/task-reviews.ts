import {
  ReviewPersonalTaskSchema,
  PersonalTaskReviewSchema,
  PersonalTaskControlSchema,
  type ReviewPersonalTask,
  type PersonalTaskReview,
  type PersonalTaskControl,
  type PersonalTodo,
} from "@getpaseo/protocol/personal-tasks";
import type { ReadSql, WriteSql } from "../database/index.js";
import { readTodo, assertRevision, saveTodo, appendTaskEvent } from "./task-store.js";
import { readRun, retireRun } from "./task-runs.js";
import { isDependencyBlocked, refreshDependents } from "./task-dependencies.js";
import { PersonalTaskError } from "./task-errors.js";

function taskDecisionState(
  decision: ReviewPersonalTask["decision"],
  blocked: boolean,
): PersonalTodo["state"] {
  if (decision === "accept") return "completed";
  if (decision === "cancel") return "canceled";
  if (decision === "rework") return blocked ? "waiting_external" : "ready";
  return "waiting_user";
}

export function reviewTask(
  sql: WriteSql,
  input: ReviewPersonalTask,
  id: string,
  at: string,
): PersonalTaskReview {
  const parsed = ReviewPersonalTaskSchema.safeParse(input);
  if (!parsed.success)
    throw new PersonalTaskError("INVALID_INPUT", input.todoId, parsed.error.message);
  const todo = readTodo(sql, input);
  assertRevision(todo, input.expectedRevision);
  const run = readRun(sql, { ownerId: input.ownerId, runId: input.runId });
  if (run.todoId !== todo.id || todo.latestRunId !== run.id || run.status !== "succeeded") {
    throw new PersonalTaskError(
      "STALE_RUN",
      run.id,
      "Review must refer to the latest successful run",
    );
  }
  if (todo.state !== "review")
    throw new PersonalTaskError("INVALID_STATE", todo.id, "Todo is not awaiting review");
  const acceptance = parsed.data.acceptance ?? [];
  if (input.decision === "accept") {
    const evidenceIds = new Set(run.evidence.map((evidence) => evidence.id));
    const criteria = acceptance.map((item) => item.criterion);
    if (
      !run.evidence.length ||
      !acceptance.length ||
      new Set(criteria).size !== criteria.length ||
      acceptance.some(
        (item) =>
          !item.passed ||
          !item.evidenceIds.length ||
          new Set(item.evidenceIds).size !== item.evidenceIds.length ||
          item.evidenceIds.some((evidenceId) => !evidenceIds.has(evidenceId)),
      )
    ) {
      throw new PersonalTaskError(
        "EVIDENCE_REQUIRED",
        todo.id,
        "Acceptance requires distinct passing criteria backed by this run's evidence",
      );
    }
    if (isDependencyBlocked(sql, todo))
      throw new PersonalTaskError(
        "DEPENDENCY_BLOCKED",
        todo.id,
        "A predecessor is no longer complete",
      );
  } else if (!parsed.data.reason) {
    throw new PersonalTaskError(
      "INVALID_INPUT",
      todo.id,
      "Non-acceptance decisions require a reason",
    );
  }
  const review = PersonalTaskReviewSchema.parse({
    ...parsed.data,
    id,
    acceptance,
    runRevision: run.revision,
    todoRevision: todo.revision + 1,
    at,
  });
  sql.run(
    "INSERT INTO personal_tasks_reviews(id, owner_id, todo_id, run_id, payload) VALUES (?, ?, ?, ?, ?)",
    id,
    todo.ownerId,
    todo.id,
    run.id,
    JSON.stringify(review),
  );
  const state = taskDecisionState(
    input.decision,
    input.decision === "rework" && isDependencyBlocked(sql, todo),
  );
  const next = saveTodo(sql, {
    ...todo,
    state,
    activeRunId: undefined,
    acceptedReviewId: input.decision === "accept" ? id : undefined,
    completionKind: input.decision === "accept" ? "review" : undefined,
    blockedByDependencies: state === "waiting_external",
    revision: todo.revision + 1,
    updatedAt: at,
  });
  if (input.decision !== "accept") {
    const status = {
      rework: "superseded",
      park: "parked",
      takeover: "taken_over",
      cancel: "canceled",
    } as const;
    retireRun(sql, { ownerId: todo.ownerId, runId: run.id, status: status[input.decision] }, at);
  }
  appendTaskEvent(sql, {
    ownerId: todo.ownerId,
    entityId: todo.id,
    kind: `review.${input.decision}`,
    revision: next.revision,
    at,
    detail: {
      reviewId: id,
      runId: run.id,
      reason: parsed.data.reason,
      acceptance,
    },
  });
  refreshDependents(sql, next, at);
  return review;
}

export function controlTask(
  sql: WriteSql,
  input: PersonalTaskControl,
  action: "park" | "takeover" | "cancel" | "rework",
  at: string,
): PersonalTodo {
  const parsed = PersonalTaskControlSchema.safeParse(input);
  if (!parsed.success)
    throw new PersonalTaskError("INVALID_INPUT", input.todoId, parsed.error.message);
  const todo = readTodo(sql, input);
  assertRevision(todo, input.expectedRevision);
  if (
    ["completed", "canceled"].includes(todo.state) ||
    (action === "rework" && todo.state !== "waiting_user")
  ) {
    throw new PersonalTaskError("INVALID_STATE", todo.id, "Decision is invalid in this state");
  }
  const status = {
    park: "parked",
    takeover: "taken_over",
    cancel: "canceled",
    rework: "superseded",
  } as const;
  retireRun(sql, { ownerId: todo.ownerId, runId: todo.latestRunId, status: status[action] }, at);
  const blocked = action === "rework" && isDependencyBlocked(sql, todo);
  const state = taskDecisionState(action, blocked);
  const next = saveTodo(sql, {
    ...todo,
    state,
    activeRunId: undefined,
    blockedByDependencies: blocked,
    acceptedReviewId: undefined,
    completionKind: undefined,
    revision: todo.revision + 1,
    updatedAt: at,
  });
  const kind = {
    park: "todo.parked",
    takeover: "todo.taken_over",
    cancel: "todo.canceled",
    rework: "todo.reworked",
  } as const;
  appendTaskEvent(sql, {
    ownerId: todo.ownerId,
    entityId: todo.id,
    kind: kind[action],
    revision: next.revision,
    at,
    detail: { reason: parsed.data.reason, runId: todo.latestRunId },
  });
  refreshDependents(sql, next, at);
  return next;
}

export function listReviews(
  sql: ReadSql,
  input: { ownerId: string; todoId: string },
): PersonalTaskReview[] {
  readTodo(sql, input);
  return sql
    .all<{ payload: string }>(
      "SELECT payload FROM personal_tasks_reviews WHERE owner_id = ? AND todo_id = ? ORDER BY rowid",
      input.ownerId,
      input.todoId,
    )
    .map((row) => PersonalTaskReviewSchema.parse(JSON.parse(row.payload)));
}
