import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { ArkAgent } from "@getpaseo/protocol/ark-models";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import {
  normalizeArkConnection,
  normalizeArkConnections,
} from "@getpaseo/protocol/ark-model-normalization";
import { DaemonConfigStore } from "../daemon-config-store.js";
import { loadPersistedConfig } from "../persisted-config.js";
import { ArkConnectionManager } from "./ark-connection-manager.js";
import { arkConfigPatch } from "./ark-manager-config.js";
import { ARK_AGENT_LABELS } from "./ark-native-config.js";
import { ProviderSnapshotManager } from "../agent/provider-snapshot-manager.js";
import { buildProviderRegistry } from "../agent/provider-registry.js";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { ArkProjectGateway } from "./ark-project-gateway.js";
import { arkAgentModel } from "./ark-agent-model.js";
import { resolveArkModel } from "./ark-model-resolver.js";
import { importSessionFromPersistence } from "../agent/ark-session-import.js";
import { launchFactory } from "./test-utils/bootstrap.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).toReversed()) await close();
  vi.restoreAllMocks();
});
const common = {
  endpoint: "ep-first",
  api_key: "ARK_KEY",
  base_url: "https://ark.example/v3",
  wire_api: "responses" as const,
  agents: ["codex"] as ArkAgent[],
  addTerminal: false,
};
async function setup() {
  const home = await mkdtemp(path.join(tmpdir(), "ark-whole-review-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const store = new DaemonConfigStore(
    home,
    MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } }),
  );
  const manager = new ArkConnectionManager(home, store, {
    credential: async () => ({ status: "found", value: "fixture-secret" }),
    executable: async () => "/bin/agent",
    verify: async () => ({ source: "response" }),
  });
  return { home, store, manager };
}

test.each(["base_url", "wire_api", "api_key"] as const)(
  "explicit %s identity collision rejects without changing disk or references",
  async (field) => {
    const { home, store, manager } = await setup();
    const differences = {
      base_url: "https://other.example/v3",
      wire_api: "chat_completions" as const,
      api_key: "OTHER_KEY",
    };
    const a = await manager.manage({
      action: "save",
      connection: { ...common, id: "ark-a", providerName: "Keep A" },
    });
    await manager.manage({
      action: "save",
      connection: { ...common, id: "ark-b", [field]: differences[field], providerName: "Keep B" },
    });
    const references = JSON.stringify({
      provider: "ark-a-codex",
      model: "ep-first",
      other: "ark-b-codex",
    });
    await writeFile(path.join(home, "projects.json"), references);
    const before = structuredClone(store.get());
    const disk = await readFile(path.join(home, "config.json"), "utf8");
    await expect(
      manager.manage({
        action: "save",
        connection: {
          ...a.connections["ark-a"]!,
          [field]: differences[field],
          providerName: "Do not save",
        },
      }),
    ).rejects.toThrow(/identity.*conflict/i);
    expect(store.get()).toEqual(before);
    expect(await readFile(path.join(home, "config.json"), "utf8")).toBe(disk);
    expect(await readFile(path.join(home, "projects.json"), "utf8")).toBe(references);
  },
);

test("explicit new IDs cannot bypass addition deduplication", async () => {
  const { home, store, manager } = await setup();
  await manager.manage({ action: "save", connection: { ...common, id: "ark-a" } });
  const before = structuredClone(store.get());
  const disk = await readFile(path.join(home, "config.json"), "utf8");
  await expect(
    manager.manage({ action: "save", connection: { ...common, id: "ark-b" } }),
  ).rejects.toThrow(/identity.*conflict/i);
  expect(store.get()).toEqual(before);
  expect(await readFile(path.join(home, "config.json"), "utf8")).toBe(disk);
});

