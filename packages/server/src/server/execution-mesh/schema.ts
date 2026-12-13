import type { SchemaModule } from "../database/index.js";

export const ExecutionMeshSchemaModule: SchemaModule = {
  name: "execution_mesh",
  migrations: [
    {
      up(sql) {
        sql.exec(`
  CREATE TABLE execution_mesh_nodes (id TEXT PRIMARY KEY, document TEXT NOT NULL, draining INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE execution_mesh_pools (id TEXT PRIMARY KEY, document TEXT NOT NULL);
  CREATE TABLE execution_mesh_leases (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, task TEXT NOT NULL, principal TEXT NOT NULL, node TEXT NOT NULL, pool TEXT NOT NULL, cost REAL NOT NULL, expires INTEGER NOT NULL, active INTEGER NOT NULL);
  CREATE UNIQUE INDEX execution_mesh_active_task ON execution_mesh_leases(principal,task) WHERE active=1;
  CREATE INDEX execution_mesh_node_leases ON execution_mesh_leases(node,active,expires);
  CREATE TABLE execution_mesh_sticky (principal TEXT NOT NULL, task TEXT NOT NULL, node TEXT NOT NULL, PRIMARY KEY(principal,task));
  CREATE TABLE execution_mesh_paths (id TEXT PRIMARY KEY, node TEXT NOT NULL, document TEXT NOT NULL);
  CREATE TABLE execution_mesh_selected (node TEXT PRIMARY KEY, path TEXT NOT NULL);
  CREATE TABLE execution_mesh_groups (id TEXT PRIMARY KEY, principal TEXT NOT NULL, center TEXT NOT NULL, term INTEGER NOT NULL);
  CREATE TABLE execution_mesh_peers (group_id TEXT NOT NULL, peer TEXT NOT NULL, pin TEXT NOT NULL, principal TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(group_id,peer));
  CREATE TABLE execution_mesh_mutations (id TEXT PRIMARY KEY, principal TEXT NOT NULL, adapter TEXT NOT NULL, session TEXT NOT NULL, method TEXT NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL, result TEXT, at INTEGER NOT NULL);
  CREATE UNIQUE INDEX execution_mesh_session_mutation ON execution_mesh_mutations(adapter,session) WHERE state='running' AND method IN ('prompt','takeover');
  CREATE UNIQUE INDEX execution_mesh_control_mutation ON execution_mesh_mutations(adapter,session) WHERE state='running' AND method IN ('cancel','approve');
  CREATE TABLE execution_mesh_subscriptions (id TEXT PRIMARY KEY, principal TEXT NOT NULL, recipe TEXT NOT NULL, paused INTEGER NOT NULL, cursor TEXT NOT NULL DEFAULT '', failures INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE execution_mesh_collection (subscription TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, PRIMARY KEY(subscription,id));
  CREATE TABLE execution_mesh_upgrades (id TEXT PRIMARY KEY, node TEXT NOT NULL, principal TEXT NOT NULL, previous TEXT NOT NULL, target TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE UNIQUE INDEX execution_mesh_pending_upgrade ON execution_mesh_upgrades(node) WHERE state IN ('installing','unknown');
  CREATE TABLE execution_mesh_packages (node TEXT NOT NULL, package TEXT NOT NULL, principal TEXT NOT NULL, version TEXT NOT NULL, digest TEXT NOT NULL, lease TEXT NOT NULL, fence INTEGER NOT NULL, state TEXT NOT NULL, PRIMARY KEY(node,package));
`);
      },
    },
    {
      up(sql) {
        sql.exec(`CREATE TABLE execution_mesh_pake (id TEXT PRIMARY KEY, credential TEXT NOT NULL, principal TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT, phase TEXT NOT NULL, expires INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE INDEX execution_mesh_pake_credential ON execution_mesh_pake(credential,at);`);
      },
    },
  ],
};
