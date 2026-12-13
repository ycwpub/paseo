import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { PersonalTodo, PersonalTaskRun } from "@getpaseo/protocol/personal-tasks";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { PersonalTaskStore } from "./task-store.js";
import { personalTaskSchema } from "./task-schema.js";

let directory: string;
let database: DaemonDatabase;
let store: PersonalTaskStore;
let adapter: FileExecution;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "paseo-task-runs-"));
  database = openDaemonDatabase({
    path: join(directory, "tasks.sqlite"),
    modules: [personalTaskSchema],
    logger: pino({ level: "silent" }),
  });
  store = new PersonalTaskStore(database, {
    now: () => "2026-12-12T12:00:00Z",
  });
  adapter = new FileExecution(join(directory, "agents"));
});
afterEach(() => {
  database.close();
  rmSync(directory, { recursive: true, force: true });
});

class FileExecution {
  calls: string[] = [];
  failTodos = new Set<string>();
  constructor(readonly executionDirectory: string) {
    mkdirSync(executionDirectory);
  }
  async launch(input: { run: PersonalTaskRun; todo: PersonalTodo }): Promise<void> {
    expect(store.getRun({ ownerId: input.run.ownerId, runId: input.run.id })).toEqual(input.run);
    expect(input.run.agentId).toBeTypeOf("string");
    this.calls.push(input.run.agentId);
    writeFileSync(join(this.executionDirectory, input.run.agentId), JSON.stringify(input.run), {
      flag: "wx",
    });
    if (this.failTodos.has(input.todo.id)) throw new Error("Lost launch acknowledgement");
  }
  async lookup(input: {
    run: PersonalTaskRun;
  }): Promise<{ status: "running" } | { status: "unknown" }> {
    return existsSync(join(this.executionDirectory, input.run.agentId))
      ? { status: "running" }
      : { status: "unknown" };
  }
}

test("durable launch IDs precede adapter calls and retries/reconstruction never launch twice", async () => {
  const core = await import("./task-service.js").catch(() => null);
  expect(core, "personal task service is not implemented").not.toBeNull();
  if (!core) throw new Error("Missing personal task service");
  const todo = store.createTodo({ ownerId: "owner", title: "Launch" });
  const ready = store.transitionTodo({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: 1,
    state: "ready",
  });
  let service = new core.PersonalTaskService({ store, execution: adapter });
  const first = await service.launch({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: ready.revision,
    idempotencyKey: "launch-1",
  });
  expect(first).toMatchObject({
    status: "running",
    todoId: todo.id,
    idempotencyKey: "launch-1",
  });
  const retry = await service.launch({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: ready.revision,
    idempotencyKey: "launch-1",
  });
  expect(retry).toEqual(first);
  database.close();
  database = openDaemonDatabase({
    path: join(directory, "tasks.sqlite"),
    modules: [personalTaskSchema],
    logger: pino({ level: "silent" }),
  });
  store = new PersonalTaskStore(database);
  service = new core.PersonalTaskService({ store, execution: adapter });
  expect(
    await service.launch({
      ownerId: "owner",
      todoId: todo.id,
      expectedRevision: ready.revision,
      idempotencyKey: "launch-1",
    }),
  ).toEqual(first);
  expect(adapter.calls).toEqual([first.agentId]);
  expect(
    JSON.parse(readFileSync(join(adapter.executionDirectory, first.agentId), "utf8")),
  ).toMatchObject({
    id: first.id,
    status: "claimed",
  });
  const other = store.createTodo({ ownerId: "owner", title: "Other" });
  await expect(
    service.launch({
      ownerId: "owner",
      todoId: other.id,
      expectedRevision: 1,
      idempotencyKey: "launch-1",
    }),
  ).rejects.toThrow(expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }));
});

async function setupService() {
  const core = await import("./task-service.js").catch(() => null);
  expect(core, "personal task service is not implemented").not.toBeNull();
  if (!core) throw new Error("Missing personal task service");
  return new core.PersonalTaskService({ store, execution: adapter });
}

function readyTodo(title = "Execution") {
  const todo = store.createTodo({ ownerId: "owner", title });
  return store.transitionTodo({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: 1,
    state: "ready",
  });
}

