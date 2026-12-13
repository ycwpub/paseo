import { afterEach, expect, test } from "vitest";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { knowledgeArchiveSchema } from "./archive-schema.js";
import { digest, publishArtifact } from "./archive-artifacts.js";
import { replaceContributions } from "./archive-index.js";
import { KnowledgeArchiveService } from "./archive-service.js";
import { access, fixture, ingestion } from "./test-support.js";

const homes: string[] = [];
const databases: DaemonDatabase[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) db.close();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
async function setup() {
  const f = await fixture();
  homes.push(f.home);
  databases.push(f.database);
  return f;
}
function artifact(f: Awaited<ReturnType<typeof setup>>) {
  return f.database.read((sql) =>
    sql.get<{ artifact: string }>(
      "SELECT artifact FROM knowledge_archive_records WHERE source_id = ?",
      "source-1",
    ),
  )!.artifact;
}

test("replay seals content and stale cursors cannot update a record", async () => {
  const f = await setup();
  await f.service.ingest(access, ingestion);
  await expect(
    f.service.ingest(access, {
      ...ingestion,
      entry: { ...ingestion.entry, body: "changed" },
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    f.service.ingest(access, {
      ...ingestion,
      cursor: "c2",
      entry: { ...ingestion.entry, version: 2 },
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(
    (
      await f.service.read(access, {
        sourceId: "source-1",
        entryId: "message-1",
      })
    ).revision,
  ).toBe(1);
  expect(f.service.getSource(access, "source-1").cursor).toBe("c1");
});

test("knowledge pagination does not skip colliding colon-delimited identifiers", async () => {
  const f = await setup();
  await f.service.ingest(access, {
    ...ingestion,
    entry: {
      ...ingestion.entry,
      points: [
        { topicId: "a:b", id: "c", kind: "fact", text: "First" },
        { topicId: "a", id: "b:c", kind: "fact", text: "Second" },
      ],
    },
  });
  const first = f.service.catalog.listKnowledge(access, { limit: 1 });
  const second = f.service.catalog.listKnowledge(access, {
    limit: 1,
    after: first.next!,
  });
  expect([...first.items, ...second.items]).toHaveLength(2);
});

test("changed attachment bytes during publication do not advance the cursor", async () => {
  const f = await setup();
  const file = path.join(f.home, "input.txt");
  await writeFile(file, "sealed bytes");
  const service = new KnowledgeArchiveService({
    database: f.database,
    root: f.root,
    fault: async (phase) => {
      if (phase === "body-written") await writeFile(file, "changed bytes");
    },
  });
  await expect(
    service.ingest(access, {
      ...ingestion,
      attachments: [{ name: "note", path: file }],
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(service.getSource(access, "source-1").cursor).toBeNull();
});

test("corrections preserve attachments and refuse corrupted source bytes", async () => {
  const f = await setup();
  const file = path.join(f.home, "input.txt");
  await writeFile(file, "original bytes");
  await f.service.ingest(access, {
    ...ingestion,
    attachments: [{ name: "note", path: file }],
  });
  const correction = {
    sourceId: "source-1",
    entryId: "message-1",
    expectedRevision: 1,
    entry: { ...ingestion.entry, body: "Human correction" },
    locked: true,
  };
  await f.service.correct(access, correction);
  expect(
    await f.service.readAttachment(access, {
      sourceId: "source-1",
      entryId: "message-1",
      name: "note",
    }),
  ).toEqual(Buffer.from("original bytes"));
  await writeFile(path.join(f.root, "objects", artifact(f), "attachment-0"), "corruption");
  await expect(
    f.service.correct(access, { ...correction, expectedRevision: 2 }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(f.service.catalog.listRecords(access).items[0]?.revision).toBe(2);
});

test("body reads detect corruption against the immutable manifest", async () => {
  const f = await setup();
  await f.service.ingest(access, ingestion);
  await writeFile(path.join(f.root, "objects", artifact(f), "body.txt"), "corrupt");
  await expect(
    f.service.read(access, { sourceId: "source-1", entryId: "message-1" }),
  ).rejects.toMatchObject({ code: "conflict" });
});

test("publication retries refuse a corrupted existing object until orphan recovery", async () => {
  const f = await setup();
  const failing = new KnowledgeArchiveService({
    database: f.database,
    root: f.root,
    fault: (phase) => {
      if (phase === "before-commit") throw new Error("interrupted");
    },
  });
  await expect(failing.ingest(access, ingestion)).rejects.toThrow("interrupted");
  const { readdir } = await import("node:fs/promises");
  const objects = await readdir(path.join(f.root, "objects"));
  await writeFile(path.join(f.root, "objects", objects[0]!, "body.txt"), "corrupt");
  await expect(f.service.ingest(access, ingestion)).rejects.toMatchObject({
    code: "conflict",
  });
  expect(f.service.getSource(access, "source-1").cursor).toBeNull();
  await f.service.recover();
  await f.service.ingest(access, ingestion);
  expect(
    (
      await f.service.read(access, {
        sourceId: "source-1",
        entryId: "message-1",
      })
    ).body,
  ).toBe(ingestion.entry.body);
});

test.each(["corrupt", "missing"])(
  "rebuild validates every manifest before changing its page: %s",
  async (failure) => {
    const f = await setup();
    await f.service.ingest(access, ingestion);
    await f.service.ingest(access, {
      ...ingestion,
      expectedCursor: "c1",
      cursor: "c2",
      entry: { ...ingestion.entry, id: "message-2" },
    });
    f.database.write((sql) => sql.run("DELETE FROM knowledge_archive_search"));
    const row = f.database.read((sql) =>
      sql.get<{ artifact: string }>(
        "SELECT artifact FROM knowledge_archive_records WHERE entry_id = 'message-2'",
      ),
    )!;
    const manifest = path.join(f.root, "objects", row.artifact, "manifest.json");
    if (failure === "corrupt") await writeFile(manifest, "{}");
    else await rm(manifest);
    await expect(f.service.catalog.rebuildSearchIndex(access)).rejects.toThrow();
    expect(f.database.read((sql) => sql.all("SELECT * FROM knowledge_archive_search"))).toEqual([]);
  },
);

test("rebuild restores legacy derived catalog rows as well as search", async () => {
  const f = await setup();
  await f.service.ingest(access, {
    ...ingestion,
    entry: {
      ...ingestion.entry,
      entities: [{ kind: "person", id: "person", name: "Alice", aliases: ["AL"] }],
      points: [{ topicId: "topic", id: "fact", kind: "fact", text: "Known" }],
    },
  });
  for (const table of [
    "knowledge_archive_search",
    "knowledge_archive_entities",
    "knowledge_archive_aliases",
    "knowledge_archive_points",
  ])
    f.database.write((sql) => sql.run(`DELETE FROM ${table}`));
  await f.service.catalog.rebuildSearchIndex(access);
  expect(f.service.catalog.listEntities(access, { alias: "al" }).items).toHaveLength(1);
  expect(f.service.catalog.listKnowledge(access).items).toHaveLength(1);
});

test("source listings retain disabled and forgotten tombstones within authorized scopes", async () => {
  const f = await setup();
  await f.service.registerSource({
    id: "hidden",
    ownerId: "owner",
    scope: { type: "assistant", id: "hidden" },
    enabled: true,
  });
  await f.service.registerSource({
    id: "foreign",
    ownerId: "other",
    scope: { type: "owner" },
    enabled: true,
  });
  await f.service.setSourceEnabled(access, {
    sourceId: "source-1",
    expectedRevision: 1,
    enabled: false,
  });
  expect(f.service.catalog.listSources(access).items.map((s) => s.id)).toEqual(["source-1"]);
  await f.service.forgetSource(access, "source-1");
  expect(f.service.catalog.listSources(access).items[0]?.forgotten).toBe(true);
  expect(
    f.service.catalog.listSources({ ...access, ownerId: "other" }).items.map((s) => s.id),
  ).toEqual(["foreign"]);
  expect(await readFile(path.join(f.home, "state.sqlite"))).not.toHaveLength(0);
});

test("original SQLite migration upgrades without losing canonical records or cursors", async () => {
  const f = await setup();
  const file = path.join(f.home, "legacy.sqlite");
  const legacy = openDaemonDatabase({
    path: file,
    logger: pino({ level: "silent" }),
    modules: [
      {
        ...knowledgeArchiveSchema,
        migrations: knowledgeArchiveSchema.migrations.slice(0, 1),
      },
    ],
  });
  const source = {
    id: "legacy",
    ownerId: "owner",
    scope: { type: "owner" },
    enabled: true,
    cursor: "old-cursor",
    revision: 2,
    forgotten: false,
  };
  const published = await publishArtifact({
    root: f.root,
    fault: () => {},
    attachments: [],
    record: {
      ...ingestion.entry,
      sourceId: "legacy",
      revision: 1,
      locked: false,
      attachments: [],
      entities: [{ kind: "person", id: "p", name: "Alice", aliases: ["AL"] }],
    },
  });
  legacy.write((sql) => {
    sql.run(
      "INSERT INTO knowledge_archive_sources VALUES (?, ?, ?, ?, ?)",
      source.id,
      source.ownerId,
      "owner",
      "",
      JSON.stringify(source),
    );
    const payload = JSON.stringify({ ...published.record, body: "" });
    sql.run(
      "INSERT INTO knowledge_archive_records VALUES (?, ?, ?, ?, ?, ?)",
      "legacy",
      "message-1",
      1,
      1,
      published.artifact,
      payload,
    );
    sql.run(
      "INSERT INTO knowledge_archive_versions VALUES (?, ?, ?, ?, ?)",
      "legacy",
      "message-1",
      1,
      published.artifact,
      payload,
    );
  });
  legacy.close();
  const upgraded = openDaemonDatabase({
    path: file,
    logger: pino({ level: "silent" }),
    modules: [knowledgeArchiveSchema],
  });
  databases.push(upgraded);
  const service = new KnowledgeArchiveService({
    database: upgraded,
    root: f.root,
  });
  expect(service.getSource(access, "legacy").cursor).toBe("old-cursor");
  await service.catalog.rebuildSearchIndex(access);
  expect(service.catalog.listEntities(access, { alias: "al" }).items[0]?.id).toBe("p");
  expect(service.catalog.search(access, { query: "Original" }).items).toHaveLength(1);
});

test("search examines at most 200 scoped candidates and continues after false-positive pages", async () => {
  const f = await setup();
  f.database.write((sql) => {
    for (let i = 0; i < 205; i++) {
      const record = {
        ...ingestion.entry,
        sourceId: "source-1",
        id: `entry-${String(i).padStart(3, "0")}`,
        revision: 1,
        locked: false,
        attachments: [],
        body: i < 200 ? "ab bb ba" : "abba",
      };
      sql.run(
        "INSERT INTO knowledge_archive_records VALUES (?, ?, ?, ?, ?, ?)",
        record.sourceId,
        record.id,
        1,
        1,
        digest(record.id),
        JSON.stringify({ ...record, body: "" }),
      );
      replaceContributions(sql, record);
    }
  });
  const first = f.service.catalog.search(access, { query: "abba" });
  expect(first.scanned).toBe(200);
  expect(first.items).toEqual([]);
  expect(first.next).not.toBeNull();
  const second = f.service.catalog.search(access, {
    query: "abba",
    after: first.next!,
  });
  expect(second.scanned).toBe(5);
  expect(second.items).toHaveLength(5);
  expect(second.next).toBeNull();
  expect(f.service.catalog.search({ ...access, ownerId: "other" }, { query: "abba" }).scanned).toBe(
    0,
  );
});
