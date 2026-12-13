import { afterEach, expect, test } from "vitest";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DaemonDatabase } from "../database/index.js";
import { digest } from "./archive-artifacts.js";
import { KnowledgeArchiveImporter } from "./archive-ingest.js";
import { runArchiveLoop } from "./archive-loop.js";
import { createArchiveContextResolver } from "./archive-context.js";
import { createAcceptanceLearningTrigger } from "./archive-learning-hook.js";
import { KnowledgeArchiveService } from "./archive-service.js";
import { access, fixture } from "./test-support.js";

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

test("directory import replays committed cursors and is idempotent", async () => {
  const f = await setup();
  const dir = path.join(f.home, "docs");
  await mkdir(dir);
  await writeFile(path.join(dir, "a.md"), "alpha");
  await writeFile(path.join(dir, "b.md"), "beta");
  const importer = new KnowledgeArchiveImporter(f.service, access);
  const first = await importer.importDirectory({ sourceId: "source-1", root: dir });
  expect(first.imported).toBe(2);
  expect(first.files).toEqual(["a.md", "b.md"]);
  const cursorAfterFirst = f.service.getSource(access, "source-1").cursor;
  const second = await importer.importDirectory({ sourceId: "source-1", root: dir });
  expect(second.imported).toBe(0);
  expect(second.files).toEqual(["a.md", "b.md"]);
  expect(f.service.getSource(access, "source-1").cursor).toBe(cursorAfterFirst);
  expect(f.service.catalog.listRecords(access).items).toHaveLength(2);
  expect(f.service.catalog.listRecords(access).items.every((r) => r.revision === 1)).toBe(true);
});

test("directory import refuses symlinks that escape the root", async () => {
  const f = await setup();
  const dir = path.join(f.home, "docs");
  const outside = path.join(f.home, "outside.txt");
  await mkdir(dir);
  await writeFile(outside, "outside");
  await writeFile(path.join(dir, "ok.md"), "inside");
  await symlink(outside, path.join(dir, "escape.md"));
  const importer = new KnowledgeArchiveImporter(f.service, access);
  await expect(importer.importDirectory({ sourceId: "source-1", root: dir })).rejects.toMatchObject(
    { code: "conflict" },
  );
  expect(f.service.getSource(access, "source-1").cursor).toBeNull();
});

test("a failed directory import resumes from committed cursors without duplicates", async () => {
  const f = await setup();
  const dir = path.join(f.home, "docs");
  await mkdir(dir);
  await writeFile(path.join(dir, "a.md"), "alpha");
  await writeFile(path.join(dir, "b.md"), "beta");
  await writeFile(path.join(dir, "c.md"), "gamma");
  let beforeCommit = 0;
  const failing = new KnowledgeArchiveService({
    database: f.database,
    root: f.root,
    fault: (phase) => {
      if (phase === "before-commit" && ++beforeCommit === 2) throw new Error("cursor failure");
    },
  });
  await expect(
    new KnowledgeArchiveImporter(failing, access).importDirectory({
      sourceId: "source-1",
      root: dir,
    }),
  ).rejects.toThrow("cursor failure");
  expect(f.service.catalog.listRecords(access).items).toHaveLength(1);
  const recovered = await new KnowledgeArchiveImporter(f.service, access).importDirectory({
    sourceId: "source-1",
    root: dir,
  });
  expect(recovered.files).toEqual(["a.md", "b.md", "c.md"]);
  expect(f.service.catalog.listRecords(access).items).toHaveLength(3);
  expect(f.service.catalog.listRecords(access).items.every((r) => r.revision === 1)).toBe(true);
  expect(f.service.getSource(access, "source-1").cursor).toBe(digest("dir:source-1:c.md"));
});