test.each(["add-first", "edit-first"] as const)(
  "concurrent identity edit/add checks latest queued identity: %s",
  async (order) => {
    const { home, store, manager } = await setup();
    await manager.manage({
      action: "save",
      connection: { ...common, id: "ark-a", providerName: "Keep A" },
    });
    const original = structuredClone(store.get().arkConnections["ark-a"]!);
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const editManager = new ArkConnectionManager(home, store, {
      credential: async () => ({ status: "found", value: "fixture-secret" }),
      executable: async () => "/bin/agent",
      verify: async () => {
        if (order === "add-first") {
          entered();
          await held;
        }
        return { source: "response" };
      },
    });
    const edit = editManager.manage({
      action: "save",
      connection: { ...original, api_key: "NEW_KEY" },
    });
    const outcome = edit.then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
    if (order === "add-first") await ready;
    else await edit;
    const added = await manager.manage({
      action: "save",
      connection: { ...common, api_key: "NEW_KEY", endpoint: "ep-added" },
    });
    const disk = await readFile(path.join(home, "config.json"), "utf8");
    release();
    const result = await outcome;
    if (order === "add-first") {
      expect("error" in result && result.error).toBeInstanceOf(Error);
      expect("error" in result && String(result.error)).toMatch(/identity.*conflict/i);
      expect(store.get().arkConnections["ark-a"]).toEqual(original);
      expect(await readFile(path.join(home, "config.json"), "utf8")).toBe(disk);
    } else {
      expect(added.connectionId).toBe("ark-a");
      expect(added.reused).toBe(true);
    }
    expect(
      Object.keys(normalizeArkConnections(store.get().arkConnections).connections),
    ).toHaveLength(order === "add-first" ? 2 : 1);
  },
);

