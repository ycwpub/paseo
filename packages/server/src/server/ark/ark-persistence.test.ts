import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { DaemonConfigStore } from "../daemon-config-store.js";
import { loadPersistedConfig } from "../persisted-config.js";
import { loadConfig } from "../config.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
const connection: ArkConnection = {
  id: "ark-example",
  endpoint: "ep-example",
  api_key: "EXAMPLE_ARK_KEY",
  base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
  wire_api: "responses",
  agents: ["codex"],
  addTerminal: false,
};
function initial() {
  return MutableDaemonConfigSchema.parse({
    relay: { enabled: false },
    mcp: { injectIntoAgents: false },
    providers: {},
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
  });
}
test("saves, reads and removes a connection without removing another connection", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "paseo-ark-persistence-"));
  dirs.push(home);
  const store = new DaemonConfigStore(home, initial());
  await store.patch({ arkConnections: { [connection.id]: connection } });
  await store.patch({ arkConnections: { "ark-other": { ...connection, id: "ark-other" } } });
  expect(Object.keys(store.get().arkConnections)).toEqual(["ark-example", "ark-other"]);
  expect(loadPersistedConfig(home).daemon?.arkConnections?.[connection.id]?.api_key).toBe(
    "EXAMPLE_ARK_KEY",
  );
  expect(loadConfig(home).arkConnections?.[connection.id]?.endpoint).toBe("ep-example");
  await store.patch({ removeArkConnections: [connection.id] });
  expect(Object.keys(store.get().arkConnections)).toEqual(["ark-other"]);
  const disk = JSON.parse(await readFile(path.join(home, "config.json"), "utf8"));
  expect(Object.keys(disk.daemon.arkConnections)).toEqual(["ark-other"]);
});
test("replaces optional connection properties instead of retaining removed properties", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "paseo-ark-replace-"));
  dirs.push(home);
  const store = new DaemonConfigStore(home, initial());
  await store.patch({ arkConnections: { [connection.id]: { ...connection, name: "Old" } } });
  await store.patch({ arkConnections: { [connection.id]: connection } });
  expect(store.get().arkConnections[connection.id]?.name).toBeUndefined();
});
