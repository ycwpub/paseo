import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { DaemonConfigStore } from "../daemon-config-store.js";
import { ArkConnectionManager } from "./ark-connection-manager.js";
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function setup(missing = false) {
  const home = await mkdtemp(path.join(tmpdir(), "paseo-ark-manager-"));
  dirs.push(home);
  const store = new DaemonConfigStore(
    home,
    MutableDaemonConfigSchema.parse({
      relay: { enabled: false },
      mcp: { injectIntoAgents: false },
      providers: { custom: { label: "Custom" } },
      metadataGeneration: { providers: [] },
      autoArchiveAfterMerge: false,
      enableTerminalAgentHooks: false,
      appendSystemPrompt: "",
    }),
  );
  const manager = new ArkConnectionManager(home, store, {
    credential: async () => ({ status: "found", value: "must-never-persist" }),
    executable: async (name) => (missing && name === "claude" ? null : `/bin/${name}`),
    verify: async () => ({ model: "test-model", source: "response" }),
  });
  return { home, store, manager };
}
const input = {
  endpoint: "ep-example",
  api_key: "EXAMPLE_ARK_KEY",
  agents: ["codex", "claude"] as ("codex" | "claude")[],
  addTerminal: true,
};
test("check does not save or claim remote verification", async () => {
  const { manager, store } = await setup();
  const result = await manager.manage({ action: "check", connection: input });
  expect(result.diagnostic?.credential.status).toBe("available");
  expect(result.diagnostic?.verified).toBe(false);
  expect(store.get().arkConnections).toEqual({});
  expect(JSON.stringify(result)).not.toContain("must-never-persist");
});
test("save atomically creates managed providers and preserves default terminals", async () => {
  const { manager, home, store } = await setup();
  const result = await manager.manage({ action: "save", connection: input });
  expect(result.saved).toBe(true);
  expect(result.providerIds).toHaveLength(2);
  expect(store.get().providers.custom?.label).toBe("Custom");
  expect(store.get().terminalProfiles?.some((entry) => entry.id === "claude")).toBe(true);
  expect(store.get().terminalProfiles?.filter((entry) => entry.arkConnectionId)).toHaveLength(2);
  const disk = await readFile(path.join(home, "config.json"), "utf8");
  expect(disk).not.toContain("must-never-persist");
  expect(disk).toContain("EXAMPLE_ARK_KEY");
});
test("editing updates a stable connection and removes only deselected managed bindings", async () => {
  const { manager, store } = await setup();
  const saved = await manager.manage({ action: "save", connection: input });
  const id = Object.keys(saved.connections)[0]!;
  await manager.manage({
    action: "save",
    connection: { ...input, id, agents: ["codex"], addTerminal: false },
  });
  expect(Object.keys(store.get().arkConnections)).toEqual([id]);
  expect(store.get().providers[`${id}-claude`]).toBeUndefined();
  expect(store.get().terminalProfiles?.filter((entry) => entry.arkConnectionId)).toHaveLength(0);
  await manager.manage({ action: "remove", connectionId: id });
  expect(store.get().arkConnections).toEqual({});
  expect(Object.keys(store.get().providers)).toEqual(["custom"]);
});
test("an unavailable selected agent prevents every binding from being saved", async () => {
  const { manager, store } = await setup(true);
  await expect(manager.manage({ action: "save", connection: input })).rejects.toThrow(
    "Claude Code",
  );
  expect(store.get().arkConnections).toEqual({});
});
test("OpenCode bindings use the native provider-qualified model identifier", async () => {
  const { manager, store } = await setup();
  const result = await manager.manage({
    action: "save",
    connection: { ...input, agents: ["opencode"] },
  });
  const provider = store.get().providers[result.providerIds[0]!]!;
  expect(provider.models).toEqual([
    { id: "paseo-ark/ep-example", label: "test-model", isDefault: true },
  ]);
  expect(provider.shownModels).toEqual(["paseo-ark/ep-example"]);
});
for (const changed of ["connection", "provider", "terminal"])
  for (const action of ["save", "remove"] as const)
    test(`${action} preserves an externally changed ${changed} on disk`, async () => {
      const { manager, store, home } = await setup();
      const saved = await manager.manage({ action: "save", connection: input });
      const id = Object.keys(saved.connections)[0]!;
      const file = path.join(home, "config.json");
      const persisted = JSON.parse(await readFile(file, "utf8"));
      if (changed === "connection") persisted.daemon.arkConnections[id].endpoint = "ep-external";
      if (changed === "provider") persisted.agents.providers[`${id}-codex`].label = "External";
      if (changed === "terminal") persisted.daemon.terminalProfiles[0].name = "External";
      const disk = JSON.stringify(persisted);
      await writeFile(file, disk);
      const before = store.get();
      await expect(
        manager.manage(
          action === "remove"
            ? { action, connectionId: id }
            : { action, connection: { ...input, id, endpoint: "ep-edited" } },
        ),
      ).rejects.toThrow("changed on disk");
      expect(await readFile(file, "utf8")).toBe(disk);
      expect(store.get()).toEqual(before);
    });