test.each(
  (["codex", "opencode", "claude", "traecli"] as const).flatMap((agent) =>
    (["save", "rename-provider", "rename-model"] as const).map((action) => ({ agent, action })),
  ),
)(
  "migrated $agent aliases are not selectable but every old ref launches/resumes/imports via $action",
  async ({ agent, action }) => {
    const { home, store, manager } = await setup();
    // Seed an actual pre-migration store, not a duplicate created through the fixed save API.
    const originals = Object.fromEntries(
      ["ark-a", "ark-z"].map((id) => [
        id,
        normalizeArkConnection({
          ...common,
          id,
          agents: [agent],
          models: {
            first: { endpoint: id === "ark-a" ? "ep-first" : "ep-second" },
            second: { endpoint: id === "ark-a" ? "ep-second" : "ep-first" },
          },
          defaultModelId: "first",
        }),
      ]),
    );
    await store.patch(arkConfigPatch(home, store.get(), originals));
    const oldCommand = store.get().providers[`ark-z-${agent}`]!.command;
    const unavailable = vi.fn(async () => {
      throw new Error("offline");
    });
    if (action === "save") {
      await manager.manage({ action, connection: { ...common, agents: [agent] } });
    } else {
      const offline = new ArkConnectionManager(home, store, {
        credential: unavailable,
        executable: unavailable,
        verify: unavailable,
      });
      await offline.manage({
        action,
        connectionId: "ark-z",
        ...(action === "rename-model" ? { modelId: "first" } : {}),
        name: "Renamed",
      });
      expect(unavailable).not.toHaveBeenCalled();
    }
    expect(Object.keys(store.get().arkConnections)).toEqual(["ark-a"]);
    expect(store.get().providers[`ark-z-${agent}`]!.command).toEqual(oldCommand);
    const persisted = loadPersistedConfig(home);
    const overrides = persisted.agents!.providers!;
    const registry = buildProviderRegistry(createTestLogger(), { providerOverrides: overrides });
    expect(registry[`ark-z-${agent}`]!.enabled).toBe(true);
    expect(
      (await registry[`ark-z-${agent}`]!.fetchCatalog({ scope: "global" })).models,
    ).toHaveLength(2);
    const calls: Array<{
      provider: string;
      model: string | undefined;
      endpoint: string | undefined;
    }> = [];
    const clients = Object.fromEntries(
      ["ark-a", "ark-z"].map((id) => {
        const provider = `${id}-${agent}`;
        const client = createTestAgentClient(provider);
        const create = client.createSession.bind(client),
          resume = client.resumeSession.bind(client);
        client.createSession = async (config, launch, options) => {
          calls.push({
            provider,
            model: config.model,
            endpoint: arkAgentModel(launch?.env ?? {})?.endpoint,
          });
          return create(config, launch, options);
        };
        client.resumeSession = async (handle, config, launch, options) => {
          calls.push({
            provider,
            model: config?.model,
            endpoint: arkAgentModel(launch?.env ?? {})?.endpoint,
          });
          return resume(handle, config, launch, options);
        };
        client.importSession = async (request, context) =>
          importSessionFromPersistence({
            provider,
            request,
            context,
            config: { model: request.model },
            resumeSession: client.resumeSession.bind(client),
          });
        return [provider, client];
      }),
    );
    const snapshots = new ProviderSnapshotManager({
      logger: createTestLogger(),
      providerOverrides: overrides,
      extraClients: clients,
    });
    cleanups.push(() => snapshots.shutdown());
    const changes: string[][] = [];
    snapshots.on("change", ({ current }) =>
      changes.push(current.records.map(({ entry }) => entry.provider)),
    );
    const provider = `ark-z-${agent}`;
    expect((await snapshots.getProvider({ provider, wait: true })).enabled).toBe(true);
    expect(
      (await snapshots.listProviders({ wait: true, providers: [`ark-a-${agent}`, provider] })).map(
        (entry) => entry.provider,
      ),
    ).toEqual([`ark-a-${agent}`]);
    expect(
      snapshots
        .getSnapshot(home)
        .records.filter(({ entry }) => entry.provider.startsWith("ark-"))
        .map(({ entry }) => entry.provider),
    ).toEqual([`ark-a-${agent}`]);
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.flat()).not.toContain(provider);
    const gateway = new ArkProjectGateway({
      enabled: () => true,
      authorize: vi.fn(async () => ({ allowed: true })) as never,
      credential: async () => ({ status: "found", value: "fixture-secret" }),
    });
    cleanups.push(async () => gateway.close());
    const factory = await launchFactory({
      config: { paseoHome: home },
      daemonConfigStore: store,
      arkGateway: gateway,
      workspaceRegistry: { get: async () => null },
      projectRegistry: { get: async () => null },
      createProjectToolAuditLaunchContext: () => ({ env: {} }),
      resolvePaseoCliExecutablePath: () => undefined,
      createConfiguredAgentHooksLaunchContext: () => undefined,
      projectNetworkEnforcer: {},
      prepareManagedClaudeModel: vi.fn(),
      prepareProjectAgentNetworkEnvironment: async () => ({}),
    });
    const storage = new AgentStorage(path.join(home, "agents"), createTestLogger());
    const agents = new AgentManager({
      ...snapshots.getAgentManagerProviderState(),
      registry: storage,
      logger: createTestLogger(),
      projectToolAuditLaunchContextFactory: factory,
    });
    cleanups.push(async () => {
      for (const entry of agents.listAgents()) await agents.closeAgent(entry.id);
    });
    for (const [local, endpoint] of [
      ["first", "ep-second"],
      ["second", "ep-first"],
    ]) {
      const model = agent === "opencode" ? `paseo-ark/${local}` : local;
      expect(
        resolveArkModel({
          connections: store.get().arkConnections,
          connectionId: "ark-z",
          agent,
          providerId: provider,
          modelId: model,
        }).connection.endpoint,
      ).toBe(endpoint);
      const created = await agents.createAgent({ provider, cwd: home, model }, undefined, {});
      const persistence = agents.getAgent(created.id)!.persistence!;
      await agents.closeAgent(created.id);
      await agents.resumeAgentFromPersistence(
        persistence,
        { provider, cwd: home, model },
        created.id,
      );
      await agents.closeAgent(created.id);
      await agents.importProviderSession({
        provider,
        providerHandleId: persistence.sessionId,
        cwd: home,
        model,
      });
      expect(calls.slice(-3)).toEqual([
        { provider, model, endpoint },
        { provider, model, endpoint },
        { provider, model: agent === "opencode" ? local : model, endpoint },
      ]);
      expect((await storage.get(created.id))!.config!.model).toBe(model);
    }
    expect(
      resolveArkModel({
        connections: store.get().arkConnections,
        connectionId: "ark-z",
        agent,
        providerId: provider,
      }).connection.endpoint,
    ).toBe("ep-second");
  },
);

