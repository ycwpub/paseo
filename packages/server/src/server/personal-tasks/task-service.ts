import { createHash } from "node:crypto";
import {
  LaunchPersonalTaskSchema,
  LaunchPersonalTaskPlanSchema,
  type LaunchPersonalTask,
  type LaunchPersonalTaskPlan,
  type PersonalTaskRun,
  type PersonalTodo,
  type PersonalTaskEvidence,
  type RecordPersonalTaskResult,
  type ReviewPersonalTask,
  type PersonalTaskReview,
  type PersonalTaskControl,
  type CreatePersonalTodo,
  type CreatePersonalTaskPlan,
  type PersonalTaskPlan,
  type PersonalTaskEvent,
} from "@getpaseo/protocol/personal-tasks";
import {
  PersonalTaskStore,
  type TaskMutation,
  type UpdateTodoInput,
  type TaskIdentity,
  type TransitionTodoInput,
  type ClaimTaskTimesInput,
  type TaskDeadline,
  type TaskReminder,
} from "./task-store.js";
import { PersonalTaskError } from "./task-errors.js";
import {
  assertRunBinding,
  recoverableRunStatuses,
  type ClaimRunInput,
  type RunIdentity,
} from "./task-runs.js";
import type { SetDependenciesInput } from "./task-dependencies.js";
import type { PlanIdentity, EditPlanInput, PublishPlanInput } from "./task-plans.js";

export type PersonalTaskExecutionLookup =
  | { status: "unknown" | "running" }
  | {
      status: "succeeded" | "failed";
      summary: string;
      evidence: PersonalTaskEvidence[];
    };

/** Trusted server-side adapter. It must create/use run.agentId, never allocate its own Agent ID. */
export interface PersonalTaskExecutionAdapter {
  launch(input: { run: PersonalTaskRun; todo: PersonalTodo }): Promise<void>;
  lookup(input: { run: PersonalTaskRun }): Promise<PersonalTaskExecutionLookup>;
}

export interface PersonalTaskServiceOptions {
  store: PersonalTaskStore;
  execution?: PersonalTaskExecutionAdapter;
  /** RPC integrations supply session-derived authorization, not a client-provided boolean. */
  authorize?: (input: {
    ownerId: string;
    todo: PersonalTodo;
    operation: "launch" | "recover";
  }) => boolean | Promise<boolean>;
}

export interface PersonalTaskServiceFailure {
  code: string;
  entityId: string;
  message: string;
  expectedRevision?: number;
  actualRevision?: number;
}
export interface PersonalTaskPlanLaunchItem {
  todoId: string;
  run?: PersonalTaskRun;
  error?: PersonalTaskServiceFailure;
}

function failure(error: unknown, entityId: string): PersonalTaskServiceFailure {
  if (error instanceof PersonalTaskError)
    return {
      code: error.code,
      entityId: error.entityId,
      message: error.message,
      expectedRevision: error.expectedRevision,
      actualRevision: error.actualRevision,
    };
  return {
    code: "EXECUTION_ERROR",
    entityId,
    message: error instanceof Error ? error.message : String(error),
  };
}

export class PersonalTaskService {
  readonly store: PersonalTaskStore;
  private readonly execution?: PersonalTaskExecutionAdapter;
  private readonly authorize?: PersonalTaskServiceOptions["authorize"];

  constructor(options: PersonalTaskServiceOptions) {
    this.store = options.store;
    this.execution = options.execution;
    this.authorize = options.authorize;
  }

