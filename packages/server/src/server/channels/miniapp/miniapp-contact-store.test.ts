import { mkdtemp, readFile, rm, mkdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, test, vi } from "vitest";
import { MiniappContactStore } from "./miniapp-contact-store.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function open() {
  const paseoHome = await mkdtemp(path.join(os.tmpdir(), "miniapp-contacts-"));
  homes.push(paseoHome);
  return {
    paseoHome,
    store: await MiniappContactStore.open({ paseoHome, logger: pino({ level: "silent" }) }),
  };
}

test("persists trimmed mappings with stable IDs, revision and private permissions", async () => {
  const { store, paseoHome } = await open();
  expect(store.getState()).toEqual({ contacts: [], revision: 0 });
  const created = await store.create({ name: " 小程序 ", appId: " wx001 " });
  expect(created.contacts[0]).toMatchObject({ name: "小程序", appId: "wx001" });
  const id = created.contacts[0]!.id;
  const updated = await store.update(id, { name: "新名称", appId: "TT002" });
  expect(updated.contacts[0]).toMatchObject({ id, name: "新名称", appId: "TT002" });
  expect(updated.revision).toBe(2);
  const reopened = await MiniappContactStore.open({ paseoHome, logger: pino({ level: "silent" }) });
  expect(reopened.getState()).toEqual(updated);
  const file = path.join(paseoHome, "channels", "miniapp-contacts.json");
  expect(JSON.parse(await readFile(file, "utf8")).version).toBe(1);
  if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  updated.contacts[0]!.name = "外部修改";
  expect(store.getState().contacts[0]!.name).toBe("新名称");
});

test("rejects empty, oversized, duplicate AppIDs and missing records without modifying data", async () => {
  const { store } = await open();
  await expect(store.create({ name: " ", appId: "one" })).rejects.toThrow("名称");
  await expect(store.create({ name: "名称", appId: "" })).rejects.toThrow("AppID");
  await expect(store.create({ name: "a".repeat(201), appId: "one" })).rejects.toThrow("200");
  const first = await store.create({ name: "同名", appId: "one" });
  await store.create({ name: "同名", appId: "ONE" });
  const state = store.getState();
  await expect(store.create({ name: "重复", appId: " one " })).rejects.toThrow("已存在");
  await expect(store.update(first.contacts[0]!.id, { name: "覆盖", appId: "ONE" })).rejects.toThrow(
    "已存在",
  );
  await expect(store.update("missing", { name: "名称", appId: "three" })).rejects.toThrow("不存在");
  expect(store.getState()).toEqual(state);
});

test("serializes concurrent writes and only deletes requested IDs", async () => {
  const { store } = await open();
  await Promise.all(
    Array.from({ length: 15 }, (_, i) => store.create({ name: "名称", appId: `app-${i}` })),
  );
  const results = await Promise.allSettled([
    store.create({ name: "竞争一", appId: "race" }),
    store.create({ name: "竞争二", appId: "race" }),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(store.getState().contacts).toHaveLength(16);
  const ids = store
    .getState()
    .contacts.slice(0, 2)
    .map((contact) => contact.id);
  const state = await store.deleteMany([...ids, ids[0]!, "missing"]);
  expect(state.contacts).toHaveLength(14);
  expect(state.contacts.some((contact) => ids.includes(contact.id))).toBe(false);
  expect(await store.deleteMany([])).toEqual(state);
});

test("publishes only successful writes and retains state after a write failure", async () => {
  const { store, paseoHome } = await open();
  const listener = vi.fn();
  store.onChanged(listener);
  await store.create({ name: "已有", appId: "one" });
  expect(listener).toHaveBeenCalledTimes(1);
  const state = store.getState();
  await rm(path.join(paseoHome, "channels"), { recursive: true });
  await writeFile(path.join(paseoHome, "channels"), "cannot be a directory");
  await expect(store.create({ name: "失败", appId: "two" })).rejects.toThrow();
  expect(listener).toHaveBeenCalledTimes(1);
  // Existing snapshot remains readable, even if further writes are unavailable.
  expect(store.getState()).toEqual(state);
});

test("refuses corrupt or unsupported files instead of replacing existing data", async () => {
  const { paseoHome } = await open();
  const file = path.join(paseoHome, "channels", "miniapp-contacts.json");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '{"version":99,"contacts":[]}');
  await expect(
    MiniappContactStore.open({ paseoHome, logger: pino({ level: "silent" }) }),
  ).rejects.toThrow();
  expect(await readFile(file, "utf8")).toContain('"version":99');
});
