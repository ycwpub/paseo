import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import pino from "pino";
import { afterEach, expect, test } from "vitest";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { personalInboxSchema } from "../personal-inbox/schema.js";
import { createConnectorInbox } from "./guarded-inbox.js";
import { connectorRuntimeSchema } from "./schema.js";
import { ConfiguredConnectorRegistry } from "./configured-sources.js";
import { createGitHubConnector } from "./github-connector.js";
import { createOriginalsConnector } from "./originals-connector.js";
import { BrowserCaptureService, createConnectorHttpRouter } from "./browser-http.js";
import express from "express";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createConnectorFactories } from "./factories.js";
import { createConnectorApi } from "./api.js";

const dbs: DaemonDatabase[] = [],
  dirs: string[] = [],
  servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  dbs.splice(0).forEach((db) => db.close());
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});
function storage(file?: string) {
  if (!file) {
    const dir = mkdtempSync(path.join(tmpdir(), "paseo-sources-"));
    dirs.push(dir);
    file = path.join(dir, "db.sqlite");
  }
  const db = openDaemonDatabase({
    path: file,
    modules: [personalInboxSchema, connectorRuntimeSchema],
    logger: pino({ level: "silent" }),
  });
  dbs.push(db);
  return { db, file, inbox: createConnectorInbox({ database: db, now: () => 10 }) };
}
async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
const context = { ownerId: "owner", scopeId: "personal" };

