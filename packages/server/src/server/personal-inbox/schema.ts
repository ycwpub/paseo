import type { SchemaModule } from "../database/index.js";

export const personalInboxSchema: SchemaModule = {
  name: "personal_inbox",
  migrations: [
    {
      up(sql) {
        sql.exec(`
      CREATE TABLE personal_inbox_items (
        owner TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY (owner, scope, key)
      );
      CREATE TABLE personal_inbox_versions (
        owner TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, version TEXT NOT NULL,
        data TEXT NOT NULL, PRIMARY KEY (owner, scope, key, version)
      );
      CREATE TABLE personal_inbox_cursors (
        owner TEXT NOT NULL, scope TEXT NOT NULL, kind TEXT NOT NULL, account TEXT NOT NULL,
        cursor TEXT NOT NULL, PRIMARY KEY (owner, scope, kind, account)
      );
      CREATE TABLE personal_inbox_journal (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, scope TEXT NOT NULL,
        action_id TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL,
        UNIQUE(owner, scope, action_id)
      );
      CREATE TABLE personal_inbox_settings (
        owner TEXT NOT NULL, scope TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(owner, scope)
      );
    `);
      },
    },
    {
      up(sql) {
        sql.exec(`
      CREATE TABLE personal_inbox_todo_links (
        owner TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, todo_id TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(owner,scope,key)
      );
      CREATE INDEX personal_inbox_todo_reverse ON personal_inbox_todo_links(owner,scope,todo_id);
      CREATE TABLE personal_inbox_external_operations (
        owner TEXT NOT NULL, scope TEXT NOT NULL, action_id TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(owner,scope,action_id)
      );
      CREATE INDEX personal_inbox_external_source ON personal_inbox_external_operations(owner,scope,key);
    `);
      },
    },
    {
      up(sql) {
        sql.exec(`
      CREATE TABLE personal_inbox_followups (
        owner TEXT NOT NULL, scope TEXT NOT NULL, followup_id TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(owner,scope,followup_id)
      );
      CREATE INDEX personal_inbox_followups_source ON personal_inbox_followups(owner,scope,key);
    `);
      },
    },
  ],
};