const evidence = [
  {
    id: "proof",
    kind: "test" as const,
    description: "Focused tests pass",
    uri: "file:///test-result.txt",
  },
];
const acceptance = [{ criterion: "Tests pass", passed: true, evidenceIds: ["proof"] }];

test("concurrent services and lost acknowledgements recover the same Agent without launching again", async () => {
  const service = await setupService();
  const other = await setupService();
  const todo = readyTodo();
  adapter.failTodos.add(todo.id);
  const input = {
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: todo.revision,
    idempotencyKey: "concurrent",
  };
  const runs = await Promise.all([service.launch(input), other.launch(input)]);
  expect(runs[0].id).toBe(runs[1].id);
  expect(adapter.calls).toHaveLength(1);
  expect(await other.recover({ ownerId: "owner" })).toMatchObject([
    { id: runs[0].id, status: "running" },
  ]);
  expect(adapter.calls).toHaveLength(1);
  expect(store.listEvents({ ownerId: "owner" }).map((event) => event.kind)).toContain(
    "run.recovered",
  );
});

test("unknown recovery never relaunches and authorization denial never invokes the adapter", async () => {
  const service = await setupService();
  const todo = readyTodo();
  const run = await service.launch({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: todo.revision,
    idempotencyKey: "unknown",
  });
  rmSync(join(adapter.executionDirectory, run.agentId));
  expect(await service.recover({ ownerId: "owner" })).toMatchObject([{ status: "uncertain" }]);
  expect(adapter.calls).toHaveLength(1);
  const core = await import("./task-service.js");
  const denied = new core.PersonalTaskService({
    store,
    execution: adapter,
    authorize: async () => false,
  });
  const next = readyTodo("Denied");
  await expect(
    denied.launch({
      ownerId: "owner",
      todoId: next.id,
      expectedRevision: next.revision,
      idempotencyKey: "denied",
    }),
  ).rejects.toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
  expect(adapter.calls).toHaveLength(1);
  expect(store.getTodo({ ownerId: "owner", todoId: next.id }).state).toBe("ready");
});

test("published plan runs independently, launch replay does not recreate successful or uncertain Agents", async () => {
  const service = await setupService();
  const a = readyTodo("A");
  const b = readyTodo("B");
  adapter.failTodos.add(a.id);
  const plan = store.createPlan({
    ownerId: "owner",
    title: "Batch",
    items: [a, b].map((todo) => ({
      todoId: todo.id,
      expectedRevision: todo.revision,
    })),
  });
  const published = store.publishPlan({
    ownerId: "owner",
    planId: plan.id,
    expectedRevision: plan.revision,
  });
  const input = {
    ownerId: "owner",
    planId: plan.id,
    version: published.version,
    idempotencyKey: "batch",
  };
  const first = await service.launchPlan(input);
  expect(first.map((item) => item.run?.status)).toEqual(["uncertain", "running"]);
  expect(adapter.calls).toHaveLength(2);
  const replay = await service.launchPlan(input);
  expect(replay.map((item) => item.run?.id)).toEqual(first.map((item) => item.run?.id));
  expect(adapter.calls).toHaveLength(2);
});

