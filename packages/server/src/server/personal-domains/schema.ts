import type { SchemaModule } from "../database/index.js";

export const personalDomainsSchema: SchemaModule = {
  name: "personal_domains",
  migrations: [
    {
      up(sql) {
        sql.exec(`
    CREATE TABLE pd_directions (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0),
      title TEXT NOT NULL, parent_id TEXT REFERENCES pd_directions(id) ON DELETE RESTRICT,
      manager_id TEXT, archived INTEGER NOT NULL CHECK(archived IN (0,1))
    );
    CREATE INDEX pd_directions_owner ON pd_directions(owner_id, parent_id);
    CREATE TABLE pd_goals (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0),
      direction_id TEXT NOT NULL REFERENCES pd_directions(id) ON DELETE RESTRICT,
      task_id TEXT, agent_id TEXT, title TEXT NOT NULL, manager_id TEXT,
      state TEXT NOT NULL, progress REAL NOT NULL CHECK(progress BETWEEN 0 AND 1), wait_reason TEXT
    );
    CREATE INDEX pd_goals_owner ON pd_goals(owner_id, direction_id);
    CREATE TABLE pd_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL, entity_id TEXT NOT NULL,
      kind TEXT NOT NULL, version INTEGER NOT NULL, at TEXT NOT NULL, from_manager_id TEXT, to_manager_id TEXT
    );
    CREATE INDEX pd_events_owner ON pd_events(owner_id, sequence);
    CREATE TABLE pd_books (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, version INTEGER NOT NULL,
      title TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('factbook','rulebook')), self_write INTEGER NOT NULL
    );
    CREATE INDEX pd_books_owner ON pd_books(owner_id);
    CREATE TABLE pd_facts (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, version INTEGER NOT NULL,
      book_id TEXT NOT NULL REFERENCES pd_books(id) ON DELETE RESTRICT, slot TEXT NOT NULL,
      value TEXT NOT NULL, valid_from TEXT NOT NULL, expires_at TEXT, publisher_id TEXT NOT NULL,
      supersedes_id TEXT REFERENCES pd_facts(id), superseded_by TEXT REFERENCES pd_facts(id) DEFERRABLE INITIALLY DEFERRED, withdrawn INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX pd_facts_slot ON pd_facts(book_id, slot) WHERE superseded_by IS NULL AND withdrawn = 0;
    CREATE INDEX pd_facts_owner ON pd_facts(owner_id, book_id);
    CREATE TABLE pd_rules (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, version INTEGER NOT NULL,
      book_id TEXT NOT NULL REFERENCES pd_books(id) ON DELETE RESTRICT, text TEXT NOT NULL,
      roles TEXT NOT NULL, priority INTEGER NOT NULL, review_at TEXT, expires_at TEXT,
      withdrawn INTEGER NOT NULL, publisher_id TEXT NOT NULL
    );
    CREATE TABLE pd_rule_versions (
      id TEXT NOT NULL, version INTEGER NOT NULL, text TEXT NOT NULL, roles TEXT NOT NULL,
      priority INTEGER NOT NULL, review_at TEXT, expires_at TEXT, withdrawn INTEGER NOT NULL,
      PRIMARY KEY(id, version), FOREIGN KEY(id) REFERENCES pd_rules(id) ON DELETE CASCADE
    );
    CREATE INDEX pd_rules_owner ON pd_rules(owner_id, book_id);
    CREATE TABLE pd_tones (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL,
      instruction TEXT NOT NULL, guardrails TEXT NOT NULL, confirmed INTEGER NOT NULL
    );
    CREATE INDEX pd_tones_owner ON pd_tones(owner_id);
    CREATE TABLE pd_tone_bindings (
      owner_id TEXT NOT NULL, level TEXT NOT NULL, target_id TEXT NOT NULL, version INTEGER NOT NULL,
      card_id TEXT REFERENCES pd_tones(id) ON DELETE RESTRICT, card_version INTEGER,
      PRIMARY KEY(owner_id, level, target_id), CHECK((card_id IS NULL) = (card_version IS NULL))
    );
    CREATE TABLE pd_pages (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, version INTEGER NOT NULL,
      title TEXT NOT NULL, scope_id TEXT NOT NULL, elements TEXT NOT NULL, watch TEXT,
      status TEXT NOT NULL, paused INTEGER NOT NULL, routine_id TEXT
    );
    CREATE INDEX pd_pages_owner ON pd_pages(owner_id, scope_id);
    CREATE TABLE pd_page_versions (
      id TEXT NOT NULL REFERENCES pd_pages(id) ON DELETE CASCADE, version INTEGER NOT NULL,
      title TEXT NOT NULL, elements TEXT NOT NULL, watch TEXT, PRIMARY KEY(id, version)
    );
    CREATE TABLE pd_readings (
      id TEXT PRIMARY KEY, page_id TEXT NOT NULL REFERENCES pd_pages(id) ON DELETE CASCADE,
      key TEXT NOT NULL, value REAL NOT NULL, at TEXT NOT NULL, routine_id TEXT
    );
    CREATE INDEX pd_readings_page ON pd_readings(page_id, at, id);
    CREATE TABLE pd_alert_state (
      page_id TEXT PRIMARY KEY REFERENCES pd_pages(id) ON DELETE CASCADE,
      tripped INTEGER NOT NULL, last_at TEXT, evaluated_at TEXT
    );
    CREATE TABLE pd_alerts (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, page_id TEXT NOT NULL REFERENCES pd_pages(id) ON DELETE CASCADE,
      reading_id TEXT NOT NULL, at TEXT NOT NULL
    );
  `);
      },
    },
    {
      // Older readers would mistake removed rows for explicit-none bindings.
      breaking: true,
      up(sql) {
        sql.exec(`
    ALTER TABLE pd_tone_bindings ADD COLUMN removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0,1));
  `);
      },
    },
  ],
};

