import { afterEach, expect, test } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import type { IngestArchiveInput } from "./archive-service.js";

let home: string;
let database: DaemonDatabase | undefined;
afterEach(async () => {
  database?.close();
  if (home) await rm(home, { recursive: true, force: true });
});

test("publishes body and physical attachments before advancing a durable replay-safe cursor", async () => {
  const implementation = await import("./archive-service.js").catch(() => null);
  expect(implementation, "knowledge archive service must exist").not.toBeNull();
  if (!implementation) throw new Error("Missing archive implementation");
  const { knowledgeArchiveSchema } = await import("./archive-schema.js");
  home = await mkdtemp(path.join(tmpdir(), "knowledge-archive-"));
  database = openDaemonDatabase({
    path: path.join(home, "state.sqlite"),
    modules: [knowledgeArchiveSchema],
    logger: pino({ level: "silent" }),
  });
  const service = new implementation.KnowledgeArchiveService({
    database,
    root: path.join(home, "archive"),
  });
  const access = { ownerId: "owner", projectIds: [], assistantIds: [] };
  await service.registerSource({
    id: "mail",
    ownerId: "owner",
    scope: { type: "owner" },
    enabled: true,
  });
  const attachment = path.join(home, "original.txt");
  await writeFile(attachment, "physical attachment");
  const input = {
    sourceId: "mail",
    expectedCursor: null,
    cursor: "page-1",
    entry: {
      id: "message-1",
      version: 1,
      title: "Meeting",
      category: "chat",
      summary: "Decision",
      body: "Archived body",
      entities: [],
      points: [],
    },
    attachments: [{ name: "notes.txt", path: attachment }],
  } satisfies IngestArchiveInput;
  await service.ingest(access, input);
  expect(service.getSource(access, "mail").cursor).toBe("page-1");
  const record = await service.read(access, {
    sourceId: "mail",
    entryId: "message-1",
  });
  expect(record.body).toBe("Archived body");
  expect(
    await service.readAttachment(access, {
      sourceId: "mail",
      entryId: "message-1",
      name: "notes.txt",
    }),
  ).toEqual(Buffer.from("physical attachment"));
  expect(await readFile(path.join(home, "state.sqlite"))).not.toHaveLength(0);
  database.close();
  database = openDaemonDatabase({
    path: path.join(home, "state.sqlite"),
    modules: [knowledgeArchiveSchema],
    logger: pino({ level: "silent" }),
  });
  const reopened = new implementation.KnowledgeArchiveService({
    database,
    root: path.join(home, "archive"),
  });
  await reopened.ingest(access, input);
  expect((await reopened.read(access, { sourceId: "mail", entryId: "message-1" })).revision).toBe(
    1,
  );
  expect(reopened.getSource(access, "mail").cursor).toBe("page-1");
});