test("only evidence-backed valid acceptance completes execution and releases dependencies", async () => {
  const service = await setupService();
  const a = readyTodo("Review");
  const b = store.createTodo({ ownerId: "owner", title: "Blocked" });
  store.setDependencies({
    ownerId: "owner",
    todoId: b.id,
    expectedRevision: 1,
    dependencies: [{ kind: "after", todoId: a.id }],
  });
  store.transitionTodo({
    ownerId: "owner",
    todoId: b.id,
    expectedRevision: 2,
    state: "ready",
  });
  const run = await service.launch({
    ownerId: "owner",
    todoId: a.id,
    expectedRevision: a.revision,
    idempotencyKey: "review",
  });
  expect(() =>
    store.completeTodo({
      ownerId: "owner",
      todoId: a.id,
      expectedRevision: store.getTodo({ ownerId: "owner", todoId: a.id }).revision,
    }),
  ).toThrow(expect.objectContaining({ code: "INVALID_STATE" }));
  const finished = service.recordResult({
    ownerId: "owner",
    runId: run.id,
    agentId: run.agentId,
    expectedRevision: run.revision,
    outcome: "succeeded",
    summary: "Done",
    evidence,
  });
  expect(finished.status).toBe("succeeded");
  const todo = store.getTodo({ ownerId: "owner", todoId: a.id });
  expect(todo.state).toBe("review");
  expect(store.getTodo({ ownerId: "owner", todoId: b.id }).state).toBe("waiting_external");
  const review = {
    ownerId: "owner",
    todoId: a.id,
    runId: run.id,
    expectedRevision: todo.revision,
    decision: "accept" as const,
    acceptance,
  };
  expect(() => service.review({ ...review, acceptance: [] })).toThrow(
    expect.objectContaining({ code: "EVIDENCE_REQUIRED" }),
  );
  expect(() =>
    service.review({
      ...review,
      acceptance: [{ ...acceptance[0], passed: false }],
    }),
  ).toThrow(expect.objectContaining({ code: "EVIDENCE_REQUIRED" }));
  expect(() =>
    service.review({
      ...review,
      acceptance: [{ ...acceptance[0], evidenceIds: ["missing"] }],
    }),
  ).toThrow(expect.objectContaining({ code: "EVIDENCE_REQUIRED" }));
  const accepted = service.review(review);
  expect(accepted.decision).toBe("accept");
  expect(store.getTodo({ ownerId: "owner", todoId: a.id })).toMatchObject({
    state: "completed",
    acceptedReviewId: accepted.id,
    completionKind: "review",
  });
  expect(store.getTodo({ ownerId: "owner", todoId: b.id }).state).toBe("ready");
  expect(() => service.review(review)).toThrow(
    expect.objectContaining({ code: "REVISION_CONFLICT" }),
  );
  expect(store.listReviews({ ownerId: "owner", todoId: a.id })).toEqual([accepted]);
});

test("rework, park, takeover and cancel fence late callbacks and journal durable decisions", async () => {
  const service = await setupService();
  const todo = readyTodo();
  const first = await service.launch({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: todo.revision,
    idempotencyKey: "attempt-1",
  });
  service.recordResult({
    ownerId: "owner",
    runId: first.id,
    agentId: first.agentId,
    expectedRevision: first.revision,
    outcome: "succeeded",
    summary: "Needs changes",
    evidence: [],
  });
  let current = store.getTodo({ ownerId: "owner", todoId: todo.id });
  expect(() =>
    service.review({
      ownerId: "owner",
      todoId: todo.id,
      runId: first.id,
      expectedRevision: current.revision,
      decision: "accept",
      acceptance,
    }),
  ).toThrow(expect.objectContaining({ code: "EVIDENCE_REQUIRED" }));
  service.review({
    ownerId: "owner",
    todoId: todo.id,
    runId: first.id,
    expectedRevision: current.revision,
    decision: "rework",
    reason: "Add proof",
  });
  current = store.getTodo({ ownerId: "owner", todoId: todo.id });
  const second = await service.launch({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: current.revision,
    idempotencyKey: "attempt-2",
  });
  expect(second.agentId).not.toBe(first.agentId);
  current = store.getTodo({ ownerId: "owner", todoId: todo.id });
  service.park({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: current.revision,
    reason: "Later",
  });
  expect(() =>
    service.recordResult({
      ownerId: "owner",
      runId: second.id,
      agentId: second.agentId,
      expectedRevision: second.revision,
      outcome: "succeeded",
      summary: "Late",
      evidence,
    }),
  ).toThrow(expect.objectContaining({ code: "STALE_RUN" }));
  current = store.getTodo({ ownerId: "owner", todoId: todo.id });
  service.takeover({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: current.revision,
    reason: "Human work",
  });
  current = store.getTodo({ ownerId: "owner", todoId: todo.id });
  service.cancel({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: current.revision,
    reason: "No longer needed",
  });
  expect(store.getTodo({ ownerId: "owner", todoId: todo.id }).state).toBe("canceled");
  const events = store.listEvents({ ownerId: "owner" }).map((event) => event.kind);
  expect(events).toEqual(
    expect.arrayContaining(["review.rework", "todo.parked", "todo.taken_over", "todo.canceled"]),
  );
  expect(await service.recover({ ownerId: "owner" })).toEqual([]);
  expect(adapter.calls).toHaveLength(2);
});

