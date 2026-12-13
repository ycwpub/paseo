import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import type { DaemonDatabase } from "../database/index.js";
import { PersonalTaskStore } from "./task-store.js";
import { personalTaskSchema } from "./task-schema.js";

let directory: string;
let database: DaemonDatabase;
let store: PersonalTaskStore;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "paseo-personal-tasks-"));
  database = openDaemonDatabase({
    path: join(directory, "tasks.sqlite"),
    modules: [personalTaskSchema],
    logger: pino({ level: "silent" }),
  });
  store = new PersonalTaskStore(database, {
    now: () => "2026-12-12T12:00:00Z",
  });
});
afterEach(() => {
  database.close();
  rmSync(directory, { recursive: true, force: true });
});

test("a source-independent Todo survives reopening a real SQLite file without an Agent", async () => {
  const reopenDirectory = mkdtempSync(join(tmpdir(), "paseo-personal-tasks-"));
  const path = join(reopenDirectory, "tasks.sqlite");
  const logger = pino({ level: "silent" });
  let reopenDatabase = openDaemonDatabase({
    path,
    modules: [personalTaskSchema],
    logger,
  });
  try {
    let reopenStore = new PersonalTaskStore(reopenDatabase);
    const todo = reopenStore.createTodo({
      ownerId: "owner",
      title: "Buy groceries",
      dueAt: "2026-12-13T12:00:00Z",
      reminderAt: "2026-12-13T10:00:00Z",
      priority: "high",
      someday: true,
      projectId: "project",
      assistantId: "assistant",
      inboxItemId: "inbox",
    });
    expect(todo).toMatchObject({
      state: "draft",
      revision: 1,
      someday: true,
      priority: "high",
    });
    expect(todo).not.toHaveProperty("agentId");
    reopenDatabase.close();
    reopenDatabase = openDaemonDatabase({
      path,
      modules: [personalTaskSchema],
      logger,
    });
    reopenStore = new PersonalTaskStore(reopenDatabase);
    expect(reopenStore.getTodo({ ownerId: "owner", todoId: todo.id })).toEqual(todo);
    expect(reopenStore.listEvents({ ownerId: "owner" })).toMatchObject([
      { entityId: todo.id, kind: "todo.created", revision: 1 },
    ]);
  } finally {
    reopenDatabase.close();
    rmSync(reopenDirectory, { recursive: true, force: true });
  }
});

test("optimistic edits reject stale revisions and cross-owner access without journaling", () => {
  const todo = store.createTodo({ ownerId: "owner", title: "Initial" });
  expect(store.updateTodo).toBeTypeOf("function");
  const changed = store.updateTodo({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: 1,
    patch: { title: "Edited", dueAt: "2026-12-14T00:00:00Z" },
  });
  expect(changed).toMatchObject({ title: "Edited", revision: 2 });
  expect(() =>
    store.updateTodo({
      ownerId: "owner",
      todoId: todo.id,
      expectedRevision: 1,
      patch: { title: "Stale" },
    }),
  ).toThrow(expect.objectContaining({ code: "REVISION_CONFLICT", actualRevision: 2 }));
  expect(() => store.getTodo({ ownerId: "other", todoId: todo.id })).toThrow(
    expect.objectContaining({ code: "FORBIDDEN" }),
  );
  expect(store.listTodos({ ownerId: "other" })).toEqual([]);
  expect(store.listEvents({ ownerId: "owner" })).toHaveLength(2);
  expect(() =>
    store.updateTodo({
      ownerId: "owner",
      todoId: todo.id,
      expectedRevision: 2,
      patch: { title: " " },
    }),
  ).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
});

test("due reminders are claimed once across reconstruction and rescheduling", () => {
  const todo = store.createTodo({
    ownerId: "owner",
    title: "Reminder",
    reminderAt: "2026-12-13T10:00:00+02:00",
  });
  expect(store.claimReminders).toBeTypeOf("function");
  expect(store.claimReminders({ ownerId: "owner", now: "2026-12-13T07:59:59Z" })).toEqual([]);
  expect(store.claimReminders({ ownerId: "other", now: "2026-12-14T00:00:00Z" })).toEqual([]);
  expect(store.claimReminders({ ownerId: "owner", now: "2026-12-13T08:00:00Z" })).toEqual([
    { todoId: todo.id, reminderAt: todo.reminderAt, revision: 1 },
  ]);
  store = new PersonalTaskStore(database);
  expect(store.claimReminders({ ownerId: "owner", now: "2026-12-14T00:00:00Z" })).toEqual([]);
  store.updateTodo({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: 1,
    patch: { reminderAt: "2026-12-15T08:00:00Z" },
  });
  expect(store.claimReminders({ ownerId: "owner", now: "2026-12-15T08:00:00Z" })).toEqual([
    { todoId: todo.id, reminderAt: "2026-12-15T08:00:00Z", revision: 2 },
  ]);
});

