import { afterEach, expect, test } from "vitest";
import { readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DaemonDatabase } from "../database/index.js";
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
const enriched = {
  ...ingestion.entry,
  title: "Chinese archive",
  summary: "发布 决策",
  body: "测试流程 保留附件",
  entities: [
    {
      kind: "person" as const,
      id: "p1",
      name: "Alice",
      aliases: ["阿丽", "AL"],
    },
    {
      kind: "chat" as const,
      id: "chat1",
      name: "Review conversation",
      aliases: [],
    },
    { kind: "topic" as const, id: "t1", name: "Release", aliases: ["发布"] },
    {
      kind: "project" as const,
      id: "project-actual",
      name: "Existing project",
      aliases: [],
    },
  ],
  points: [{ id: "k1", topicId: "t1", kind: "practice" as const, text: "测试流程" }],
};

test("catalog keeps people, conversations, topics, aliases, knowledge and source relations", async () => {
  const f = await setup();
  expect(f.service.catalog, "catalog API must exist").toBeDefined();
  await f.service.ingest(access, { ...ingestion, entry: enriched });
  const people = f.service.catalog.listEntities(access, {
    kind: "person",
    alias: "al",
  });
  expect(people.items).toHaveLength(1);
  expect(people.items[0]).toMatchObject({
    id: "p1",
    name: "Alice",
    aliases: ["AL", "阿丽"],
    sourceId: "source-1",
  });
  expect(f.service.catalog.listEntities(access, { kind: "chat" }).items[0]?.id).toBe("chat1");
  expect(f.service.catalog.listEntities(access, { kind: "topic" }).items[0]?.id).toBe("t1");
  expect(f.service.catalog.listKnowledge(access, { topicId: "t1" }).items[0]).toMatchObject({
    id: "k1",
    sourceId: "source-1",
    entryId: "message-1",
    revision: 1,
  });
  expect(
    f.service.catalog.listRecords(access, {
      entity: { kind: "project", id: "project-actual" },
    }).items,
  ).toHaveLength(1);
});

test("Chinese multiword fulltext and summary searches are bounded, literal and rebuildable", async () => {
  const f = await setup();
  expect(f.service.catalog, "search API must exist").toBeDefined();
  await f.service.ingest(access, { ...ingestion, entry: enriched });
  expect(
    f.service.catalog.search(access, {
      query: "测试流程 保留",
      mode: "fulltext",
    }).items,
  ).toHaveLength(1);
  expect(f.service.catalog.search(access, { query: "测试流程", mode: "summary" }).items).toEqual(
    [],
  );
  expect(
    f.service.catalog.search(access, { query: "发布 决策", mode: "summary" }).items,
  ).toHaveLength(1);
  expect(f.service.catalog.search(access, { query: '" OR *', mode: "fulltext" }).items).toEqual([]);
  expect(() => f.service.catalog.search(access, { query: "x".repeat(513) })).toThrow();
  expect(() => f.service.catalog.search(access, { query: "a", limit: 101 })).toThrow();
  f.database.write((sql) => sql.run("DELETE FROM knowledge_archive_search"));
  expect(f.service.catalog.search(access, { query: "发布" }).items).toEqual([]);
  const rebuilt = await f.service.catalog.rebuildSearchIndex(access, {
    limit: 1,
  });
  expect(rebuilt.scanned).toBe(1);
  expect(f.service.catalog.search(access, { query: "测试流程 保留" }).items).toHaveLength(1);
  const second = await f.service.catalog.rebuildSearchIndex(access, {
    after: rebuilt.next!,
    limit: 1,
  });
  expect(second.scanned).toBe(0);
  const reopened = new KnowledgeArchiveService({
    database: f.database,
    root: f.root,
  });
  expect(reopened.catalog.search(access, { query: "发布" }).items).toHaveLength(1);
});