  createTodo(input: CreatePersonalTodo): PersonalTodo {
    return this.store.createTodo(input);
  }
  updateTodo(input: UpdateTodoInput): PersonalTodo {
    return this.store.updateTodo(input);
  }
  completeTodo(input: TaskMutation): PersonalTodo {
    return this.store.completeTodo(input);
  }
  reopenTodo(input: TaskMutation): PersonalTodo {
    return this.store.reopenTodo(input);
  }
  getTodo(input: TaskIdentity): PersonalTodo {
    return this.store.getTodo(input);
  }
  listTodos(input: { ownerId: string }): PersonalTodo[] {
    return this.store.listTodos(input);
  }
  transitionTodo(input: TransitionTodoInput): PersonalTodo {
    return this.store.transitionTodo(input);
  }
  setDependencies(input: SetDependenciesInput): PersonalTodo {
    return this.store.setDependencies(input);
  }
  claimDeadlines(input: ClaimTaskTimesInput): TaskDeadline[] {
    return this.store.claimDeadlines(input);
  }
  claimReminders(input: ClaimTaskTimesInput): TaskReminder[] {
    return this.store.claimReminders(input);
  }
  createPlan(input: CreatePersonalTaskPlan): PersonalTaskPlan {
    return this.store.createPlan(input);
  }
  editPlan(input: EditPlanInput): PersonalTaskPlan {
    return this.store.editPlan(input);
  }
  publishPlan(input: PublishPlanInput): PersonalTaskPlan {
    return this.store.publishPlan(input);
  }
  getPlan(input: PlanIdentity): PersonalTaskPlan {
    return this.store.getPlan(input);
  }
  listPlans(input: { ownerId: string }): PersonalTaskPlan[] {
    return this.store.listPlans(input);
  }
  getRun(input: RunIdentity): PersonalTaskRun {
    return this.store.getRun(input);
  }
  listRuns(input: Parameters<PersonalTaskStore["listRuns"]>[0]): PersonalTaskRun[] {
    return this.store.listRuns(input);
  }
  listReviews(input: TaskIdentity): PersonalTaskReview[] {
    return this.store.listReviews(input);
  }
  listEvents(input: {
    ownerId: string;
    afterSequence?: number;
    limit?: number;
  }): PersonalTaskEvent[] {
    return this.store.listEvents(input);
  }

  async launch(input: LaunchPersonalTask): Promise<PersonalTaskRun> {
    const parsed = LaunchPersonalTaskSchema.safeParse(input);
    if (!parsed.success)
      throw new PersonalTaskError("INVALID_INPUT", input.todoId, parsed.error.message);
    return this.launchBound(parsed.data);
  }

  private async requireAuthorization(
    todo: PersonalTodo,
    operation: "launch" | "recover",
  ): Promise<PersonalTaskExecutionAdapter> {
    if (!this.execution)
      throw new PersonalTaskError(
        "FORBIDDEN",
        todo.id,
        "No authorized execution adapter is installed",
      );
    if (this.authorize && !(await this.authorize({ ownerId: todo.ownerId, todo, operation }))) {
      throw new PersonalTaskError("FORBIDDEN", todo.id, "Execution is not authorized");
    }
    return this.execution;
  }

  private async launchBound(input: ClaimRunInput): Promise<PersonalTaskRun> {
    const existing = this.store.findRun(input);
    if (existing) {
      assertRunBinding(existing, input);
      // Replay is a read. A reserved attempt is never sent again, even after process restart.
      if (existing.dispatchedAt || existing.status !== "claimed") return existing;
      await this.requireAuthorization(existing.todoSnapshot, "launch");
      return this.dispatch(existing);
    }
    const todo = this.store.getTodo(input);
    await this.requireAuthorization(todo, "launch");
    const run = this.store.claimRun(input);
    return this.dispatch(run);
  }

  private async dispatch(run: PersonalTaskRun): Promise<PersonalTaskRun> {
    const reserved = this.store.reserveDispatch({
      ownerId: run.ownerId,
      runId: run.id,
    });
    if (!reserved) return this.store.getRun({ ownerId: run.ownerId, runId: run.id });
    const identity = {
      ownerId: run.ownerId,
      runId: run.id,
      expectedRevision: reserved.revision,
    };
    try {
      await this.execution!.launch({
        run: reserved,
        todo: reserved.todoSnapshot,
      });
      return this.store.reconcileRun({ ...identity, status: "running" });
    } catch (error) {
      return this.store.reconcileRun({
        ...identity,
        status: "uncertain",
        error: failure(error, run.id).message.slice(0, 20000),
      });
    }
  }

