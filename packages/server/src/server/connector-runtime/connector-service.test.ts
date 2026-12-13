import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, test } from "vitest";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { createConnectorInbox } from "./guarded-inbox.js";
import { personalInboxSchema } from "../personal-inbox/schema.js";
import { ConnectorService, type ConnectorAdapter } from "./connector-service.js";

const databases: DaemonDatabase[] = [];
const directories: string[] = [];
afterEach(() => {
  databases.splice(0).forEach((database) => database.close());
  directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true }));
});
function inbox() {
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-connector-"));
  directories.push(directory);
  const database = openDaemonDatabase({
    path: path.join(directory, "paseo.db"),
    modules: [personalInboxSchema],
    logger: pino({ level: "silent" }),
  });
  databases.push(database);
  return createConnectorInbox({ database, now: () => 1 });
}

test("pulls source pages into real Inbox storage and resumes from its committed cursor", async () => {
  const store = inbox();
  const cursors: (string | null)[] = [];
  const adapter: ConnectorAdapter = {
    id: "mailbox",
    kind: "test",
    account: "account",
    async readPage({ cursor }) {
      cursors.push(cursor);
      return {
        cursor: "1",
        hasMore: false,
        events: [
          {
            source: { kind: "test", account: "account", item: "message" },
            version: "v1",
            changedAt: 1,
            sourceUrl: "https://example.com/message",
            body: "需要处理",
            attachments: [],
          },
        ],
      };
    },
  };
  const runtime = new ConnectorService({ inbox: store, authorize: () => true });
  runtime.register({ ownerId: "owner", scopeId: "personal", adapter });
  const result = await runtime.sync({
    ownerId: "owner",
    scopeId: "personal",
    connectorId: "mailbox",
  });
  expect(result).toEqual({ pages: 1, ingested: 1, replayed: 0, hasMore: false });
  expect(store.list({ ownerId: "owner", scopeId: "personal" })).toHaveLength(1);
  await runtime.sync({ ownerId: "owner", scopeId: "personal", connectorId: "mailbox" });
  expect(cursors).toEqual([null, "1"]);
  expect(store.list({ ownerId: "other", scopeId: "personal" })).toEqual([]);
  await expect(
    runtime.sync({ ownerId: "other", scopeId: "personal", connectorId: "mailbox" }),
  ).rejects.toThrow("Connector not found");
});

test("a failed or revoked source cannot advance the source cursor", async () => {
  const store = inbox();
  let allowed = true;
  const runtime = new ConnectorService({ inbox: store, authorize: () => allowed });
  runtime.register({
    ownerId: "owner",
    scopeId: "personal",
    adapter: {
      id: "bad",
      kind: "test",
      account: "account",
      async readPage() {
        allowed = false;
        return { cursor: "unsafe", hasMore: false, events: [] };
      },
    },
  });
  await expect(
    runtime.sync({ ownerId: "owner", scopeId: "personal", connectorId: "bad" }),
  ).rejects.toThrow("Source access was revoked");
  expect(
    store.getCursor({ ownerId: "owner", scopeId: "personal", kind: "test", account: "account" }),
  ).toBeNull();
});