test("recovery dispatches an unattempted claim once and never resends a reserved crash-window attempt", async () => {
  const service = await setupService();
  const todo = readyTodo("Claim only");
  const claimed = store.claimRun({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: todo.revision,
    idempotencyKey: "claim",
  });
  expect(await service.recover({ ownerId: "owner", runId: claimed.id })).toMatchObject([
    { id: claimed.id, status: "running" },
  ]);
  expect(adapter.calls).toEqual([claimed.agentId]);
  const next = readyTodo("Reserved only");
  const reserved = store.claimRun({
    ownerId: "owner",
    todoId: next.id,
    expectedRevision: next.revision,
    idempotencyKey: "reserved",
  });
  store.reserveDispatch({ ownerId: "owner", runId: reserved.id });
  database.close();
  database = openDaemonDatabase({
    path: join(directory, "tasks.sqlite"),
    modules: [personalTaskSchema],
    logger: pino({ level: "silent" }),
  });
  store = new PersonalTaskStore(database);
  const reconstructed = await setupService();
  expect(await reconstructed.recover({ ownerId: "owner", runId: reserved.id })).toMatchObject([
    { id: reserved.id, status: "uncertain" },
  ]);
  expect(adapter.calls).toEqual([claimed.agentId]);
});

test("authorized recovery retries a never-attempted claim after denial and SQLite reconstruction exactly once", async () => {
  const core = await import("./task-service.js");
  const todo = readyTodo("Recovery authorization");
  const input = {
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: todo.revision,
    idempotencyKey: "recovery-authorization",
  };
  const claimed = store.claimRun(input);
  let authorized = false;
  const authorize = () => authorized;
  let service = new core.PersonalTaskService({
    store,
    execution: adapter,
    authorize,
  });
  const identity = { ownerId: "owner", runId: claimed.id };
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await service.recover(identity)).toMatchObject([
      {
        id: claimed.id,
        agentId: claimed.agentId,
        status: "uncertain",
        error: "Execution is not authorized",
      },
    ]);
    expect(store.getRun(identity).dispatchedAt).toBeUndefined();
    expect(adapter.calls).toEqual([]);
    expect(store.getTodo({ ownerId: "owner", todoId: todo.id })).toMatchObject({
      state: "waiting_user",
      activeRunId: claimed.id,
    });
  }
  const denied = store.getRun(identity);
  database.close();
  database = openDaemonDatabase({
    path: join(directory, "tasks.sqlite"),
    modules: [personalTaskSchema],
    logger: pino({ level: "silent" }),
  });
  store = new PersonalTaskStore(database);
  expect(store.getRun(identity)).toEqual(denied);
  authorized = true;
  service = new core.PersonalTaskService({ store, execution: adapter, authorize });
  const other = new core.PersonalTaskService({ store, execution: adapter, authorize });
  await Promise.all([service.recover(identity), other.recover(identity)]);
  const recovered = store.getRun(identity);
  expect(recovered).toMatchObject({
    id: claimed.id,
    agentId: claimed.agentId,
    idempotencyKey: input.idempotencyKey,
    status: "running",
  });
  expect(recovered.dispatchedAt).toBeTypeOf("string");
  expect(recovered.error).toBeUndefined();
  expect(adapter.calls).toEqual([claimed.agentId]);
  expect(store.getTodo({ ownerId: "owner", todoId: todo.id })).toMatchObject({
    state: "running",
    activeRunId: claimed.id,
  });
  expect(await service.launch(input)).toEqual(recovered);
  expect(await service.recover(identity)).toMatchObject([{ id: claimed.id, status: "running" }]);
  expect(adapter.calls).toEqual([claimed.agentId]);
  expect(
    store
      .listEvents({ ownerId: "owner" })
      .filter((event) => event.entityId === claimed.id && event.kind === "run.dispatch_reserved"),
  ).toHaveLength(1);
});

test("restoring recovery authorization never resends an ambiguous reserved attempt", async () => {
  const core = await import("./task-service.js");
  const todo = readyTodo("Reserved recovery authorization");
  const input = {
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: todo.revision,
    idempotencyKey: "reserved-recovery-authorization",
  };
  const claimed = store.claimRun(input);
  const identity = { ownerId: "owner", runId: claimed.id };
  const reserved = store.reserveDispatch(identity)!;
  expect(reserved.dispatchedAt).toBeTypeOf("string");
  let authorized = false;
  const service = new core.PersonalTaskService({
    store,
    execution: adapter,
    authorize: () => authorized,
  });
  expect(await service.recover(identity)).toMatchObject([
    { id: claimed.id, status: "uncertain", error: "Execution is not authorized" },
  ]);
  authorized = true;
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await service.recover(identity)).toMatchObject([
      { id: claimed.id, status: "uncertain", dispatchedAt: reserved.dispatchedAt },
    ]);
    expect(store.reserveDispatch(identity)).toBeUndefined();
    expect(adapter.calls).toEqual([]);
    expect(store.getTodo({ ownerId: "owner", todoId: todo.id })).toMatchObject({
      state: "waiting_user",
      activeRunId: claimed.id,
    });
  }
  expect(await service.launch(input)).toEqual(store.getRun(identity));
  expect(adapter.calls).toEqual([]);
});