  async launchPlan(input: LaunchPersonalTaskPlan): Promise<PersonalTaskPlanLaunchItem[]> {
    const parsed = LaunchPersonalTaskPlanSchema.safeParse(input);
    if (!parsed.success)
      throw new PersonalTaskError("INVALID_INPUT", input.planId, parsed.error.message);
    const plan = this.store.getPlan(parsed.data);
    if (plan.state !== "published")
      throw new PersonalTaskError(
        "INVALID_STATE",
        plan.id,
        "Only published plan versions can launch",
      );
    const results = await Promise.allSettled(
      plan.items.map((item) =>
        this.launchBound({
          ownerId: plan.ownerId,
          todoId: item.todoId,
          expectedRevision: item.expectedRevision,
          idempotencyKey: `plan:${createHash("sha256")
            .update(
              JSON.stringify([plan.id, plan.version, parsed.data.idempotencyKey, item.todoId]),
            )
            .digest("hex")}`,
          planId: plan.id,
          planVersion: plan.version,
        }),
      ),
    );
    return results.map((result, index) =>
      result.status === "fulfilled"
        ? { todoId: plan.items[index].todoId, run: result.value }
        : {
            todoId: plan.items[index].todoId,
            error: failure(result.reason, plan.items[index].todoId),
          },
    );
  }

  async recover(input: { ownerId: string; runId?: string }): Promise<PersonalTaskRun[]> {
    if (input.runId) {
      const run = this.store.getRun({ ownerId: input.ownerId, runId: input.runId });
      const active =
        recoverableRunStatuses.includes(run.status) &&
        this.store.getTodo({ ownerId: run.ownerId, todoId: run.todoId }).activeRunId === run.id;
      return this.recoverRuns(active ? [run] : []);
    }
    const recovered: PersonalTaskRun[] = [];
    let afterRunId: string | undefined;
    while (true) {
      const active = this.store.listRecoverableRuns({
        ownerId: input.ownerId,
        afterRunId,
        limit: 100,
      });
      if (!active.length) return recovered;
      recovered.push(...(await this.recoverRuns(active)));
      // Advance by immutable insertion order even when reconciliation changes status.
      afterRunId = active[active.length - 1].id;
    }
  }

  private async recoverRuns(active: PersonalTaskRun[]): Promise<PersonalTaskRun[]> {
    const results = await Promise.allSettled(
      active.map(async (run) => {
        const execution = await this.requireAuthorization(run.todoSnapshot, "recover");
        if (!run.dispatchedAt) return this.dispatch(run);
        const status = await execution.lookup({ run });
        if (status.status === "succeeded" || status.status === "failed") {
          return this.store.recordResult(
            {
              ownerId: run.ownerId,
              runId: run.id,
              agentId: run.agentId,
              expectedRevision: run.revision,
              outcome: status.status,
              summary: status.summary,
              evidence: status.evidence,
            },
            true,
          );
        }
        return this.store.reconcileRun({
          ownerId: run.ownerId,
          runId: run.id,
          expectedRevision: run.revision,
          status: status.status === "running" ? "running" : "uncertain",
          recovered: true,
          error:
            status.status === "unknown"
              ? "Agent state is unknown; inspect or take over this run without relaunching"
              : undefined,
        });
      }),
    );
    return results.map((result, index) => {
      if (result.status === "fulfilled") return result.value;
      const run = active[index];
      return this.store.reconcileRun({
        ownerId: run.ownerId,
        runId: run.id,
        expectedRevision: run.revision,
        status: "uncertain",
        recovered: true,
        error: failure(result.reason, run.id).message.slice(0, 20000),
      });
    });
  }

  recordResult(input: RecordPersonalTaskResult): PersonalTaskRun {
    return this.store.recordResult(input);
  }
  review(input: ReviewPersonalTask): PersonalTaskReview {
    return this.store.review(input);
  }
  rework(input: PersonalTaskControl): PersonalTodo {
    return this.store.control(input, "rework");
  }
  park(input: PersonalTaskControl): PersonalTodo {
    return this.store.control(input, "park");
  }
  takeover(input: PersonalTaskControl): PersonalTodo {
    return this.store.control(input, "takeover");
  }
  cancel(input: PersonalTaskControl): PersonalTodo {
    return this.store.control(input, "cancel");
  }
}
