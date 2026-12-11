import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { WecomDraftStore, type WecomReceipt } from "./wecom-drafts.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function store() {
  const root = await mkdtemp(path.join(os.tmpdir(), "wecom-async-storage-"));
  roots.push(root);
  return { root, drafts: new WecomDraftStore(root) };
}

function receipt(): WecomReceipt {
  return {
    version: 1,
    actor: "principal",
    generation: 1,
    resumeUntil: Date.now() + 86400000,
    input: {},
    baseConfig: "null",
    snapshot: {
      id: `wecom-${randomUUID()}`,
      status: "starting",
      qrUrl: null,
      pairingCode: null,
      expiresAt: null,
      botId: null,
      ownerUserId: null,
      saved: false,
      retryable: false,
      message: "Starting",
      error: null,
    },
  };
}

it("initializes an async draft cache and restores private atomic receipts", async () => {
  const { root, drafts } = await store();
  await drafts.initialize();
  const draft = receipt();
  const saving = drafts.write(draft);
  expect(saving).toBeInstanceOf(Promise);
  await saving;
  const file = path.join(root, "channels", "wecom", "drafts", `${draft.snapshot.id}.json`);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(draft);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
  const restored = new WecomDraftStore(root);
  await restored.initialize();
  expect(restored.read(draft.snapshot.id)).toEqual(draft);
  expect(restored.list()).toEqual([draft]);
});

it("checks live authority after staging and before committing a draft", async () => {
  const { root, drafts } = await store();
  await drafts.initialize();
  const draft = receipt();
  await drafts.write(draft);
  const changed = { ...draft, generation: 2 };
  await expect(
    drafts.write(changed, 1, () => {
      throw new Error("wecom_management_revoked");
    }),
  ).rejects.toThrow("wecom_management_revoked");
  const directory = path.join(root, "channels", "wecom", "drafts");
  expect(await readdir(directory)).toEqual([`${draft.snapshot.id}.json`]);
  expect(
    JSON.parse(await readFile(path.join(directory, `${draft.snapshot.id}.json`), "utf8")),
  ).toEqual(draft);
  expect(drafts.read(draft.snapshot.id)).toEqual(draft);
});

it("serializes generation replacement and deletion without resurrecting a receipt", async () => {
  const { root, drafts } = await store();
  await drafts.initialize();
  const draft = receipt();
  await drafts.write(draft);
  const replacement = drafts.write({ ...draft, generation: 2 }, 1);
  const stale = drafts.write({ ...draft, generation: 3 }, 1);
  const rejected = expect(stale).rejects.toThrow("wecom_stale_generation");
  const deletion = drafts.remove(draft.snapshot.id);
  await Promise.all([replacement, rejected, deletion]);
  expect(drafts.read(draft.snapshot.id)).toBeNull();
  expect(await readdir(path.join(root, "channels", "wecom", "drafts"))).toEqual([]);
});
