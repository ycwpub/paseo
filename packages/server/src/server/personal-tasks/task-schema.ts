import type { SchemaModule } from "../database/index.js";

export const personalTaskSchema: SchemaModule = {
  name: "personal_tasks",
  migrations: [
    {
      up(sql) {
        sql.exec(`
          CREATE TABLE personal_tasks_todos (
            id TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL,
            state TEXT NOT NULL,
            revision INTEGER NOT NULL,
            payload TEXT NOT NULL
          );
          CREATE INDEX personal_tasks_todos_owner ON personal_tasks_todos(owner_id, state);
          CREATE TABLE personal_tasks_events (
            sequence INTEGER PRIMARY KEY AUTOINCREMENT,
            owner_id TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            revision INTEGER NOT NULL,
            at TEXT NOT NULL,
            detail TEXT NOT NULL
          );
          CREATE INDEX personal_tasks_events_owner ON personal_tasks_events(owner_id, sequence);
        `);
      },
    },
    {
      up(sql) {
        sql.exec(`
          CREATE TABLE personal_tasks_reminders (
            todo_id TEXT PRIMARY KEY REFERENCES personal_tasks_todos(id),
            owner_id TEXT NOT NULL,
            reminder_at TEXT NOT NULL,
            due_ms INTEGER NOT NULL,
            claimed INTEGER NOT NULL DEFAULT 0
          );
          CREATE INDEX personal_tasks_reminders_due ON personal_tasks_reminders(owner_id, claimed, due_ms);
        `);
      },
    },
    {
      up(sql) {
        sql.exec(`
          CREATE TABLE personal_tasks_dependencies (
            todo_id TEXT NOT NULL REFERENCES personal_tasks_todos(id),
            target_id TEXT NOT NULL REFERENCES personal_tasks_todos(id),
            kind TEXT NOT NULL CHECK(kind IN ('after', 'part_of')),
            PRIMARY KEY(todo_id, target_id, kind), CHECK(todo_id != target_id)
          );
          CREATE INDEX personal_tasks_dependencies_target ON personal_tasks_dependencies(target_id, kind);
        `);
      },
    },
    {
      up(sql) {
        sql.exec(`
          CREATE TABLE personal_tasks_plans (
            id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, payload TEXT NOT NULL
          );
          CREATE INDEX personal_tasks_plans_owner ON personal_tasks_plans(owner_id);
          CREATE TABLE personal_tasks_plan_versions (
            plan_id TEXT NOT NULL REFERENCES personal_tasks_plans(id), version INTEGER NOT NULL,
            payload TEXT NOT NULL, PRIMARY KEY(plan_id, version)
          );
        `);
      },
    },
    {
      up(sql) {
        sql.exec(`
          CREATE TABLE personal_tasks_deadlines (
            todo_id TEXT PRIMARY KEY REFERENCES personal_tasks_todos(id),
            owner_id TEXT NOT NULL, due_at TEXT NOT NULL, due_ms INTEGER NOT NULL,
            claimed INTEGER NOT NULL DEFAULT 0
          );
          CREATE INDEX personal_tasks_deadlines_due ON personal_tasks_deadlines(owner_id, claimed, due_ms);
          CREATE TABLE personal_tasks_runs (
            id TEXT PRIMARY KEY, owner_id TEXT NOT NULL,
            todo_id TEXT NOT NULL REFERENCES personal_tasks_todos(id),
            agent_id TEXT NOT NULL UNIQUE, idempotency_key TEXT NOT NULL,
            status TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(owner_id, idempotency_key)
          );
          CREATE INDEX personal_tasks_runs_owner ON personal_tasks_runs(owner_id, todo_id);
          CREATE TABLE personal_tasks_reviews (
            id TEXT PRIMARY KEY, owner_id TEXT NOT NULL,
            todo_id TEXT NOT NULL REFERENCES personal_tasks_todos(id),
            run_id TEXT NOT NULL REFERENCES personal_tasks_runs(id), payload TEXT NOT NULL
          );
          CREATE INDEX personal_tasks_reviews_owner ON personal_tasks_reviews(owner_id, todo_id);
          INSERT INTO personal_tasks_deadlines(todo_id, owner_id, due_at, due_ms)
            SELECT id, owner_id, json_extract(payload, '$.dueAt'),
              CAST(ROUND((julianday(json_extract(payload, '$.dueAt')) - 2440587.5) * 86400000) AS INTEGER)
            FROM personal_tasks_todos WHERE json_extract(payload, '$.dueAt') IS NOT NULL;
        `);
      },
    },
    {
      up(sql) {
        sql.exec(`
          CREATE TABLE personal_tasks_time_claims (
            todo_id TEXT NOT NULL REFERENCES personal_tasks_todos(id),
            kind TEXT NOT NULL CHECK(kind IN ('deadline', 'reminder')),
            due_ms INTEGER NOT NULL, at TEXT NOT NULL,
            PRIMARY KEY(todo_id, kind, due_ms)
          );
          INSERT INTO personal_tasks_time_claims(todo_id, kind, due_ms, at)
            SELECT todo_id, 'deadline', due_ms, due_at FROM personal_tasks_deadlines WHERE claimed = 1;
          INSERT INTO personal_tasks_time_claims(todo_id, kind, due_ms, at)
            SELECT todo_id, 'reminder', due_ms, reminder_at FROM personal_tasks_reminders WHERE claimed = 1;
        `);
      },
    },
    {
      up(sql) {
        sql.exec(`
          CREATE INDEX personal_tasks_runs_owner_order ON personal_tasks_runs(owner_id);
          CREATE INDEX personal_tasks_runs_recovery ON personal_tasks_runs(owner_id)
            WHERE status IN ('claimed', 'running', 'uncertain');
        `);
      },
    },
  ],
};