test("run and review reads are owner scoped; wrong Agents and stale results cannot change state", async () => {
  const service = await setupService();
  const todo = readyTodo();
  const run = await service.launch({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: todo.revision,
    idempotencyKey: "scoped",
  });
  const result = {
    ownerId: "owner",
    runId: run.id,
    agentId: run.agentId,
    expectedRevision: run.revision,
    outcome: "succeeded" as const,
    summary: "Done",
    evidence,
  };
  const before = store.listEvents({ ownerId: "owner" });
  expect(() => store.getRun({ ownerId: "other", runId: run.id })).toThrow(
    expect.objectContaining({ code: "FORBIDDEN" }),
  );
  expect(() => service.recordResult({ ...result, agentId: "other-agent" })).toThrow(
    expect.objectContaining({ code: "FORBIDDEN" }),
  );
  expect(() => service.recordResult({ ...result, expectedRevision: 1 })).toThrow(
    expect.objectContaining({ code: "REVISION_CONFLICT" }),
  );
  expect(() => store.listReviews({ ownerId: "other", todoId: todo.id })).toThrow(
    expect.objectContaining({ code: "FORBIDDEN" }),
  );
  expect(store.listRuns({ ownerId: "other" })).toEqual([]);
  expect(store.listEvents({ ownerId: "owner" })).toEqual(before);
  service.recordResult(result);
  const finishedEvents = store.listEvents({ ownerId: "owner" });
  expect(() => service.recordResult(result)).toThrow(
    expect.objectContaining({ code: "STALE_RUN" }),
  );
  expect(store.listEvents({ ownerId: "owner" })).toEqual(finishedEvents);
});

test("execution failures remain independent, require explicit rework and cannot be accepted", async () => {
  const service = await setupService();
  const a = readyTodo("Failure");
  const b = readyTodo("Independent");
  const runs = await Promise.all(
    [a, b].map((todo) =>
      service.launch({
        ownerId: "owner",
        todoId: todo.id,
        expectedRevision: todo.revision,
        idempotencyKey: todo.id,
      }),
    ),
  );
  service.recordResult({
    ownerId: "owner",
    runId: runs[0].id,
    agentId: runs[0].agentId,
    expectedRevision: runs[0].revision,
    outcome: "failed",
    summary: "Test failure",
    evidence,
  });
  const current = store.getTodo({ ownerId: "owner", todoId: a.id });
  expect(current.state).toBe("waiting_user");
  expect(store.getTodo({ ownerId: "owner", todoId: b.id }).state).toBe("running");
  expect(() =>
    service.review({
      ownerId: "owner",
      todoId: a.id,
      runId: runs[0].id,
      expectedRevision: current.revision,
      decision: "accept",
      acceptance,
    }),
  ).toThrow(expect.objectContaining({ code: "STALE_RUN" }));
  expect(
    service.rework({
      ownerId: "owner",
      todoId: a.id,
      expectedRevision: current.revision,
      reason: "Fix test",
    }).state,
  ).toBe("ready");
});

