import { afterEach, expect, test } from "vitest";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DaemonDatabase } from "../database/index.js";
import { KnowledgeArchiveService } from "./archive-service.js";
import { access, fixture, ingestion } from "./test-support.js";

const homes: string[] = [];
const databases: DaemonDatabase[] = [];
afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

test.each(["body-written", "attachment-written", "published", "before-commit"] as const)(
  "recovers %s failure and replays after a physical database reopen",
  async (phase) => {
    const f = await fixture({
      fault: (current) => {
        if (current === phase) throw new Error(`failure:${phase}`);
      },
    });
    homes.push(f.home);
    const file = path.join(f.home, "attachment.txt");
    await writeFile(file, "Attachment bytes");
    const input = {
      ...ingestion,
      attachments: [{ name: "attachment.txt", path: file }],
    };
    await expect(f.service.ingest(access, input)).rejects.toThrow(`failure:${phase}`);
    expect(f.service.getSource(access, "source-1").cursor).toBeNull();
    await expect(
      f.service.read(access, { sourceId: "source-1", entryId: "message-1" }),
    ).rejects.toMatchObject({ code: "not-found" });
    f.database.close();
    const database = f.openDatabase();
    databases.push(database);
    const service = new KnowledgeArchiveService({ database, root: f.root });
    expect(typeof service.recover, "orphan recovery must exist").toBe("function");
    await service.recover();
    expect(await readdir(path.join(f.root, "objects"))).toEqual([]);
    await service.ingest(access, input);
    expect(
      (
        await service.read(access, {
          sourceId: "source-1",
          entryId: "message-1",
        })
      ).body,
    ).toBe("Original body");
    expect(
      await service.readAttachment(access, {
        sourceId: "source-1",
        entryId: "message-1",
        name: "attachment.txt",
      }),
    ).toEqual(Buffer.from("Attachment bytes"));
    expect(service.getSource(access, "source-1").cursor).toBe("c1");
  },
);

test("SQLite commit failure rolls back metadata and cursor, leaving a recoverable artifact", async () => {
  const f = await fixture();
  homes.push(f.home);
  databases.push(f.database);
  f.database.write((sql) =>
    sql.exec(
      "CREATE TRIGGER fail_archive BEFORE UPDATE ON knowledge_archive_sources BEGIN SELECT RAISE(ABORT, 'commit failed'); END",
    ),
  );
  await expect(f.service.ingest(access, ingestion)).rejects.toThrow("commit failed");
  expect(f.service.getSource(access, "source-1").cursor).toBeNull();
  expect(f.database.read((sql) => sql.all("SELECT * FROM knowledge_archive_receipts"))).toEqual([]);
  f.database.write((sql) => sql.exec("DROP TRIGGER fail_archive"));
  await f.service.recover();
  await f.service.ingest(access, ingestion);
  expect(f.service.getSource(access, "source-1").cursor).toBe("c1");
});

test("disabled sources stop ingestion and reads, and forget cleanup retries without removing another source", async () => {
  let fail = true;
  const f = await fixture({
    fault: (phase) => {
      if (phase === "forget-files" && fail) throw new Error("cleanup failed");
    },
  });
  homes.push(f.home);
  databases.push(f.database);
  await f.service.registerSource({
    id: "source-2",
    ownerId: "owner",
    scope: { type: "owner" },
    enabled: true,
  });
  await f.service.ingest(access, ingestion);
  await f.service.ingest(access, { ...ingestion, sourceId: "source-2" });
  await f.service.setSourceEnabled(access, {
    sourceId: "source-1",
    expectedRevision: 2,
    enabled: false,
  });
  await expect(
    f.service.ingest(access, {
      ...ingestion,
      cursor: "c2",
      expectedCursor: "c1",
    }),
  ).rejects.toMatchObject({ code: "disabled" });
  await expect(
    f.service.read(access, { sourceId: "source-1", entryId: "message-1" }),
  ).rejects.toMatchObject({ code: "disabled" });
  await expect(f.service.forgetSource(access, "source-1")).rejects.toThrow("cleanup failed");
  fail = false;
  await f.service.recover();
  await f.service.forgetSource(access, "source-1");
  expect(await readdir(path.join(f.root, "objects"))).toHaveLength(1);
  expect(
    (
      await f.service.read(access, {
        sourceId: "source-2",
        entryId: "message-1",
      })
    ).body,
  ).toBe("Original body");
  expect(
    f.database.read((sql) =>
      sql.all("SELECT * FROM knowledge_archive_versions WHERE source_id = ?", "source-1"),
    ),
  ).toEqual([]);
});

test("recovery cleans abandoned staging directories", async () => {
  const f = await fixture();
  homes.push(f.home);
  databases.push(f.database);
  await mkdir(path.join(f.root, "staging", "abandoned"), { recursive: true });
  await writeFile(path.join(f.root, "staging", "abandoned", "body.txt"), "partial");
  await f.service.recover();
  expect(await readdir(path.join(f.root, "staging"))).toEqual([]);
});