test("after and part_of edges reject self, mixed cycles and cross-owner targets atomically", () => {
  const a = store.createTodo({ ownerId: "owner", title: "A" });
  const b = store.createTodo({ ownerId: "owner", title: "B" });
  const foreign = store.createTodo({ ownerId: "other", title: "Foreign" });
  expect(store.setDependencies).toBeTypeOf("function");
  store.setDependencies({
    ownerId: "owner",
    todoId: a.id,
    expectedRevision: 1,
    dependencies: [{ kind: "after", todoId: b.id }],
  });
  const events = store.listEvents({ ownerId: "owner" });
  expect(() =>
    store.setDependencies({
      ownerId: "owner",
      todoId: b.id,
      expectedRevision: 1,
      dependencies: [{ kind: "part_of", todoId: a.id }],
    }),
  ).toThrow(expect.objectContaining({ code: "DEPENDENCY_CYCLE" }));
  expect(() =>
    store.setDependencies({
      ownerId: "owner",
      todoId: a.id,
      expectedRevision: 2,
      dependencies: [{ kind: "part_of", todoId: a.id }],
    }),
  ).toThrow(expect.objectContaining({ code: "DEPENDENCY_CYCLE" }));
  expect(() =>
    store.setDependencies({
      ownerId: "owner",
      todoId: a.id,
      expectedRevision: 2,
      dependencies: [{ kind: "after", todoId: foreign.id }],
    }),
  ).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
  expect(store.getTodo({ ownerId: "owner", todoId: a.id }).dependencies).toEqual([
    { kind: "after", todoId: b.id },
  ]);
  expect(store.getTodo({ ownerId: "owner", todoId: b.id }).revision).toBe(1);
  expect(store.listEvents({ ownerId: "owner" })).toEqual(events);
});

test("transitions cannot bypass review and blocked todos cannot become ready", () => {
  const a = store.createTodo({ ownerId: "owner", title: "A" });
  const b = store.createTodo({ ownerId: "owner", title: "B" });
  expect(store.transitionTodo).toBeTypeOf("function");
  store.setDependencies({
    ownerId: "owner",
    todoId: a.id,
    expectedRevision: 1,
    dependencies: [{ kind: "after", todoId: b.id }],
  });
  const blocked = store.transitionTodo({
    ownerId: "owner",
    todoId: a.id,
    expectedRevision: 2,
    state: "ready",
  });
  expect(blocked).toMatchObject({
    state: "waiting_external",
    blockedByDependencies: true,
    revision: 3,
  });
  expect(() =>
    store.transitionTodo({
      ownerId: "owner",
      todoId: b.id,
      expectedRevision: 1,
      state: "completed",
    }),
  ).toThrow(expect.objectContaining({ code: "INVALID_STATE" }));
  expect(() =>
    store.transitionTodo({
      ownerId: "owner",
      todoId: b.id,
      expectedRevision: 1,
      state: "running",
    }),
  ).toThrow(expect.objectContaining({ code: "INVALID_STATE" }));
  expect(
    store.transitionTodo({
      ownerId: "owner",
      todoId: b.id,
      expectedRevision: 1,
      state: "canceled",
    }).state,
  ).toBe("canceled");
  expect(store.claimReminders({ ownerId: "owner", now: "2026-12-15T00:00:00Z" })).toEqual([]);
});