test("recovery observes completed Agents without a second launch and cancellation wins a delayed acknowledgement", async () => {
  const service = await setupService();
  const todo = readyTodo("Finished externally");
  const run = await service.launch({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: todo.revision,
    idempotencyKey: "external",
  });
  const core = await import("./task-service.js");
  const recovering = new core.PersonalTaskService({
    store,
    execution: {
      launch: (input) => adapter.launch(input),
      lookup: async () => ({
        status: "succeeded",
        summary: "Recovered result",
        evidence,
      }),
    },
  });
  expect(await recovering.recover({ ownerId: "owner", runId: run.id })).toMatchObject([
    { status: "succeeded", evidence },
  ]);
  expect(store.getTodo({ ownerId: "owner", todoId: todo.id }).state).toBe("review");
  const next = readyTodo("Cancel while launching");
  let acknowledge!: () => void;
  const pending = new Promise<void>((resolve) => {
    acknowledge = resolve;
  });
  const delayed = new core.PersonalTaskService({
    store,
    execution: {
      launch: async (input) => {
        await adapter.launch(input);
        await pending;
      },
      lookup: (input) => adapter.lookup(input),
    },
  });
  const launching = delayed.launch({
    ownerId: "owner",
    todoId: next.id,
    expectedRevision: next.revision,
    idempotencyKey: "delayed",
  });
  await Promise.resolve();
  await Promise.resolve();
  const active = store.getTodo({ ownerId: "owner", todoId: next.id });
  expect(active.state).toBe("running");
  delayed.cancel({
    ownerId: "owner",
    todoId: next.id,
    expectedRevision: active.revision,
    reason: "Stop",
  });
  acknowledge();
  expect((await launching).status).toBe("canceled");
  expect(store.getTodo({ ownerId: "owner", todoId: next.id }).state).toBe("canceled");
  expect(adapter.calls).toHaveLength(2);
});

test("long plan launch keys are supported and a stale item does not prevent a valid item launching", async () => {
  const service = await setupService();
  const a = readyTodo("Stale");
  const b = readyTodo("Valid");
  const plan = store.createPlan({
    ownerId: "owner",
    title: "Partial",
    items: [a, b].map((todo) => ({
      todoId: todo.id,
      expectedRevision: todo.revision,
    })),
  });
  store.publishPlan({
    ownerId: "owner",
    planId: plan.id,
    expectedRevision: plan.revision,
  });
  store.updateTodo({
    ownerId: "owner",
    todoId: a.id,
    expectedRevision: a.revision,
    patch: { title: "Changed" },
  });
  const results = await service.launchPlan({
    ownerId: "owner",
    planId: plan.id,
    version: plan.version,
    idempotencyKey: "k".repeat(200),
  });
  expect(results[0].error?.code).toBe("REVISION_CONFLICT");
  expect(results[1].run?.status).toBe("running");
  expect(adapter.calls).toHaveLength(1);
});

test("source-independent facade works without an adapter and cannot start execution", async () => {
  const core = await import("./task-service.js");
  const service = new core.PersonalTaskService({ store });
  const todo = service.createTodo({ ownerId: "owner", title: "No Agent" });
  const edited = service.updateTodo({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: 1,
    patch: { title: "Edited" },
  });
  expect(
    service.completeTodo({
      ownerId: "owner",
      todoId: todo.id,
      expectedRevision: edited.revision,
    }).state,
  ).toBe("completed");
  const reopened = service.reopenTodo({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: 3,
  });
  const ready = service.transitionTodo({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: reopened.revision,
    state: "ready",
  });
  await expect(
    service.launch({
      ownerId: "owner",
      todoId: todo.id,
      expectedRevision: ready.revision,
      idempotencyKey: "no-adapter",
    }),
  ).rejects.toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
  expect(service.listRuns({ ownerId: "owner" })).toEqual([]);
  expect(service.listTodos({ ownerId: "owner" })).toHaveLength(1);
});

