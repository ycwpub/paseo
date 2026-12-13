import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, test } from "vitest";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { PersonalTaskStore } from "./task-store.js";
import { PersonalTaskService } from "./task-service.js";
import { personalTaskSchema } from "./task-schema.js";

let directory: string;
let database: DaemonDatabase;
let store: PersonalTaskStore;
function reopen() {
  database = openDaemonDatabase({
    path: join(directory, "tasks.sqlite"),
    modules: [personalTaskSchema],
    logger: pino({ level: "silent" }),
  });
  store = new PersonalTaskStore(database, {
    now: () => "2026-12-12T12:00:00Z",
  });
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "paseo-run-pagination-"));
  reopen();
});
afterEach(() => {
  database.close();
  rmSync(directory, { recursive: true, force: true });
});
function claim(ownerId = "owner") {
  const todo = store.createTodo({ ownerId, title: "Run" });
  const ready = store.transitionTodo({
    ownerId,
    todoId: todo.id,
    expectedRevision: todo.revision,
    state: "ready",
  });
  return store.claimRun({
    ownerId,
    todoId: todo.id,
    expectedRevision: ready.revision,
    idempotencyKey: todo.id,
  });
}

test("run lists bound defaults and oversized limits in SQL", () => {
  const run = claim();
  database.write((sql) => {
    for (let n = 0; n < 510; n++) {
      const next = {
        ...run,
        id: `history-${n}`,
        agentId: `agent-${n}`,
        idempotencyKey: `key-${n}`,
        status: "succeeded",
      };
      sql.run(
        "INSERT INTO personal_tasks_runs VALUES(?,?,?,?,?,?,?)",
        next.id,
        next.ownerId,
        next.todoId,
        next.agentId,
        next.idempotencyKey,
        next.status,
        JSON.stringify(next),
      );
    }
  });
  expect(store.listRuns({ ownerId: "owner" })).toHaveLength(100);
  expect(store.listRuns({ ownerId: "owner", limit: 10000 })).toHaveLength(500);
  expect(store.listRuns({ ownerId: "owner", todoId: run.todoId, limit: 3 })).toHaveLength(3);
  const seen: string[] = [];
  let afterRunId: string | undefined;
  while (true) {
    const batch = store.listRuns({ ownerId: "owner", afterRunId, limit: 73 });
    if (!batch.length) break;
    seen.push(...batch.map((item) => item.id));
    afterRunId = batch[batch.length - 1].id;
  }
  expect(seen).toEqual([run.id, ...Array.from({ length: 510 }, (_, n) => `history-${n}`)]);
  for (const limit of [0, -1, 1.5, NaN, Infinity]) {
    expect(() => store.listRuns({ ownerId: "owner", limit })).toThrow(
      expect.objectContaining({ code: "INVALID_INPUT" }),
    );
  }
});

test("run keysets preserve insertion order through updates, appends and SQLite reopen", () => {
  const first = claim();
  const foreign = claim("other");
  const second = claim();
  const third = claim();
  const service = new PersonalTaskService({ store });
  expect(service.listRuns({ ownerId: "owner", limit: 2 }).map((run) => run.id)).toEqual([
    first.id,
    second.id,
  ]);
  store.reconcileRun({
    ownerId: "owner",
    runId: first.id,
    expectedRevision: first.revision,
    status: "uncertain",
  });
  const fourth = claim();
  database.close();
  reopen();
  expect(
    store.listRuns({ ownerId: "owner", afterRunId: second.id, limit: 2 }).map((run) => run.id),
  ).toEqual([third.id, fourth.id]);
  expect(store.listRuns({ ownerId: "owner", afterRunId: fourth.id, limit: 2 })).toEqual([]);
  expect(
    store.listRuns({ ownerId: "owner", todoId: second.todoId, afterRunId: second.id }),
  ).toEqual([]);
  for (const afterRunId of [foreign.id, "missing", ""]) {
    expect(() => store.listRuns({ ownerId: "owner", afterRunId })).toThrow(
      expect.objectContaining({ code: "INVALID_INPUT" }),
    );
  }
  expect(() =>
    store.listRuns({ ownerId: "owner", todoId: third.todoId, afterRunId: second.id }),
  ).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
  expect(() => store.listRuns({ ownerId: "owner", todoId: foreign.todoId })).toThrow(
    expect.objectContaining({ code: "FORBIDDEN" }),
  );
});