test("editable plans preserve published versions and reject stale publication", () => {
  const todo = store.createTodo({ ownerId: "owner", title: "Plan item" });
  expect(store.createPlan).toBeTypeOf("function");
  const plan = store.createPlan({
    ownerId: "owner",
    title: "Batch",
    items: [{ todoId: todo.id, expectedRevision: 1 }],
  });
  expect(plan).toMatchObject({ version: 1, revision: 1, state: "draft" });
  const edited = store.editPlan({
    ownerId: "owner",
    planId: plan.id,
    expectedRevision: 1,
    title: "Edited batch",
    items: plan.items,
  });
  expect(edited).toMatchObject({ version: 2, revision: 2, state: "draft" });
  expect(() =>
    store.publishPlan({
      ownerId: "owner",
      planId: plan.id,
      expectedRevision: 1,
    }),
  ).toThrow(expect.objectContaining({ code: "REVISION_CONFLICT" }));
  const published = store.publishPlan({
    ownerId: "owner",
    planId: plan.id,
    expectedRevision: 2,
  });
  expect(published).toMatchObject({
    version: 2,
    revision: 3,
    state: "published",
  });
  store.editPlan({
    ownerId: "owner",
    planId: plan.id,
    expectedRevision: 3,
    title: "New draft",
    items: plan.items,
  });
  expect(store.getPlan({ ownerId: "owner", planId: plan.id, version: 2 })).toEqual(published);
  expect(store.getPlan({ ownerId: "owner", planId: plan.id })).toMatchObject({
    version: 3,
    revision: 4,
    state: "draft",
  });
  expect(store.listPlans({ ownerId: "other" })).toEqual([]);
  expect(() => store.getPlan({ ownerId: "other", planId: plan.id })).toThrow(
    expect.objectContaining({ code: "FORBIDDEN" }),
  );
  store.updateTodo({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: 1,
    patch: { title: "Changed item" },
  });
  expect(() =>
    store.publishPlan({
      ownerId: "owner",
      planId: plan.id,
      expectedRevision: 4,
    }),
  ).toThrow(expect.objectContaining({ code: "REVISION_CONFLICT" }));
  expect(store.getPlan({ ownerId: "owner", planId: plan.id }).revision).toBe(4);
});

test("standalone completion and reopening use CAS, release and revoke after edges without an Agent", () => {
  const a = store.createTodo({ ownerId: "owner", title: "Manual" });
  const b = store.createTodo({ ownerId: "owner", title: "After manual" });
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
  expect(store.completeTodo).toBeTypeOf("function");
  const completed = store.completeTodo({
    ownerId: "owner",
    todoId: a.id,
    expectedRevision: 1,
  });
  expect(completed).toMatchObject({
    state: "completed",
    completionKind: "manual",
    revision: 2,
  });
  expect(store.getTodo({ ownerId: "owner", todoId: b.id }).state).toBe("ready");
  expect(() => store.reopenTodo({ ownerId: "owner", todoId: a.id, expectedRevision: 1 })).toThrow(
    expect.objectContaining({ code: "REVISION_CONFLICT" }),
  );
  expect(store.reopenTodo({ ownerId: "owner", todoId: a.id, expectedRevision: 2 })).toMatchObject({
    state: "draft",
    revision: 3,
    completionKind: undefined,
  });
  expect(store.getTodo({ ownerId: "owner", todoId: b.id })).toMatchObject({
    state: "waiting_external",
    blockedByDependencies: true,
  });
  expect(store.listEvents({ ownerId: "owner" }).map((event) => event.kind)).toContain(
    "todo.reopened",
  );
});

test("deadlines are persisted and claimed once, equivalent timestamps and edits do not reset claims", () => {
  const todo = store.createTodo({
    ownerId: "owner",
    title: "Due",
    dueAt: "2026-12-13T10:00:00+02:00",
  });
  expect(store.claimDeadlines).toBeTypeOf("function");
  expect(store.claimDeadlines({ ownerId: "owner", now: "2026-12-13T07:59:59Z" })).toEqual([]);
  expect(store.claimDeadlines({ ownerId: "owner", now: "2026-12-13T08:00:00Z" })).toMatchObject([
    { todoId: todo.id, dueAt: todo.dueAt },
  ]);
  store.updateTodo({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: 1,
    patch: { dueAt: "2026-12-13T08:00:00Z" },
  });
  store = new PersonalTaskStore(database);
  expect(store.claimDeadlines({ ownerId: "owner", now: "2026-12-15T00:00:00Z" })).toEqual([]);
  expect(() =>
    store.claimDeadlines({
      ownerId: "owner",
      now: "2026-12-15T00:00:00Z",
      limit: -1,
    }),
  ).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
});