test("scope filtering happens before pagination and forget removes only one source contribution", async () => {
  const f = await setup();
  expect(f.service.catalog, "scoped catalog API must exist").toBeDefined();
  for (const [id, ownerId, scope] of [
    ["source-2", "owner", { type: "project", id: "project-actual" }],
    ["private", "owner", { type: "assistant", id: "hidden" }],
    ["foreign", "other", { type: "owner" }],
  ] as const) {
    await f.service.registerSource({ id, ownerId, scope, enabled: true });
    await f.service.ingest(
      { ownerId, projectIds: ["project-actual"], assistantIds: ["hidden"] },
      { ...ingestion, sourceId: id, entry: enriched },
    );
  }
  const file = path.join(f.home, "note.txt");
  await writeFile(file, "bytes");
  await f.service.ingest(access, {
    ...ingestion,
    entry: enriched,
    attachments: [{ name: "note", path: file }],
  });
  expect(f.service.catalog.search(access, { query: "发布" }).items).toHaveLength(2);
  const one = f.service.catalog.listRecords(access, { limit: 1 });
  const two = f.service.catalog.listRecords(access, {
    limit: 1,
    after: one.next!,
  });
  expect([...one.items, ...two.items].map((r) => r.sourceId)).toEqual(["source-1", "source-2"]);
  await expect(
    f.service.read(access, { sourceId: "private", entryId: "message-1" }),
  ).rejects.toMatchObject({ code: "forbidden" });
  await f.service.setSourceEnabled(access, {
    sourceId: "source-2",
    expectedRevision: 2,
    enabled: false,
  });
  expect(f.service.catalog.listEntities(access, { kind: "person" }).items).toHaveLength(1);
  await f.service.setSourceEnabled(access, {
    sourceId: "source-2",
    expectedRevision: 3,
    enabled: true,
  });
  await f.service.forgetSource(access, "source-1");
  expect(
    f.service.catalog.listEntities(access, { kind: "person" }).items.map((e) => e.sourceId),
  ).toEqual(["source-2"]);
  expect(f.service.catalog.listKnowledge(access, {}).items.map((e) => e.sourceId)).toEqual([
    "source-2",
  ]);
  expect(f.service.catalog.search(access, { query: "发布" }).items.map((r) => r.sourceId)).toEqual([
    "source-2",
  ]);
  expect(await readdir(path.join(f.root, "objects"))).toHaveLength(3);
  for (const table of [
    "knowledge_archive_entities",
    "knowledge_archive_aliases",
    "knowledge_archive_points",
    "knowledge_archive_search",
  ]) {
    expect(
      f.database.read((sql) => sql.all(`SELECT * FROM ${table} WHERE source_id = ?`, "source-1")),
    ).toEqual([]);
  }
});

test("revision updates replace derived contributions and locked corrections retain history", async () => {
  const f = await setup();
  expect(f.service.correct, "human correction API must exist").toBeTypeOf("function");
  await f.service.ingest(access, { ...ingestion, entry: enriched });
  await f.service.correct(access, {
    sourceId: "source-1",
    entryId: "message-1",
    expectedRevision: 1,
    entry: { ...enriched, body: "Corrected", entities: [], points: [] },
    locked: true,
  });
  expect(f.service.catalog.listEntities(access, {}).items).toEqual([]);
  expect(f.service.catalog.search(access, { query: "测试流程" }).items).toEqual([]);
  expect(
    (
      await f.service.read(access, {
        sourceId: "source-1",
        entryId: "message-1",
        revision: 1,
      })
    ).body,
  ).toBe(enriched.body);
  await expect(
    f.service.correct(access, {
      sourceId: "source-1",
      entryId: "message-1",
      expectedRevision: 1,
      entry: enriched,
      locked: false,
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    f.service.ingest(access, {
      ...ingestion,
      expectedCursor: "c1",
      cursor: "c2",
      entry: { ...enriched, version: 2 },
    }),
  ).rejects.toMatchObject({ code: "locked" });
  expect(f.service.getSource(access, "source-1").cursor).toBe("c1");
});
