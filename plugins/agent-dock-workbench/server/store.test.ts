import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import { DurableStore, workbenchDirectory } from "./store.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});
const schema = z.object({ revision: z.number(), values: z.array(z.string()) });
test("explicit daemon storage separates workbench state from the process home", () => {
  expect(workbenchDirectory({ dataDirectory: "/tmp/daemon-a/plugin/data" })).toBe(
    "/tmp/daemon-a/plugin/data",
  );
  expect(workbenchDirectory({ dataDirectory: "/tmp/daemon-b/plugin/data" })).toBe(
    "/tmp/daemon-b/plugin/data",
  );
});
test("serializes concurrent mutations and reloads committed data", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-workbench-store-"));
  directories.push(directory);
  const file = path.join(directory, "state.json");
  const store = new DurableStore(file, schema, () => ({ revision: 0, values: [] }));
  await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      store.update((state) => {
        state.values.push(String(index));
        state.revision++;
      }),
    ),
  );
  expect((await store.read()).values).toHaveLength(12);
  expect(
    (await new DurableStore(file, schema, () => ({ revision: 0, values: [] })).read()).revision,
  ).toBe(12);
  expect(JSON.parse(await readFile(file, "utf8")).values).toHaveLength(12);
});
test("failed mutations preserve the last committed snapshot", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-workbench-store-"));
  directories.push(directory);
  const store = new DurableStore(path.join(directory, "state.json"), schema, () => ({
    revision: 0,
    values: [],
  }));
  await store.update((state) => {
    state.values.push("kept");
  });
  await expect(
    store.update((state) => {
      state.values.push("lost");
      throw new Error("fail");
    }),
  ).rejects.toThrow("fail");
  expect((await store.read()).values).toEqual(["kept"]);
  const snapshot = await store.read();
  snapshot.values.push("external");
  expect((await store.read()).values).toEqual(["kept"]);
});
