import type { SchemaModule } from "../database/index.js";

export const deviceToolsSchema: SchemaModule = {
  name: "device_tools",
  migrations: [
    {
      up(sql) {
        sql.exec(`
      CREATE TABLE device_tools_devices (
        device_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, registration TEXT NOT NULL,
        revision INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0,
        is_primary INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX device_tools_one_primary ON device_tools_devices(owner_id) WHERE is_primary = 1;
      CREATE TABLE device_tools_requests (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL,
        request_id TEXT NOT NULL, device_id TEXT NOT NULL REFERENCES device_tools_devices(device_id),
        state TEXT NOT NULL CHECK(state IN ('pending','confirmed','executing','succeeded','failed','unknown','expired')),
        deadline INTEGER NOT NULL, is_write INTEGER NOT NULL, request TEXT NOT NULL, original TEXT NOT NULL,
        UNIQUE(owner_id, request_id)
      );
      CREATE INDEX device_tools_queue ON device_tools_requests(owner_id, device_id, state, sequence);
      CREATE TABLE device_tools_results (
        result_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, device_id TEXT NOT NULL,
        request_id TEXT NOT NULL, revision INTEGER NOT NULL, claim_id TEXT NOT NULL, receipt TEXT NOT NULL
      );
      CREATE UNIQUE INDEX device_tools_final_receipt ON device_tools_results(owner_id, request_id, revision, claim_id)
        WHERE json_extract(receipt, '$.status') != 'unknown';
    `);
      },
    },
    {
      up(sql) {
        sql.exec(`
      ALTER TABLE device_tools_devices ADD COLUMN connection_id TEXT;
      ALTER TABLE device_tools_devices ADD COLUMN advertised TEXT NOT NULL DEFAULT '[]';
      UPDATE device_tools_devices SET advertised = json_extract(registration, '$.capabilities');
    `);
      },
    },
    {
      up(sql) {
        sql.exec(`
      CREATE INDEX device_tools_active_sequence ON device_tools_requests(sequence)
        WHERE state IN ('pending','confirmed','executing');
      CREATE INDEX device_tools_active_owner ON device_tools_requests(owner_id, sequence)
        WHERE state IN ('pending','confirmed','executing');
      CREATE INDEX device_tools_active_device ON device_tools_requests(owner_id, device_id, sequence)
        WHERE state IN ('pending','confirmed','executing');
      CREATE INDEX device_tools_active_writes ON device_tools_requests(owner_id, device_id, sequence)
        WHERE is_write = 1 AND state IN ('pending','confirmed','executing','unknown');
      CREATE INDEX device_tools_result_tuple ON device_tools_results(owner_id, device_id, request_id, revision, claim_id);
      CREATE INDEX device_tools_connected ON device_tools_devices(device_id) WHERE connection_id IS NOT NULL;
    `);
      },
    },
  ],
};