test("removing and re-adding an already claimed deadline or reminder does not deliver the same instant twice", () => {
  const at = "2026-12-13T08:00:00Z";
  const todo = store.createTodo({
    ownerId: "owner",
    title: "Once",
    dueAt: at,
    reminderAt: at,
  });
  expect(store.claimDeadlines({ ownerId: "owner", now: at })).toHaveLength(1);
  expect(store.claimReminders({ ownerId: "owner", now: at })).toHaveLength(1);
  store.updateTodo({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: 1,
    patch: { dueAt: null, reminderAt: null },
  });
  store.updateTodo({
    ownerId: "owner",
    todoId: todo.id,
    expectedRevision: 2,
    patch: { dueAt: at, reminderAt: at },
  });
  expect(store.claimDeadlines({ ownerId: "owner", now: at })).toEqual([]);
  expect(store.claimReminders({ ownerId: "owner", now: at })).toEqual([]);
});

test("separate SQLite handles enforce CAS, reciprocal DAG exclusion and one timing claim", () => {
  const secondDb = openDaemonDatabase({
    path: join(directory, "tasks.sqlite"),
    modules: [personalTaskSchema],
    logger: pino({ level: "silent" }),
  });
  try {
    const second = new PersonalTaskStore(secondDb);
    const a = store.createTodo({
      ownerId: "owner",
      title: "A",
      dueAt: "2026-12-13T08:00:00Z",
    });
    const b = second.createTodo({ ownerId: "owner", title: "B" });
    store.updateTodo({
      ownerId: "owner",
      todoId: a.id,
      expectedRevision: 1,
      patch: { title: "Winner" },
    });
    expect(() =>
      second.updateTodo({
        ownerId: "owner",
        todoId: a.id,
        expectedRevision: 1,
        patch: { title: "Loser" },
      }),
    ).toThrow(expect.objectContaining({ code: "REVISION_CONFLICT" }));
    store.setDependencies({
      ownerId: "owner",
      todoId: a.id,
      expectedRevision: 2,
      dependencies: [{ kind: "part_of", todoId: b.id }],
    });
    expect(() =>
      second.setDependencies({
        ownerId: "owner",
        todoId: b.id,
        expectedRevision: 1,
        dependencies: [{ kind: "after", todoId: a.id }],
      }),
    ).toThrow(expect.objectContaining({ code: "DEPENDENCY_CYCLE" }));
    expect(second.getTodo({ ownerId: "owner", todoId: b.id }).dependencies).toEqual([]);
    expect(store.claimDeadlines({ ownerId: "owner", now: "2026-12-13T08:00:00Z" })).toHaveLength(1);
    expect(second.claimDeadlines({ ownerId: "owner", now: "2026-12-13T08:00:00Z" })).toEqual([]);
  } finally {
    secondDb.close();
  }
});

test("upgrading the existing partial schema preserves todos and backfills deadlines", () => {
  const path = join(directory, "upgrade.sqlite");
  const logger = pino({ level: "silent" });
  let legacy = openDaemonDatabase({
    path,
    modules: [
      {
        ...personalTaskSchema,
        migrations: personalTaskSchema.migrations.slice(0, 4),
      },
    ],
    logger,
  });
  let todoId = "";
  try {
    const at = "2026-12-13T08:00:00.9999Z";
    const todo = {
      id: "legacy",
      ownerId: "owner",
      title: "Legacy",
      state: "draft",
      revision: 1,
      createdAt: at,
      updatedAt: at,
      dueAt: at,
      priority: "normal",
      someday: false,
      dependencies: [],
      blockedByDependencies: false,
    };
    todoId = todo.id;
    legacy.write((sql) =>
      sql.run(
        "INSERT INTO personal_tasks_todos(id, owner_id, state, revision, payload) VALUES (?, ?, ?, ?, ?)",
        todo.id,
        todo.ownerId,
        todo.state,
        todo.revision,
        JSON.stringify(todo),
      ),
    );
    legacy.close();
    legacy = openDaemonDatabase({
      path,
      modules: [personalTaskSchema],
      logger,
    });
    const upgraded = new PersonalTaskStore(legacy);
    expect(upgraded.getTodo({ ownerId: "owner", todoId }).title).toBe("Legacy");
    expect(upgraded.claimDeadlines({ ownerId: "owner", now: at })).toEqual([
      { todoId, dueAt: at, revision: 1 },
    ]);
    expect(upgraded.claimDeadlines({ ownerId: "owner", now: at })).toEqual([]);
  } finally {
    legacy.close();
  }
});