test("configured opt-in survives SQLite reopen and revocation fences an in-flight page", async () => {
  let store = storage();
  let release: (() => void) | undefined;
  let reads = 0;
  const factories = {
    github: async (source: { connectorId: string; account: string }) => ({
      id: source.connectorId,
      kind: "github",
      account: source.account,
      async readPage() {
        reads++;
        if (release)
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        return { events: [], cursor: "1", hasMore: false };
      },
    }),
  };
  let registry = new ConfiguredConnectorRegistry({ ...store, factories, authorize: () => true });
  await registry.configure({
    ...context,
    connectorId: "gh",
    kind: "github",
    account: "octocat",
    credentialRef: "secret",
    settings: {},
    enabled: false,
  });
  await expect(registry.sync({ ...context, connectorId: "gh" })).rejects.toThrow(
    /disabled|revoked/,
  );
  expect(reads).toBe(0);
  await registry.configure({ ...registry.list(context)[0]!, enabled: true });
  await registry.sync({ ...context, connectorId: "gh" });
  registry.stop();
  store.db.close();
  dbs.splice(dbs.indexOf(store.db), 1);
  store = storage(store.file);
  registry = new ConfiguredConnectorRegistry({ ...store, factories, authorize: () => true });
  await registry.restore();
  expect(registry.list(context)[0]?.enabled).toBe(true);
  release = () => {};
  const running = registry.sync({ ...context, connectorId: "gh" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  registry.revoke({ ...context, connectorId: "gh" });
  release!();
  await expect(running).rejects.toThrow();
  expect(store.inbox.getCursor({ ...context, kind: "github", account: "octocat" })).toBe("1");
  registry.stop();
});

test("GitHub reads real REST pages and originals, retaining provider errors and cursors", async () => {
  const requests: string[] = [];
  const baseUrl = await listen(
    createServer((req, res) => {
      requests.push(req.url!);
      expect(req.headers.authorization).toBe("Bearer local-token");
      res.setHeader("Content-Type", "application/json");
      if (req.url?.startsWith("/notifications"))
        res.end(
          JSON.stringify([
            {
              id: "1",
              updated_at: "2026-12-12T00:00:00Z",
              reason: "mention",
              subject: { title: "Review", type: "Issue", url: `${baseUrl}/repos/a/b/issues/7` },
              repository: { full_name: "a/b" },
            },
          ]),
        );
      else if (req.url?.includes("/comments")) res.end("[]");
      else
        res.end(
          JSON.stringify({
            id: 7,
            body: "original issue body",
            html_url: "https://github.com/a/b/issues/7",
          }),
        );
    }),
  );
  const adapter = createGitHubConnector({
    id: "gh",
    account: "octocat",
    token: "local-token",
    baseUrl,
  });
  const store = storage();
  const registry = new ConfiguredConnectorRegistry({
    ...store,
    factories: { github: async () => adapter },
    authorize: () => true,
  });
  await registry.configure({
    ...context,
    connectorId: "gh",
    kind: "github",
    account: "octocat",
    credentialRef: "ref",
    settings: {},
    enabled: true,
  });
  expect((await registry.sync({ ...context, connectorId: "gh" })).ingested).toBe(1);
  expect(store.inbox.list(context)[0]?.body).toContain("original issue body");
  expect(requests).toHaveLength(3);
  expect(requests[2]).toContain("/comments");
  registry.stop();
});

test.each(["lark", "wecom"] as const)(
  "%s originals adapter preserves source identifiers and raw originals",
  async (kind) => {
    const raw = { message_id: "m1", content: { text: "original" }, sender: { id: "user" } };
    const adapter = createOriginalsConnector({
      id: kind,
      kind,
      account: "account",
      port: {
        async readOriginals() {
          return {
            cursor: "event-1",
            hasMore: false,
            originals: [
              {
                id: "m1",
                version: "v1",
                changedAt: 1,
                body: "original",
                sourceUrl: `${kind}://message/m1`,
                raw,
                sender: "user",
                threadId: "chat",
              },
            ],
          };
        },
      },
    });
    const page = await adapter.readPage({ cursor: null, limit: 10 });
    expect(page.events[0]?.raw).toEqual(raw);
    expect(page.events[0]?.provenance?.threadId).toBe("chat");
    expect(page.events[0]?.source).toEqual({ kind, account: "account", item: "m1" });
  },
);

test("local authenticated HTTP capture returns only committed durable receipts and rejects identity spoofing", async () => {
  const store = storage();
  const service = new BrowserCaptureService({ ...store, authorize: () => true, now: () => 10 });
  const app = express();
  app.use(
    createConnectorHttpRouter({
      captures: service,
      authenticate: (req) => (req.headers.authorization === "Bearer parent-token" ? context : null),
      allowedOrigins: ["chrome-extension://test"],
      isAuthorized: () => true,
    }),
  );
  const url = await listen(createServer(app));
  const batch = {
    batchId: "batch-1",
    drafts: [
      {
        id: "draft-1",
        url: "https://example.com/page",
        title: "Page",
        quote: "selected",
        note: "review",
        createdAt: 1,
      },
    ],
  };
  const headers = {
    authorization: "Bearer parent-token",
    "content-type": "application/json",
    origin: "chrome-extension://test",
  };
  expect(
    (
      await fetch(`${url}/api/connector-runtime/browser/batches`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(batch),
      })
    ).status,
  ).toBe(401);
  const send = () =>
    fetch(`${url}/api/connector-runtime/browser/batches`, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...batch, ownerId: "attacker" }),
    });
  const first = await send();
  expect(first.status).toBe(200);
  const receipt = await first.json();
  expect(receipt.status).toBe("committed");
  expect(await (await send()).json()).toEqual(receipt);
  expect(store.inbox.list(context)).toHaveLength(1);
  expect(store.inbox.list({ ...context, ownerId: "attacker" })).toEqual([]);
  const second = new BrowserCaptureService({ ...store, authorize: () => true, now: () => 20 });
  expect(await second.submit(context, batch)).toEqual(receipt);
  expect(
    (
      await fetch(`${url}/api/connector-runtime/browser/batches`, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...batch, drafts: Array(21).fill(batch.drafts[0]) }),
      })
    ).status,
  ).toBe(400);
});

