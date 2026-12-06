import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { PluginStore } from "./plugin-store.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

it("awaits persisted catalog readiness and serializes concurrent catalog mutations", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "plugin-catalog-"));
  homes.push(home);
  const store = new PluginStore(home);
  expect(store.listMarketplaces()).toBeInstanceOf(Promise);
  await Promise.all(
    ["one", "two"].map((id) => store.upsertMarketplace({ id, path: home, addedAt: 1 })),
  );
  expect((await new PluginStore(home).listMarketplaces()).map((record) => record.id)).toEqual([
    "one",
    "two",
  ]);
});