test("dependency reopening invalidates acceptance, old run reviews remain immutable after rework", async () => {
  const service = await setupService();
  const predecessor = store.createTodo({
    ownerId: "owner",
    title: "Predecessor",
  });
  store.completeTodo({
    ownerId: "owner",
    todoId: predecessor.id,
    expectedRevision: 1,
  });
  const todo = store.createTodo({ ownerId: "owner", title: "Dependent" });
  store.setDependencies({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: 1,
    dependencies: [{ kind: "after", todoId: predecessor.id }],
  });
  const ready = store.transitionTodo({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: 2,
    state: "ready",
  });
  const run = await service.launch({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: ready.revision,
    idempotencyKey: "dependent",
  });
  service.recordResult({
    ownerId: "owner",
    runId: run.id,
    agentId: run.agentId,
    expectedRevision: run.revision,
    outcome: "succeeded",
    summary: "Done",
    evidence,
  });
  store.reopenTodo({
    ownerId: "owner",
    todoId: predecessor.id,
    expectedRevision: 2,
  });
  const current = store.getTodo({ ownerId: "owner", todoId: todo.id });
  expect(() =>
    service.review({
      ownerId: "owner",
      todoId: todo.id,
      runId: run.id,
      expectedRevision: current.revision,
      decision: "accept",
      acceptance,
    }),
  ).toThrow(expect.objectContaining({ code: "DEPENDENCY_BLOCKED" }));
  const review = service.review({
    ownerId: "owner",
    todoId: todo.id,
    runId: run.id,
    expectedRevision: current.revision,
    decision: "rework",
    reason: "Predecessor changed",
  });
  expect(store.getTodo({ ownerId: "owner", todoId: todo.id })).toMatchObject({
    state: "waiting_external",
    blockedByDependencies: true,
  });
  store.completeTodo({
    ownerId: "owner",
    todoId: predecessor.id,
    expectedRevision: 3,
  });
  const retryTodo = store.getTodo({ ownerId: "owner", todoId: todo.id });
  const retry = await service.launch({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: retryTodo.revision,
    idempotencyKey: "dependent-rework",
  });
  expect(retry.id).not.toBe(run.id);
  expect(store.listReviews({ ownerId: "owner", todoId: todo.id })).toEqual([review]);
  service.recordResult({
    ownerId: "owner",
    runId: retry.id,
    agentId: retry.agentId,
    expectedRevision: retry.revision,
    outcome: "succeeded",
    summary: "New work",
    evidence,
  });
  const latest = store.getTodo({ ownerId: "owner", todoId: todo.id });
  expect(() =>
    service.review({
      ownerId: "owner",
      todoId: todo.id,
      runId: run.id,
      expectedRevision: latest.revision,
      decision: "accept",
      acceptance,
    }),
  ).toThrow(expect.objectContaining({ code: "STALE_RUN" }));
});

test.each(["park", "takeover", "cancel"] as const)(
  "review decision %s is immutable, auditable and fences the completed run",
  async (decision) => {
    const service = await setupService();
    const todo = readyTodo();
    const run = await service.launch({
      ownerId: "owner",
      todoId: todo.id,
      expectedRevision: todo.revision,
      idempotencyKey: decision,
    });
    service.recordResult({
      ownerId: "owner",
      runId: run.id,
      agentId: run.agentId,
      expectedRevision: run.revision,
      outcome: "succeeded",
      summary: "Delivered",
      evidence,
    });
    const current = store.getTodo({ ownerId: "owner", todoId: todo.id });
    const review = service.review({
      ownerId: "owner",
      todoId: todo.id,
      runId: run.id,
      expectedRevision: current.revision,
      decision,
      reason: "Owner decision",
    });
    expect(store.getTodo({ ownerId: "owner", todoId: todo.id }).state).toBe(
      decision === "cancel" ? "canceled" : "waiting_user",
    );
    const expectedStatus = {
      takeover: "taken_over",
      park: "parked",
      cancel: "canceled",
    } as const;
    expect(store.getRun({ ownerId: "owner", runId: run.id }).status).toBe(expectedStatus[decision]);
    store = new PersonalTaskStore(database);
    expect(store.listReviews({ ownerId: "owner", todoId: todo.id })).toEqual([review]);
    expect(store.listEvents({ ownerId: "owner" }).map((event) => event.kind)).toContain(
      `review.${decision}`,
    );
    expect(await service.recover({ ownerId: "owner" })).toEqual([]);
  },
);

test("an uncertain active run cannot have its execution specification or dependency graph edited", async () => {
  const service = await setupService();
  const todo = readyTodo("Uncertain");
  adapter.failTodos.add(todo.id);
  await service.launch({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: todo.revision,
    idempotencyKey: "active-spec",
  });
  const current = store.getTodo({ ownerId: "owner", todoId: todo.id });
  expect(current.state).toBe("waiting_user");
  expect(() =>
    store.updateTodo({
      ownerId: "owner",
      todoId: todo.id,
      expectedRevision: current.revision,
      patch: { title: "Changed" },
    }),
  ).toThrow(expect.objectContaining({ code: "INVALID_STATE" }));
  expect(() =>
    store.setDependencies({
      ownerId: "owner",
      todoId: todo.id,
      expectedRevision: current.revision,
      dependencies: [],
    }),
  ).toThrow(expect.objectContaining({ code: "INVALID_STATE" }));
});
