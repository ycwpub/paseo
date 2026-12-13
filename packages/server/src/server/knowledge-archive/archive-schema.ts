import type { SchemaModule } from "../database/index.js";

export const knowledgeArchiveSchema: SchemaModule = {
  name: "knowledge_archive",
  migrations: [
    {
      up(sql) {
        sql.exec(`
        CREATE TABLE knowledge_archive_sources (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, scope_type TEXT NOT NULL,
          scope_id TEXT NOT NULL, payload TEXT NOT NULL
        );
        CREATE INDEX knowledge_archive_sources_scope ON knowledge_archive_sources(owner_id, scope_type, scope_id);
        CREATE TABLE knowledge_archive_records (
          source_id TEXT NOT NULL REFERENCES knowledge_archive_sources(id),
          entry_id TEXT NOT NULL, revision INTEGER NOT NULL, version INTEGER NOT NULL,
          artifact TEXT NOT NULL UNIQUE, payload TEXT NOT NULL,
          PRIMARY KEY(source_id, entry_id)
        );
        CREATE TABLE knowledge_archive_versions (
          source_id TEXT NOT NULL, entry_id TEXT NOT NULL, revision INTEGER NOT NULL,
          artifact TEXT NOT NULL UNIQUE, payload TEXT NOT NULL,
          PRIMARY KEY(source_id, entry_id, revision)
        );
        CREATE TABLE knowledge_archive_receipts (
          source_id TEXT NOT NULL, cursor TEXT NOT NULL, digest TEXT NOT NULL,
          PRIMARY KEY(source_id, cursor)
        );
      `);
      },
    },
    {
      up(sql) {
        sql.exec(`
          CREATE TABLE knowledge_archive_entities (
            source_id TEXT NOT NULL, entry_id TEXT NOT NULL, kind TEXT NOT NULL,
            entity_id TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL,
            PRIMARY KEY(source_id, entry_id, kind, entity_id)
          );
          CREATE INDEX knowledge_archive_entities_lookup ON knowledge_archive_entities(kind, entity_id, source_id, entry_id);
          CREATE TABLE knowledge_archive_aliases (
            source_id TEXT NOT NULL, entry_id TEXT NOT NULL, kind TEXT NOT NULL,
            entity_id TEXT NOT NULL, alias TEXT NOT NULL,
            PRIMARY KEY(source_id, entry_id, kind, entity_id, alias)
          );
          CREATE INDEX knowledge_archive_aliases_lookup ON knowledge_archive_aliases(alias, kind, entity_id);
          CREATE TABLE knowledge_archive_points (
            source_id TEXT NOT NULL, entry_id TEXT NOT NULL, topic_id TEXT NOT NULL,
            point_id TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL,
            PRIMARY KEY(source_id, entry_id, topic_id, point_id)
          );
          CREATE INDEX knowledge_archive_points_topic ON knowledge_archive_points(topic_id, source_id, entry_id);
          CREATE VIRTUAL TABLE knowledge_archive_search USING fts5(
            fulltext, summary, fulltext_text UNINDEXED, summary_text UNINDEXED,
            source_id UNINDEXED, entry_id UNINDEXED
          );
          CREATE TABLE knowledge_archive_cleanup (artifact TEXT PRIMARY KEY);
        `);
      },
    },
    {
      up(sql) {
        sql.exec(`
          CREATE TABLE knowledge_archive_learning (
            id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, source_id TEXT NOT NULL,
            review_id TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL,
            plan TEXT, receipt TEXT, UNIQUE(owner_id, review_id)
          );
          CREATE INDEX knowledge_archive_learning_source ON knowledge_archive_learning(source_id, id);
          CREATE TABLE knowledge_archive_learning_audit (
            sequence INTEGER PRIMARY KEY AUTOINCREMENT, proposal_id TEXT NOT NULL,
            actor_id TEXT NOT NULL, action TEXT NOT NULL, timestamp TEXT NOT NULL,
            payload_hash TEXT NOT NULL, reason_hash TEXT
          );
        `);
      },
    },
  ],
};