test("revocation during classification rolls back browser items and cursor", async () => {
  const store = storage();
  let allowed = true;
  const inbox = createConnectorInbox({
    database: store.db,
    now: () => 10,
    classifier: async () => {
      allowed = false;
      return { tier: "fyi", reason: "test" };
    },
  });
  const captures = new BrowserCaptureService({
    ...store,
    inbox,
    authorize: () => allowed,
    now: () => 10,
  });
  await expect(
    captures.submit(context, {
      batchId: "revoked",
      drafts: [
        { id: "d", url: "https://example.com/", title: "T", quote: "Q", note: "N", createdAt: 1 },
      ],
    }),
  ).rejects.toThrow(/revoked/);
  expect(inbox.list(context)).toEqual([]);
  expect(inbox.getCursor({ ...context, kind: "browser", account: "paired-browser" })).toBeNull();
});

test("stopping the registry fences a factory still resolving", async () => {
  const store = storage();
  let release!: () => void;
  let closed = false;
  const registry = new ConfiguredConnectorRegistry({
    ...store,
    authorize: () => true,
    factories: {
      github: async (source) => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return {
          id: source.connectorId,
          kind: source.kind,
          account: source.account,
          readPage: async () => ({ cursor: "1", events: [], hasMore: false }),
          close() {
            closed = true;
          },
        };
      },
    },
  });
  const running = registry.configure({
    ...context,
    connectorId: "pending",
    kind: "github",
    account: "a",
    settings: {},
    enabled: true,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  registry.stop();
  release();
  await expect(running).rejects.toThrow(/stopped|revoked/);
  expect(closed).toBe(true);
});

test("configured source, Inbox cursor and browser receipt survive separate Node processes", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-source-process-"));
  dirs.push(directory);
  const url = await listen(
    createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url?.startsWith("/notifications"))
        res.end(
          JSON.stringify([
            {
              id: "1",
              updated_at: "2026-12-12T00:00:00Z",
              reason: "mention",
              subject: { title: "Process source", type: "Issue", url: null },
              repository: { full_name: "a/b" },
            },
          ]),
        );
      else {
        res.statusCode = 404;
        res.end("{}");
      }
    }),
  );
  const run = async (mode: string) => {
    const result = await promisify(execFile)(process.execPath, [
      "--import",
      "tsx",
      fileURLToPath(new URL("./process-fixture.ts", import.meta.url)),
      path.join(directory, "db"),
      mode,
      url,
    ]);
    return JSON.parse(result.stdout);
  };
  const first = await run("init"),
    second = await run("resume"),
    third = await run("revoke"),
    fourth = await run("resume");
  expect(first.sync.ingested).toBe(1);
  expect(second.sync.replayed).toBe(1);
  expect(second.receipt).toEqual(first.receipt);
  expect(second.items).toHaveLength(2);
  expect(third.sources[0].enabled).toBe(false);
  expect(fourth.error).toMatch(/disabled|revoked/);
  expect(fourth.items).toHaveLength(2);
});

test("parent API overrides payload identity; factories reject missing credentials rather than simulating a source", async () => {
  const store = storage();
  const registry = new ConfiguredConnectorRegistry({
    ...store,
    factories: createConnectorFactories({}),
    authorize: (identity) => identity.ownerId === context.ownerId,
  });
  const api = createConnectorApi({
    sources: registry,
    captures: new BrowserCaptureService({ ...store, authorize: () => true, now: () => 10 }),
  });
  const source = await api.configure(
    {
      ...context,
      ownerId: "attacker",
      connectorId: "gh",
      kind: "github",
      account: "a",
      settings: {},
      enabled: false,
    },
    context,
  );
  expect(source.ownerId).toBe(context.ownerId);
  expect(api.list({ ...context, ownerId: "attacker" })).toEqual([]);
  await expect(api.configure({ ...source, enabled: true }, context)).rejects.toThrow(
    /credential resolver/,
  );
  await expect(api.sync({ connectorId: "gh" }, context)).rejects.toThrow(/credential resolver/);
  expect(() => api.sendMail({}, context)).toThrow(/not installed/);
  registry.stop();
});

