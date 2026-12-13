import type { SchemaModule } from "../database/index.js";

export const personalMediaSchema: SchemaModule = {
  name: "personal_media",
  migrations: [
    {
      up(sql) {
        sql.exec(`
    CREATE TABLE personal_media_entities (
      owner_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL,
      revision INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY(owner_id, kind, id)
    );
    CREATE INDEX personal_media_entity_list ON personal_media_entities(owner_id, kind, deleted, updated_at, id);
    CREATE TABLE personal_media_changes (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL,
      kind TEXT NOT NULL, entity_id TEXT NOT NULL, revision INTEGER NOT NULL,
      deleted INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX personal_media_changes_owner ON personal_media_changes(owner_id, sequence);
    CREATE TABLE personal_media_segments (
      owner_id TEXT NOT NULL, recording_id TEXT NOT NULL, sequence INTEGER NOT NULL,
      payload TEXT NOT NULL, ack TEXT NOT NULL, PRIMARY KEY(owner_id, recording_id, sequence)
    );
    CREATE TABLE personal_media_versions (
      owner_id TEXT NOT NULL, recording_id TEXT NOT NULL, version INTEGER NOT NULL,
      payload TEXT NOT NULL, PRIMARY KEY(owner_id, recording_id, version)
    );
    CREATE TABLE personal_media_receipts (
      owner_id TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
      request TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(owner_id, kind, key)
    );
    CREATE TABLE personal_media_blocks (
      owner_id TEXT NOT NULL, key TEXT NOT NULL, signature TEXT NOT NULL,
      payload TEXT NOT NULL, PRIMARY KEY(owner_id, key)
    );
    CREATE TABLE personal_media_items (
      owner_id TEXT NOT NULL, subscription_id TEXT NOT NULL, id TEXT NOT NULL,
      signature TEXT NOT NULL, payload TEXT NOT NULL, delivery TEXT NOT NULL DEFAULT 'pending',
      PRIMARY KEY(owner_id, subscription_id, id)
    );
    CREATE INDEX personal_media_items_delivery ON personal_media_items(owner_id, subscription_id, delivery);
  `);
      },
    },
    {
      up(sql) {
        sql.exec(`
    CREATE TABLE personal_media_call_attempts (
      owner_id TEXT NOT NULL, call_id TEXT NOT NULL, attempt INTEGER NOT NULL,
      rule_id TEXT NOT NULL, day_key TEXT NOT NULL, attempted_at TEXT NOT NULL,
      PRIMARY KEY(owner_id, call_id, attempt)
    );
    CREATE INDEX personal_media_call_budget ON personal_media_call_attempts(owner_id,rule_id,day_key);
  `);
      },
    },
    {
      up(sql) {
        sql.exec(`
    ALTER TABLE personal_media_call_attempts ADD COLUMN external_id TEXT;
    ALTER TABLE personal_media_call_attempts ADD COLUMN outcome TEXT;
    UPDATE personal_media_call_attempts SET external_id=(
      SELECT json_extract(e.payload,'$.externalId') FROM personal_media_entities e
      WHERE e.owner_id=personal_media_call_attempts.owner_id AND e.kind='call'
      AND e.id=personal_media_call_attempts.call_id
      AND json_extract(e.payload,'$.attempts')=personal_media_call_attempts.attempt
    );
    CREATE TABLE personal_media_call_events (
      owner_id TEXT NOT NULL, call_id TEXT NOT NULL, event_id TEXT NOT NULL,
      request TEXT NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY(owner_id, call_id, event_id)
    );
    CREATE TABLE personal_media_destinations (
      owner_id TEXT NOT NULL, subscription_id TEXT NOT NULL, item_id TEXT NOT NULL,
      signature TEXT NOT NULL, destination TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      receipt_id TEXT,
      PRIMARY KEY(owner_id, subscription_id, item_id, signature, destination)
    );
    CREATE INDEX personal_media_destination_pending ON personal_media_destinations(owner_id,subscription_id,status);
  `);
      },
    },
  ],
};
