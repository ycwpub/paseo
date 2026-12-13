import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";
import { daemonMachineFactories } from "./daemon-machines.js";

test("trusted remote Mac resolver uses real command bytes through RPC, rejects wire paths and revocation", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "persona-machine-"));
  const fixture = path.join(root, "machine.cjs");
  writeFileSync(
    fixture,
    `const r=JSON.parse(Buffer.from(process.argv[2],'base64').toString());
    if(r.method==='connector.search') process.stdout.write(JSON.stringify({hits:[{chat:{id:'imessage-abcdefabcdef',name:'Fixture'},message:{id:'m',at:'2026-12-12T00:00:00Z',kind:'message',text:'original Mac fact'}}]}));
    else if(r.method==='connector.changes') process.stdout.write(JSON.stringify({batches:[{chat:{id:'imessage-abcdefabcdef',name:'Fixture'},messages:[{id:'m',at:'2026-12-12T00:00:00Z',kind:'message',text:'original Mac fact'}]}],next:'1',more:false}));
    else process.exit(2);`,
  );
  let live = true;
  const routes = [
    {
      kind: "remote" as const,
      connectorId: "mac",
      account: "owner-mac",
      credentialRef: "daemon:mac",
      machine: "saved-mac",
      executable: process.execPath,
      sha256: createHash("sha256").update(readFileSync(process.execPath)).digest("hex"),
      args: [fixture],
    },
  ];
  const factories = daemonMachineFactories({ routes, allows: () => live });
  const database = openDaemonDatabase({
    path: path.join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  const runtime = new PersonaParityRuntime({ root, database, connectorFactories: factories });
  const authority = { principalId: "owner", allows: () => true };
  const call = (operation: string, input: Record<string, unknown>, mutate = false) =>
    runtime.dispatch(
      {
        type: mutate ? "persona.mutate.request" : "persona.query.request",
        payload: { requestId: "mac", module: "connector-runtime", operation, input },
      },
      authority,
    );
  const source = {
    connectorId: "mac",
    kind: "imessage" as const,
    account: "owner-mac",
    credentialRef: "daemon:mac",
    settings: { machine: "saved-mac" },
    enabled: true,
  };
  try {
    expect(await call("configure", source, true)).not.toHaveProperty("payload.error");
    expect((await call("sync", { connectorId: "mac" }, true)).payload.result).toMatchObject({
      ingested: 1,
    });
    expect(
      (await call("search", { connectorId: "mac", args: { query: "fact" } })).payload.result,
    ).toMatchObject({ hits: [{ message: { text: "original Mac fact" } }] });
    const stored = runtime.inbox.list({ ownerId: "owner", scopeId: "personal:owner" });
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(process.execPath);
    await expect(
      factories.imessage!({
        ...source,
        ownerId: "owner",
        scopeId: "personal:owner",
        settings: { machine: "other" },
      }),
    ).rejects.toThrow(/binding/);
    await expect(
      factories.imessage!({ ...source, ownerId: "other", scopeId: "personal:other" }),
    ).rejects.toThrow(/binding/);
    live = false;
    expect(await call("search", { connectorId: "mac", args: { query: "fact" } })).toHaveProperty(
      "payload.error",
    );
    live = true;
    const bad = daemonMachineFactories({
      routes: [{ ...routes[0]!, sha256: "a".repeat(64) }],
      allows: () => true,
    });
    const adapter = await bad.imessage!({ ...source, ownerId: "owner", scopeId: "personal:owner" });
    await expect(adapter.search!({ query: "fact" })).rejects.toThrow(/integrity/);
  } finally {
    await runtime.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("local iMessage binding reads an unchanged original database and rejects unbound paths", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "persona-local-machine-"));
  const databasePath = path.join(root, "chat.db");
  const database = new DatabaseSync(databasePath);
  database.exec(`CREATE TABLE message (guid TEXT, text TEXT, attributedBody BLOB, date INTEGER,
    date_edited INTEGER, date_retracted INTEGER, is_from_me INTEGER, handle_id INTEGER,
    associated_message_type INTEGER, thread_originator_guid TEXT);
    CREATE TABLE chat (guid TEXT, display_name TEXT);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    CREATE TABLE handle (id TEXT);
    CREATE TABLE attachment (filename TEXT, mime_type TEXT, transfer_name TEXT, total_bytes INTEGER);
    CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
    INSERT INTO message VALUES ('original', 'local fact', NULL, 1000000000, 0, 0, 0, NULL, 0, NULL);`);
  database.close();
  const before = readFileSync(databasePath);
  let live = true;
  const factory = daemonMachineFactories({
    routes: [
      {
        kind: "local",
        connectorId: "local",
        account: "mac",
        credentialRef: "daemon:local",
        databasePath,
        sqliteBinary: "/usr/bin/sqlite3",
      },
    ],
    allows: () => live,
  });
  const source = {
    connectorId: "local",
    account: "mac",
    credentialRef: "daemon:local",
    kind: "imessage" as const,
    ownerId: "owner",
    scopeId: "personal:owner",
    settings: { databasePath },
    enabled: true,
  };
  try {
    const adapter = await factory.imessage!(source);
    expect((await adapter.readPage({ cursor: null, limit: 10 })).events[0]?.body).toBe(
      "local fact",
    );
    expect(readFileSync(databasePath)).toEqual(before);
    await expect(
      factory.imessage!({ ...source, settings: { databasePath: path.join(root, "other.db") } }),
    ).rejects.toThrow(/binding/);
    live = false;
    await expect(adapter.readPage({ cursor: null, limit: 10 })).rejects.toThrow(/revoked/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