test("context resolver applies project/assistant cross-scope filtering", async () => {
  const f = await setup();
  for (const [sourceId, scope, topicId] of [
    ["project", { type: "project", id: "project-actual" }, "topic-project"],
    ["assistant", { type: "assistant", id: "assistant-1" }, "topic-assistant"],
  ] as const) {
    await f.service.registerSource({
      id: sourceId,
      ownerId: access.ownerId,
      scope,
      enabled: true,
    });
    await new KnowledgeArchiveImporter(f.service, access).importDocument({
      sourceId,
      entryId: `entry-${sourceId}`,
      version: 1,
      title: sourceId,
      category: "topic",
      summary: "",
      body: sourceId,
      entities: [{ kind: "topic", id: topicId, name: topicId, aliases: [] }],
      points: [{ topicId, id: `point-${sourceId}`, kind: "fact", text: sourceId }],
      cursor: `cursor-${sourceId}`,
    });
  }
  await new KnowledgeArchiveImporter(f.service, access).importDocument({
    sourceId: "source-1",
    entryId: "entry-owner",
    version: 1,
    title: "owner",
    category: "topic",
    summary: "",
    body: "owner",
    entities: [{ kind: "topic", id: "topic-owner", name: "topic-owner", aliases: [] }],
    points: [{ topicId: "topic-owner", id: "point-owner", kind: "fact", text: "owner" }],
    cursor: "cursor-owner",
  });
  const resolver = createArchiveContextResolver(f.service);
  const topics = (scope: typeof import("./test-support.js").access) =>
    resolver.resolve(scope).then((p) => p.topics.map((t) => t.topicId).sort());
  expect(await topics(access)).toEqual(["topic-assistant", "topic-owner", "topic-project"]);
  expect(await topics({ ownerId: "owner", projectIds: [], assistantIds: [] })).toEqual([
    "topic-owner",
  ]);
  expect(
    await topics({ ownerId: "owner", projectIds: ["project-actual"], assistantIds: [] }),
  ).toEqual(["topic-owner", "topic-project"]);
  const markdown = resolver.renderMarkdown(
    await resolver.resolve({ ownerId: "owner", projectIds: [], assistantIds: [] }),
  );
  expect(markdown).toContain("topic-owner");
  expect(markdown).not.toContain("topic-project");
});

test("forgetting one source removes only that source's records", async () => {
  const f = await setup();
  await f.service.registerSource({
    id: "other",
    ownerId: access.ownerId,
    scope: { type: "owner" },
    enabled: true,
  });
  const importer = new KnowledgeArchiveImporter(f.service, access);
  await importer.importDocument({
    sourceId: "source-1",
    entryId: "keep",
    version: 1,
    title: "keep",
    category: "document",
    summary: "",
    body: "keep body",
    entities: [],
    points: [],
    cursor: "c-keep",
  });
  await importer.importDocument({
    sourceId: "other",
    entryId: "drop",
    version: 1,
    title: "drop",
    category: "document",
    summary: "",
    body: "drop body",
    entities: [],
    points: [],
    cursor: "c-drop",
  });
  await f.service.forgetSource(access, "source-1");
  expect(f.service.catalog.listRecords(access).items.map((r) => r.id)).toEqual(["drop"]);
  expect(await f.service.read(access, { sourceId: "other", entryId: "drop" })).toMatchObject({
    title: "drop",
  });
  await expect(
    f.service.read(access, { sourceId: "source-1", entryId: "keep" }),
  ).rejects.toMatchObject({ code: "disabled" });
});

test("archive loop stages connector bytes and counts replayed pages", async () => {
  const f = await setup();
  const items = [
    {
      entryId: "doc-1",
      version: 1,
      title: "First",
      category: "document" as const,
      summary: "",
      body: "first",
      entities: [],
      points: [],
      attachments: [],
    },
    {
      entryId: "doc-2",
      version: 1,
      title: "Second",
      category: "document" as const,
      summary: "",
      body: "second",
      entities: [],
      points: [],
      attachments: [
        {
          name: "note.txt",
          mediaType: "text/plain",
          size: 5,
          digest: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
          contentBase64: Buffer.from("hello").toString("base64"),
        },
      ],
    },
  ];
  const first = await runArchiveLoop({
    service: f.service,
    access,
    sourceId: "source-1",
    port: {
      async readPage() {
        return { items, cursor: "page-1", hasMore: false };
      },
    },
  });
  expect(first).toMatchObject({ pages: 1, ingested: 2, replayed: 0, hasMore: false });
  expect(
    await f.service.readAttachment(access, {
      sourceId: "source-1",
      entryId: "doc-2",
      name: "note.txt",
    }),
  ).toEqual(Buffer.from("hello"));
  const second = await runArchiveLoop({
    service: f.service,
    access,
    sourceId: "source-1",
    port: {
      async readPage() {
        return { items, cursor: "page-1", hasMore: false };
      },
    },
  });
  expect(second).toMatchObject({ pages: 1, ingested: 0, replayed: 2, hasMore: false });
});

test("acceptance trigger rejects non-accepted evidence before proposal creation", async () => {
  const f = await setup();
  const trigger = createAcceptanceLearningTrigger(f.service, async () => null);
  await expect(
    trigger(access, {
      reviewId: "review-1",
      memory: { title: "t", category: "fact", content: "c", keywords: [] },
    }),
  ).rejects.toMatchObject({ code: "conflict" });
});
