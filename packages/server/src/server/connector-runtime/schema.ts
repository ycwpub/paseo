import type { SchemaModule } from "../database/index.js";

export const connectorRuntimeSchema: SchemaModule = {
  name: "connector_runtime",
  migrations: [
    {
      up(sql) {
        sql.exec(`
      CREATE TABLE connector_runtime_sources (
        owner TEXT NOT NULL, scope TEXT NOT NULL, id TEXT NOT NULL,
        kind TEXT NOT NULL, account TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(owner,scope,id), UNIQUE(owner,scope,kind,account)
      );
      CREATE TABLE connector_runtime_browser_receipts (
        owner TEXT NOT NULL, scope TEXT NOT NULL, id TEXT NOT NULL,
        fingerprint TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(owner,scope,id)
      );
      CREATE TABLE connector_runtime_mail_sends (
        owner TEXT NOT NULL, scope TEXT NOT NULL, connector TEXT NOT NULL,
        id TEXT NOT NULL, fingerprint TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(owner,scope,connector,id)
      );
    `);
      },
    },
    {
      up(sql) {
        sql.exec(`CREATE TABLE connector_runtime_mail_artifacts (
          owner TEXT NOT NULL, scope TEXT NOT NULL, connector TEXT NOT NULL, ref TEXT NOT NULL,
          name TEXT NOT NULL, media_type TEXT NOT NULL, size INTEGER NOT NULL, digest TEXT NOT NULL,
          bytes BLOB NOT NULL, PRIMARY KEY(owner,scope,connector,ref)
        )`);
      },
    },
  ],
};