test("GitHub Link pagination and failures preserve retryable source cursors and never leak bearer to foreign originals", async () => {
  const requests: string[] = [];
  let fail = false,
    foreign = false;
  const baseUrl = await listen(
    createServer((req, res) => {
      requests.push(req.url!);
      res.setHeader("Content-Type", "application/json");
      if (fail) {
        res.statusCode = 429;
        res.setHeader("Retry-After", "60");
        return res.end("{}");
      }
      const page = new URL(req.url!, baseUrl).searchParams.get("page") ?? "1";
      if (page === "1") res.setHeader("Link", `<${baseUrl}/notifications?page=2>; rel="next"`);
      res.end(
        JSON.stringify([
          {
            id: page,
            updated_at: "2026-12-12T00:00:00Z",
            reason: "mention",
            subject: {
              title: "Page",
              type: "Issue",
              url: foreign ? "https://foreign.example/original" : null,
            },
            repository: { full_name: "a/b" },
          },
        ]),
      );
    }),
  );
  const source = createGitHubConnector({ id: "gh", account: "a", token: "test", baseUrl });
  const first = await source.readPage({ cursor: null, limit: 1 }),
    second = await source.readPage({ cursor: first.cursor, limit: 1 });
  expect(first.hasMore).toBe(true);
  expect(second.hasMore).toBe(false);
  expect(second.events[0]?.source.item).toBe("2");
  fail = true;
  await expect(source.readPage({ cursor: second.cursor, limit: 1 })).rejects.toThrow(/429.*60/);
  fail = false;
  foreign = true;
  await expect(source.readPage({ cursor: null, limit: 1 })).rejects.toThrow(/escaped/);
  expect(requests).toHaveLength(4);
});

test("extension queue uses the real authenticated capture router and commits screenshot metadata to SQLite", async () => {
  const store = storage();
  const captures = new BrowserCaptureService({ ...store, authorize: () => true, now: () => 10 });
  const app = express();
  app.use(
    createConnectorHttpRouter({
      captures,
      authenticate: (req) =>
        req.header("authorization") === "Bearer queue-token" ? context : null,
      allowedOrigins: [],
      isAuthorized: () => true,
    }),
  );
  const url = await listen(createServer(app));
  const { CaptureQueue } = await import(
    new URL("../../../../browser-extension/core.js", import.meta.url).href
  );
  let state: unknown;
  const queue = new CaptureQueue({
    get: async () => structuredClone(state),
    set: async (value: unknown) => {
      state = structuredClone(value);
    },
  });
  await queue.pair(url, "queue-token");
  await queue.add({
    id: "screen",
    title: "Screen",
    url: "https://example.com/path?private=1",
    quote: "selected",
    note: "annotated",
    createdAt: 1,
    screenshot: {
      mediaType: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1kAAAAASUVORK5CYII=",
    },
  });
  expect((await queue.flush()).status).toBe("committed");
  expect((await queue.status()).drafts).toHaveLength(0);
  const item = store.inbox.list(context)[0]!;
  expect(item.sourceUrl).toBe("https://example.com/path");
  expect(item.attachments[0]?.mediaType).toBe("image/png");
});

test("parent bearer revocation during HTTP classification prevents any capture commit", async () => {
  const store = storage();
  let credentialValid = true;
  const inbox = createConnectorInbox({
    database: store.db,
    now: () => 1,
    classifier: async () => {
      credentialValid = false;
      return { tier: "fyi", reason: "test" };
    },
  });
  const captures = new BrowserCaptureService({
    ...store,
    inbox,
    authorize: () => true,
    now: () => 1,
  });
  const app = express();
  app.use(
    createConnectorHttpRouter({
      captures,
      authenticate: () => context,
      isAuthorized: () => credentialValid,
      allowedOrigins: [],
    }),
  );
  const url = await listen(createServer(app));
  const response = await fetch(`${url}/api/connector-runtime/browser/batches`, {
    method: "POST",
    headers: {
      authorization: "Bearer revoked-during-classification",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      batchId: "revoked-token",
      drafts: [
        {
          id: "d",
          title: "Test",
          url: "https://example.com/",
          quote: "Test",
          note: "",
          createdAt: 1,
        },
      ],
    }),
  });
  expect(response.status).toBe(403);
  expect(inbox.list(context)).toEqual([]);
});
