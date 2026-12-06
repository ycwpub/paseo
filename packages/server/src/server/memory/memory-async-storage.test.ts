import { afterEach, expect, test } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { PaseoMemoryStore } from "./memory-store.js";
import { MemoryContentCipher } from "./memory-crypto.js";
import { MemoryReadAuditStore, type MemoryReadAuditRecord } from "./memory-read-audit.js";

const homes: string[] = [];
async function home(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-memory-async-"));
  homes.push(directory);
  return directory;
}
afterEach(async () => {
  await Promise.all(
    homes.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

test("concurrent encrypted memory mutations and usage counts survive restart", async () => {
  const paseoHome = await home();
  const options = { paseoHome, logger: pino({ level: "silent" }) };
  const store = await PaseoMemoryStore.open(options);
  await store.update({ settings: { ...(await store.getState()).settings, encryptAtRest: true } });
  await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      store.upsertExtractedMemory({
        title: `Topic ${index}`,
        content: `Durable content ${index}`,
        category: "fact",
        keywords: [],
        confidence: 1,
        sourceAgentId: "agent",
        scope: { type: "global" },
        origin: "explicit",
      }),
    ),
  );
  const first = (await store.getState()).details[0]!;
  await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      store.recordUsage({
        agentId: `agent-${index}`,
        memoryIds: [first.id],
      }),
    ),
  );
  const restarted = await PaseoMemoryStore.open(options);
  const state = await restarted.getState();
  expect(state.details).toHaveLength(8);
  expect(state.details.find((detail) => detail.id === first.id)?.useCount).toBe(12);
  expect(state.details.map((detail) => detail.content).sort()).toEqual(
    Array.from({ length: 8 }, (_, index) => `Durable content ${index}`).sort(),
  );
});

test("concurrent cipher openers publish one complete durable key", async () => {
  const root = path.join(await home(), "memory");
  const ciphers = await Promise.all(
    Array.from({ length: 16 }, () => MemoryContentCipher.open(root)),
  );
  const encoded = ciphers[0]!.encode("durable secret", true);
  for (const cipher of ciphers) expect(cipher.decode(encoded)).toBe("durable secret");
  expect((await MemoryContentCipher.open(root)).decode(encoded)).toBe("durable secret");
  expect(await readdir(root)).toEqual(["content.key"]);
});

test("concurrent audit appends preserve all records across a new store instance", async () => {
  const paseoHome = await home();
  const store = new MemoryReadAuditStore(paseoHome);
  const record = (index: number): MemoryReadAuditRecord => ({
    id: `audit-${index}`,
    agentId: "agent",
    createdAt: new Date().toISOString(),
    outcome: "completed",
    status: "details_read",
    totalDocumentRead: true,
    overviewPaths: [],
    memoryIds: ["memory"],
    failedPaths: [],
    truncated: false,
  });
  await Promise.all(Array.from({ length: 20 }, (_, index) => store.append(record(index))));
  const restarted = new MemoryReadAuditStore(paseoHome);
  await restarted.append(record(20));
  const records = JSON.parse(await readFile(store.path, "utf8")) as MemoryReadAuditRecord[];
  expect(records.map((entry) => entry.id)).toEqual(
    Array.from({ length: 21 }, (_, index) => `audit-${index}`),
  );
});

test("memory rejects an I/O failure and cannot serve uncertain catalog state", async () => {
  const paseoHome = await home();
  const store = await PaseoMemoryStore.open({ paseoHome, logger: pino({ level: "silent" }) });
  const catalogPath = path.join(paseoHome, "memory", "catalog.json");
  await rm(catalogPath);
  await mkdir(catalogPath);
  await expect(store.update({ summary: "uncertain" })).rejects.toThrow();
  await expect(store.getState()).rejects.toThrow();
});