export const personalHealthSchema: SchemaModule = {
  name: "personal_health",
  migrations: [
    {
      up(sql) {
        sql.exec(`
    CREATE TABLE ph_grants (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, actor_id TEXT NOT NULL, version INTEGER NOT NULL,
      permissions TEXT NOT NULL, revoked INTEGER NOT NULL
    );
    CREATE INDEX ph_grants_owner ON ph_grants(owner_id);
    CREATE TABLE ph_intakes (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, version INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('water','protein')), amount REAL NOT NULL CHECK(amount > 0),
      unit TEXT NOT NULL, at TEXT NOT NULL, note TEXT NOT NULL
    );
    CREATE INDEX ph_intakes_owner ON ph_intakes(owner_id, at);
    CREATE TABLE ph_workouts (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, version INTEGER NOT NULL,
      activity TEXT NOT NULL, duration_minutes REAL NOT NULL CHECK(duration_minutes > 0), at TEXT NOT NULL, note TEXT NOT NULL
    );
    CREATE INDEX ph_workouts_owner ON ph_workouts(owner_id, at);
    CREATE TABLE ph_profiles (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL UNIQUE, version INTEGER NOT NULL,
      birth_year INTEGER NOT NULL, height_cm REAL NOT NULL, note TEXT NOT NULL
    );
    CREATE TABLE ph_notices (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL, entity_id TEXT NOT NULL,
      kind TEXT NOT NULL, action TEXT NOT NULL, version INTEGER NOT NULL, at TEXT NOT NULL
    );
    CREATE INDEX ph_notices_owner ON ph_notices(owner_id, sequence);
    CREATE TABLE ph_tombstones (
      owner_id TEXT NOT NULL, entity_id TEXT NOT NULL, kind TEXT NOT NULL, version INTEGER NOT NULL,
      at TEXT NOT NULL, PRIMARY KEY(owner_id, entity_id, kind)
    );
  `);
      },
    },
  ],
};
export const personalDomainSchemas = [personalDomainsSchema, personalHealthSchema] as const;