test.each(["save", "rename-provider", "rename-model"] as const)(
  "live migration removes aliases from public transitions without losing executable lookup via %s",
  async (action) => {
    const { home, store, manager } = await setup();
    const boundAgents = ["codex", "opencode", "claude", "traecli"] as const;
    const originals = Object.fromEntries(
      ["ark-a", "ark-z"].map((id) => [
        id,
        normalizeArkConnection({
          ...common,
          id,
          agents: [...boundAgents],
          models: { first: { endpoint: "ep-first" }, second: { endpoint: "ep-second" } },
          defaultModelId: "first",
        }),
      ]),
    );
    const legacyPatch = arkConfigPatch(home, store.get(), originals);
    // Historical aliases lack visibility; canonical visibility may also be stale.
    for (const [id, provider] of Object.entries(legacyPatch.providers!)) {
      if (id.startsWith("ark-a-")) provider.selectable = false;
      else delete provider.selectable;
      provider.env = { ...provider.env, KEEP_KEY: "fixture-only-key" };
      provider.models = provider.models?.map((model) =>
        Object.assign({}, model, { description: "Keep description" }),
      );
    }
    await store.patch(legacyPatch);
    const providersBefore = structuredClone(store.get().providers);
    const projects = JSON.stringify({ provider: "ark-z-codex", model: "first" });
    await writeFile(path.join(home, "projects.json"), projects);
    const nativeConfig = "keep native executable configuration";
    await writeFile(path.join(home, "native-config"), nativeConfig);
    const overrides = loadPersistedConfig(home).agents!.providers!;
    const snapshots = new ProviderSnapshotManager({
      logger: createTestLogger(),
      providerOverrides: overrides,
    });
    cleanups.push(() => snapshots.shutdown());
    expect(snapshots.getSnapshot().records.map(({ entry }) => entry.provider)).toContain(
      "ark-z-codex",
    );
    const transitions: Array<{ before: string[]; after: string[] }> = [];
    snapshots.on("change", ({ previous, current }) =>
      transitions.push({
        before: previous.records.map(({ entry }) => entry.provider),
        after: current.records.map(({ entry }) => entry.provider),
      }),
    );
    const unavailable = vi.fn(async () => {
      throw new Error("offline");
    });
    if (action === "save") {
      await manager.manage({ action, connection: common });
    } else {
      const offline = new ArkConnectionManager(home, store, {
        credential: unavailable,
        executable: unavailable,
        verify: unavailable,
      });
      await offline.manage({
        action,
        connectionId: "ark-z",
        ...(action === "rename-model" ? { modelId: "second" } : {}),
        name: "Renamed",
      });
      expect(unavailable).not.toHaveBeenCalled();
    }
    snapshots.applyMutableProviderConfig(store.get().providers);
    expect(
      transitions.some(
        ({ before, after }) => before.includes("ark-z-codex") && !after.includes("ark-z-codex"),
      ),
    ).toBe(true);
    expect(snapshots.getSnapshot().records.map(({ entry }) => entry.provider)).not.toContain(
      "ark-z-codex",
    );
    expect((await snapshots.getProvider({ provider: "ark-z-codex", wait: true })).enabled).toBe(
      true,
    );
    const persisted = loadPersistedConfig(home).agents!.providers!;
    expect(
      (
        await snapshots.listProviders({
          wait: true,
          providers: boundAgents.flatMap((agent) => [`ark-a-${agent}`, `ark-z-${agent}`]),
        })
      )
        .map((entry) => entry.provider)
        .sort(),
    ).toEqual(boundAgents.map((agent) => `ark-a-${agent}`).sort());
    expect(Object.keys(store.get().arkConnections)).toEqual(["ark-a"]);
    expect(await readFile(path.join(home, "projects.json"), "utf8")).toBe(projects);
    expect(await readFile(path.join(home, "native-config"), "utf8")).toBe(nativeConfig);
    for (const agent of boundAgents) {
      const canonical = `ark-a-${agent}`,
        alias = `ark-z-${agent}`;
      expect(persisted[canonical]!.selectable).toBe(true);
      expect(persisted[alias]!.selectable).toBe(false);
      expect(snapshots.getSnapshot().records.map(({ entry }) => entry.provider)).toContain(
        canonical,
      );
      expect(snapshots.getSnapshot().records.map(({ entry }) => entry.provider)).not.toContain(
        alias,
      );
      expect((await snapshots.getProvider({ provider: alias, wait: true })).enabled).toBe(true);
      if (action !== "save") {
        for (const id of [canonical, alias]) {
          const previous = providersBefore[id]!;
          expect(store.get().providers[id]).toEqual({
            ...previous,
            selectable: id === canonical,
            ...(action === "rename-provider"
              ? { label: `${ARK_AGENT_LABELS[agent]} · Renamed` }
              : {}),
            models: previous.models?.map((model) =>
              action === "rename-model" && model.id.endsWith("second")
                ? Object.assign({}, model, { label: "Renamed" })
                : model,
            ),
          });
        }
      }
    }
  },
);
