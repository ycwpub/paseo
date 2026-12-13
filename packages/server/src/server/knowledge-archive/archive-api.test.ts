import { afterEach, expect, test } from "vitest";
import { rm } from "node:fs/promises";
import type { DaemonDatabase } from "../database/index.js";
import { access, fixture, ingestion } from "./test-support.js";

const homes: string[] = [];
const databases: DaemonDatabase[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) db.close();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

test("parent API exposes runtime-validated JSON contracts and the independent SchemaModule", async () => {
  const module = await import("./index.js").catch(() => null);
  expect(module, "parent API exports must exist").not.toBeNull();
  if (!module) throw new Error("Missing knowledge archive exports");
  const f = await fixture();
  homes.push(f.home);
  databases.push(f.database);
  const api = module.createKnowledgeArchiveApi(f.service, access);
  await f.service.ingest(access, ingestion);
  const records = await api.listRecords({});
  expect(records.items[0]?.title).toBe("Review");
  expect(records.items[0]).not.toHaveProperty("body");
  const body = await api.readRecord({
    sourceId: "source-1",
    entryId: "message-1",
  });
  expect(body.body).toBe("Original body");
  expect(JSON.parse(JSON.stringify(await api.search({ query: "Original" })))).toMatchObject({
    scanned: 1,
  });
  await expect(api.listRecords({ limit: 101 })).rejects.toThrow();
  await expect(
    api.registerSource({
      id: "spoof",
      ownerId: "other",
      scope: { type: "owner" },
      enabled: true,
    }),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    api.registerSource({
      id: "hidden",
      ownerId: "owner",
      scope: { type: "project", id: "not-authorized" },
      enabled: true,
    }),
  ).rejects.toMatchObject({ code: "forbidden" });
  await api.registerSource({
    id: "source-2",
    ownerId: "owner",
    scope: { type: "owner" },
    enabled: true,
  });
  const first = await api.listSources({ limit: 1 });
  const second = await api.listSources({ limit: 1, after: first.next! });
  expect([...first.items, ...second.items].map((s) => s.id)).toEqual(["source-1", "source-2"]);
  const foreign = module.createKnowledgeArchiveApi(f.service, {
    ...access,
    ownerId: "other",
  });
  expect((await foreign.listRecords({})).items).toEqual([]);
  await expect(
    foreign.readRecord({ sourceId: "source-1", entryId: "message-1" }),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect(module.knowledgeArchiveSchema.name).toBe("knowledge_archive");
  expect(module.knowledgeArchiveRpcSchemas.readRecord.output.safeParse(body).success).toBe(true);
  await api.forgetSource({ sourceId: "source-1" });
  expect((await api.listSources({ sourceId: "source-1" })).items[0]?.forgotten).toBe(true);
});