test("recovery queries only active owner runs and visits every bounded batch once", async () => {
  const active = Array.from({ length: 105 }, () => claim());
  claim("other");
  database.write((sql) => {
    for (let n = 0; n < 510; n++) {
      sql.run(
        "INSERT INTO personal_tasks_runs VALUES(?,?,?,?,?,?,?)",
        `terminal-${n}`,
        "owner",
        active[0].todoId,
        `terminal-agent-${n}`,
        `terminal-key-${n}`,
        "succeeded",
        "not-json",
      );
    }
    sql.run(
      "INSERT INTO personal_tasks_runs VALUES(?,?,?,?,?,?,?)",
      "inactive-claim",
      "owner",
      active[0].todoId,
      "inactive-agent",
      "inactive-key",
      "claimed",
      "not-json",
    );
  });
  expect(store.listRecoverableRuns({ ownerId: "owner" })).toHaveLength(100);
  expect(
    store.listRecoverableRuns({ ownerId: "owner", afterRunId: active[99].id }).map((run) => run.id),
  ).toEqual(active.slice(100).map((run) => run.id));
  const launched: string[] = [];
  let complete = false;
  const service = new PersonalTaskService({
    store,
    execution: {
      async launch({ run }) {
        launched.push(run.id);
      },
      async lookup() {
        if (complete) return { status: "succeeded", summary: "Done", evidence: [] };
        return { status: "running" };
      },
    },
  });
  expect((await service.recover({ ownerId: "owner" })).map((run) => run.id)).toEqual(
    active.map((run) => run.id),
  );
  expect(launched).toEqual(active.map((run) => run.id));
  complete = true;
  expect((await service.recover({ ownerId: "owner" })).map((run) => run.id)).toEqual(
    active.map((run) => run.id),
  );
  expect(launched).toHaveLength(active.length);
  expect(await service.recover({ ownerId: "owner" })).toEqual([]);
});

test("run ordering and populated history survive the index migration", () => {
  database.close();
  database = openDaemonDatabase({
    path: join(directory, "legacy.sqlite"),
    modules: [{ ...personalTaskSchema, migrations: personalTaskSchema.migrations.slice(0, -1) }],
    logger: pino({ level: "silent" }),
  });
  store = new PersonalTaskStore(database);
  const first = claim();
  const second = claim();
  database.close();
  database = openDaemonDatabase({
    path: join(directory, "legacy.sqlite"),
    modules: [personalTaskSchema],
    logger: pino({ level: "silent" }),
  });
  store = new PersonalTaskStore(database);
  expect(store.listRuns({ ownerId: "owner", afterRunId: first.id }).map((run) => run.id)).toEqual([
    second.id,
  ]);
  expect(
    store.listRecoverableRuns({ ownerId: "owner", afterRunId: first.id }).map((run) => run.id),
  ).toEqual([second.id]);
});

test("run lists and recovery use owner keyset indexes without sorting history", () => {
  const plan = (query: string) =>
    database.read((sql) =>
      sql
        .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, "owner", 0, 100)
        .map((row) => row.detail)
        .join("\n"),
    );
  const history = plan(
    "SELECT payload FROM personal_tasks_runs WHERE owner_id=? AND rowid>? ORDER BY rowid LIMIT ?",
  );
  expect(history).toContain("personal_tasks_runs_owner_order");
  expect(history).not.toContain("TEMP B-TREE");
  const recovery = plan(
    "SELECT r.payload FROM personal_tasks_runs r JOIN personal_tasks_todos t ON t.id=r.todo_id AND t.owner_id=r.owner_id WHERE r.owner_id=? AND r.rowid>? AND r.status IN ('claimed','running','uncertain') AND json_extract(t.payload,'$.activeRunId')=r.id ORDER BY r.rowid LIMIT ?",
  );
  expect(recovery).toContain("personal_tasks_runs_recovery");
  expect(recovery).not.toContain("TEMP B-TREE");
});
