import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { DaemonConfigStore } from "../daemon-config-store.js";
import { ArkConnectionManager } from "./ark-connection-manager.js";
import { ArkRuntimeLedger } from "./ark-runtime-ledger.js";
import { loadPersistedConfig } from "../persisted-config.js";
import {
  normalizeArkConnection,
  normalizeArkConnections,
} from "@getpaseo/protocol/ark-model-normalization";
import type { ArkConnectionInput } from "@getpaseo/protocol/ark-models";
import { ArkConnectionSchema } from "@getpaseo/protocol/ark-models";
import { arkConfigPatch, resolveArkOperation } from "./ark-manager-config.js";
import { resolveArkModel } from "./ark-model-resolver.js";
import { verifyModelConnection } from "../model-gateway/verification.js";
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});
const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const dirs: string[] = [];
afterEach(async () => {
  vi.mocked(rename).mockReset();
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
test.each(
  (["codex", "traecli"] as const).flatMap((agent) =>
    [true, false].map((inferred) => ({ agent, inferred })),
  ),
)(
  "$agent model context edits survive runtime thinking defaults ($inferred) and disk reload",
  async ({ agent, inferred }) => {
    const { manager, store, home } = await setup();
    const endpoint = "ep-20261214193227-fjkqw";
    const created = await manager.manage({
      action: "save",
      target: "provider",
      connection: {
        ...input,
        agents: [agent],
        defaultModelId: endpoint,
        models: {
          [endpoint]: { endpoint, name: "deepseek-v4-1-flash", agents: [agent] },
        },
      },
    });
    const id = created.connectionId!;
    const persisted = loadPersistedConfig(home);
    delete persisted.agents!.providers![`${id}-${agent}`].models![0].thinkingOptions;
    await writeFile(path.join(home, "config.json"), JSON.stringify(persisted));
    // Startup adds inferred capabilities to the runtime without rewriting old configuration.
    const runtime = structuredClone(store.get());
    if (!inferred) delete runtime.providers[`${id}-${agent}`].models![0].thinkingOptions;
    const reloadedStore = new DaemonConfigStore(home, runtime);
    const reloadedManager = new ArkConnectionManager(home, reloadedStore, {
      credential: async () => ({ status: "found", value: "must-never-persist" }),
      executable: async (name) => `/bin/${name}`,
      verify: async () => ({ model: "deepseek-v4-1-flash", source: "response" }),
    });
    const before = structuredClone(reloadedStore.get().arkConnections[id]!);
    const connection = structuredClone(before);
    connection.models![endpoint].contextWindow = 256000;
    connection.contextWindow = 256000;
    const saved = await reloadedManager.manage({
      action: "save",
      target: "model",
      modelId: endpoint,
      connection,
      expectedConnection: before,
    });
    expect(saved.connections[id].models![endpoint].contextWindow).toBe(256000);
    expect(
      loadPersistedConfig(home).daemon!.arkConnections![id].models![endpoint].contextWindow,
    ).toBe(256000);
    await reloadedManager.manage({
      action: "save",
      target: "provider",
      connection: saved.connections[id],
    });
    expect(
      loadPersistedConfig(home).daemon!.arkConnections![id].models![endpoint].contextWindow,
    ).toBe(256000);
    const changed = loadPersistedConfig(home);
    changed.agents!.providers![`${id}-${agent}`].models![0].thinkingOptions = [];
    const bytes = JSON.stringify(changed);
    await writeFile(path.join(home, "config.json"), bytes);
    await expect(
      reloadedManager.manage({
        action: "save",
        target: "provider",
        connection: saved.connections[id],
      }),
    ).rejects.toThrow("changed on disk");
    expect(await readFile(path.join(home, "config.json"), "utf8")).toBe(bytes);
  },
);
test("Agent test and save register only the selected local model before verification", async () => {
  const { manager, store, home } = await setup();
  const created = await manager.manage({
    action: "save",
    target: "provider",
    connection: {
      ...input,
      models: {
        first: { endpoint: "first", agents: ["codex"] },
        second: { endpoint: "second", agents: ["codex"] },
      },
    },
  });
  const before = store.get().arkConnections[created.connectionId!]!;
  const connection = structuredClone(before);
  connection.models!.second.agentSettings = { codex: { proxy: { mode: "local" } } };
  const gatewayModule = await import("../model-gateway/service.js");
  const service = new gatewayModule.ModelGatewayService({ directory: path.join(home, "gateway") });
  const registered = vi.spyOn(service, "registerRoutes").mockResolvedValue({} as never);
  const getter = vi.spyOn(gatewayModule, "getModelGatewayService").mockReturnValue(service);
  try {
    await manager.manage({
      action: "test",
      target: "agent",
      modelId: "second",
      agent: "codex",
      connection,
      expectedConnection: before,
    });
    expect(registered).toHaveBeenCalledWith([
      expect.objectContaining({
        alias: before.id + "/second",
        model: "second",
        apiKey: "must-never-persist",
      }),
    ]);
    expect(store.get().arkConnections[before.id]).toEqual(before);
    await manager.manage({
      action: "save",
      target: "agent",
      modelId: "second",
      agent: "codex",
      connection,
      expectedConnection: before,
    });
    expect(registered).toHaveBeenCalledTimes(4);
    expect(
      store.get().arkConnections[before.id]!.models!.second.agentSettings!.codex!.proxy!.mode,
    ).toBe("local");
  } finally {
    getter.mockRestore();
  }
});
test("local Agent verification saves upstream identity and retains it after reload", async () => {
  const { manager, store, home } = await setup();
  const created = await manager.manage({
    action: "save",
    target: "provider",
    connection: {
      ...input,
      agents: ["claude"],
      addTerminal: false,
      defaultModelId: "stable",
      models: {
        stable: {
          endpoint: "ep-deepseek",
          name: "DeepSeek 展示名",
          agents: ["claude"],
          agentSettings: { claude: { proxy: { mode: "local" }, addTerminal: false } },
        },
        sibling: {
          endpoint: "ep-other",
          metadata: { model: "other-api-model", source: "response" },
          agents: [],
        },
      },
    },
  });
  const id = created.connectionId!;
  const alias = id + "/ep-deepseek";
  const legacy = structuredClone(store.get().arkConnections[id]!);
  legacy.models!.stable.metadata = {
    model: alias,
    source: "response",
    reasoningEfforts: ["low", "high"],
    inputModalities: ["text", "image"],
  };
  await store.patch({ arkConnections: { [id]: legacy } });
  const before = structuredClone(store.get().arkConnections[id]!);
  const gatewayModule = await import("../model-gateway/service.js");
  const transportModule = await import("../model-gateway/transport.js");
  const service = new gatewayModule.ModelGatewayService({ directory: path.join(home, "gateway") });
  const registered = vi.spyOn(service, "registerRoutes").mockResolvedValue({} as never);
  const getter = vi.spyOn(gatewayModule, "getModelGatewayService").mockReturnValue(service);
  const transport = vi.spyOn(transportModule, "resolveModelTransport").mockResolvedValue({
    baseUrl: "http://127.0.0.1:4000/v1",
    token: "proxy-secret",
    endpoint: alias,
  });
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
    Response.json({
      model: String(url).startsWith("http://127.0.0.1:") ? alias : "deepseek-v4-1-flash-260910",
      output_text: "PASEO_MODEL_CONNECTION_OK",
    }),
  );
  const realManager = new ArkConnectionManager(home, store, {
    credential: async () => ({ status: "found", value: "upstream-secret" }),
    executable: async () => "/bin/claude",
    verify: verifyModelConnection,
  });
  try {
    const operation = {
      target: "agent" as const,
      connectionId: id,
      modelId: "stable",
      agent: "claude" as const,
    };
    const tested = await realManager.manage({ ...operation, action: "test" });
    expect(tested.diagnostic?.model).toMatchObject({
      model: "deepseek-v4-1-flash-260910",
      source: "response",
      reasoningEfforts: ["low", "high"],
      inputModalities: ["text", "image"],
    });
    expect(store.get().arkConnections[id]).toEqual(before);
    const saved = await realManager.manage({ ...operation, action: "save", connection: before });
    expect(saved.connections[id]!.models!.stable.metadata).toEqual(tested.diagnostic!.model);
    expect(saved.connections[id]!.models!.stable.name).toBe("DeepSeek 展示名");
    expect(saved.connections[id]!.models!.sibling).toEqual(before.models!.sibling);
    const reopened = loadPersistedConfig(home).daemon!.arkConnections![id]!;
    expect(reopened.models!.stable.metadata).toEqual(tested.diagnostic!.model);
    expect(reopened.metadata?.model).toBe("deepseek-v4-1-flash-260910");
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(registered).toHaveBeenCalledTimes(4);
    expect(registered.mock.calls.at(-1)![0][0]).toMatchObject({
      supportsVision: true,
      supportsReasoning: true,
    });
    expect(transport).toHaveBeenCalledWith(
      expect.objectContaining({ proxy: { mode: "local" }, agents: ["claude"] }),
      "claude",
    );
  } finally {
    getter.mockRestore();
    transport.mockRestore();
    fetchMock.mockRestore();
  }
});

async function seedHistoricalConnection(
  store: DaemonConfigStore,
  home: string,
  connection: ArkConnectionInput & { id: string },
) {
  const connections = Object.fromEntries(
    Object.entries({ ...store.get().arkConnections, [connection.id]: connection }).map(
      ([id, entry]) => [id, normalizeArkConnection(ArkConnectionSchema.parse({ ...entry, id }))],
    ),
  );
  await store.patch(arkConfigPatch(home, store.get(), connections));
}
test("Agent edit isolates route and terminals; removal preserves model and siblings", async () => {
  const { manager, store } = await setup(true);
  const created = await manager.manage({
    action: "save",
    target: "provider",
    connection: {
      ...input,
      agents: ["codex", "claude"],
      models: {
        a: { endpoint: "ep-a", agents: ["codex", "claude"] },
        b: { endpoint: "ep-b", agents: ["codex"] },
      },
    },
  });
  const id = created.connectionId!;
  const before = store.get().arkConnections[id]!;
  await manager.manage({
    action: "save",
    target: "agent",
    connection: {
      ...before,
      models: {
        ...before.models,
        a: {
          ...before.models!.a,
          agentSettings: {
            codex: { addTerminal: false, proxy: { mode: "direct" } },
            claude: {
              addTerminal: true,
              proxy: {
                mode: "external",
                base_url: "http://localhost:4800/v1",
                api_key: "PROXY_KEY",
              },
            },
          },
        },
      },
    },
    modelId: "a",
    agent: "codex",
    expectedConnection: before,
  });
  const current = store.get().arkConnections[id]!;
  expect(
    resolveArkModel({
      connections: { [id]: current },
      connectionId: id,
      modelId: "a",
      agent: "claude",
    }).connection.proxy?.mode,
  ).toBe("external");
  expect(
    resolveArkModel({
      connections: { [id]: current },
      connectionId: id,
      modelId: "b",
      agent: "codex",
    }).connection.proxy,
  ).toEqual(before.proxy ?? { mode: "direct" });
  const terminals = store.get().terminalProfiles!.filter((entry) => entry.arkConnectionId === id);
  expect(terminals.some((entry) => entry.id === `${id}-codex-a-terminal`)).toBe(false);
  expect(
    terminals.find((entry) => entry.id === `${id}-claude-a-terminal`)?.args?.slice(-2),
  ).toEqual(["--model", "a"]);
  expect(terminals.find((entry) => entry.id === `${id}-claude-a-terminal`)?.icon).toBe("claude");
  await manager.manage({
    action: "remove-agent",
    connectionId: id,
    modelId: "a",
    agent: "claude",
    expectedConnection: current,
  });
  expect(store.get().arkConnections[id]!.models!.a.agents).toEqual(["codex"]);
  expect(store.get().arkConnections[id]!.models!.b).toEqual(current.models!.b);
  expect(() =>
    resolveArkModel({
      connections: store.get().arkConnections,
      connectionId: id,
      modelId: "a",
      agent: "claude",
    }),
  ).toThrow();
});
test("rejects a stale UI baseline against latest configuration inside the real queue", async () => {
  const { manager, store, home } = await setup();
  const created = await manager.manage({
    action: "save",
    connection: {
      ...input,
      models: { a: { endpoint: "ep-a" }, b: { endpoint: "ep-b" } },
      defaultModelId: "a",
    },
  });
  const id = created.connectionId!;
  const baseline = structuredClone(store.get().arkConnections[id]!);
  await manager.manage({ action: "remove", connectionId: id, modelId: "b" });
  await manager.manage({
    action: "save",
    connection: {
      ...store.get().arkConnections[id]!,
      models: { ...store.get().arkConnections[id]!.models, c: { endpoint: "ep-c" } },
    },
  });
  const latest = structuredClone(store.get());
  const disk = await readFile(path.join(home, "config.json"), "utf8");
  let release!: () => void;
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const blocker = store.patch(async () => {
    entered();
    await held;
    return {};
  });
  await ready;
  const stale = manager.manage({
    action: "save",
    connection: { ...baseline, providerName: "My input" },
    expectedConnection: baseline,
  });
  const rejected = expect(stale).rejects.toThrow("changed");
  release();
  await blocker;
  await rejected;
  expect(store.get()).toEqual(latest);
  expect(await readFile(path.join(home, "config.json"), "utf8")).toBe(disk);
  const saved = await manager.manage({
    action: "save",
    connection: { ...latest.arkConnections[id]!, providerName: "Fresh input" },
    expectedConnection: latest.arkConnections[id]!,
  });
  expect(Object.keys(saved.connections[id]!.models!)).toEqual(["a", "c"]);
});
test("migration retains each old provider default while explicit canonical edits still update", async () => {
  const { manager, store, home } = await setup();
  for (const [id, prefix, defaultModelId] of [
    ["ark-a", "", "first"],
    ["ark-z", "old-", "old-second"],
  ]) {
    await seedHistoricalConnection(store, home, {
      ...input,
      id,
      agents: ["codex", "opencode"],
      defaultModelId,
      models: {
        [prefix + "first"]: { endpoint: "ep-example" },
        [prefix + "second"]: { endpoint: "ep-second" },
      },
    });
  }
  const oldCommand = store.get().providers["ark-z-codex"]!.command;
  await store.patch({
    providers: {
      "ark-z-opencode": {
        models: [
          { id: "paseo-ark/old-first", label: "First", isDefault: true },
          { id: "paseo-ark/old-second", label: "Second", isDefault: false },
        ],
      },
    },
  });
  await manager.manage({ action: "save", connection: input });
  for (const defaultModelId of ["first", "second", "first"]) {
    await manager.manage({
      action: "save",
      connection: { ...store.get().arkConnections["ark-a"]!, defaultModelId },
    });
    const persisted = loadPersistedConfig(home);
    for (const agent of ["codex", "opencode"]) {
      const prefix = agent === "opencode" ? "paseo-ark/" : "";
      for (const [id, selected] of [
        ["ark-a", defaultModelId],
        ["ark-z", agent === "opencode" ? "old-first" : "old-second"],
      ]) {
        expect(
          store
            .get()
            .providers[`${id}-${agent}`]!.models!.filter((model) => model.isDefault)
            .map((model) => model.id),
        ).toEqual([prefix + selected]);
        expect(
          persisted
            .agents!.providers![`${id}-${agent}`]!.models!.filter((model) => model.isDefault)
            .map((model) => model.id),
        ).toEqual([prefix + selected]);
      }
      expect(
        resolveArkModel({
          connections: store.get().arkConnections,
          connectionId: "ark-z",
          agent: agent as "codex" | "opencode",
        }).modelId,
      ).toBe(agent === "opencode" ? "first" : "second");
    }
  }
  expect(store.get().providers["ark-z-codex"]!.command).toEqual(oldCommand);
});
test("migration persists canonical identities and executable aliases, reports conflicts, and removes only owned aliases", async () => {
  const { manager, store, home } = await setup();
  await seedHistoricalConnection(store, home, {
    ...input,
    id: "ark-a",
    providerName: "Canonical",
    name: "First",
  });
  await seedHistoricalConnection(store, home, {
    ...input,
    id: "ark-z",
    providerName: "Other",
    name: "Second",
    contextWindow: 64000,
  });
  const project = JSON.stringify({ provider: "ark-z-codex", model: "ep-example" });
  await writeFile(path.join(home, "projects.json"), project);
  const migrated = await manager.manage({ action: "save", connection: input });
  expect(Object.keys(migrated.connections)).toEqual(["ark-a"]);
  expect(migrated.diagnostic!.warnings.join(" ")).toContain("provider-name conflict");
  expect(migrated.diagnostic!.agents[0]!.providerId).toBe("ark-a-codex");
  expect(migrated.connections["ark-a"]!.legacyAliases!.connectionIds).toContain("ark-z");
  expect(migrated.connections["ark-a"]!.legacyAliases!.modelRefs).toContainEqual(
    expect.objectContaining({
      connectionId: "ark-z",
      modelId: "ep-example",
      targetModelId: "ep-example",
    }),
  );
  expect(store.get().providers["ark-z-codex"]!.command).toBeDefined();
  expect(store.get().terminalProfiles!.some((entry) => entry.arkConnectionId === "ark-z")).toBe(
    true,
  );
  const oldCommand = store.get().providers["ark-z-codex"]!.command;
  await manager.manage({
    action: "rename-model",
    connectionId: "ark-z",
    modelId: "ep-example",
    name: "Offline",
  });
  expect(store.get().providers["ark-z-codex"]!.models![0]!.label).toBe("Offline");
  expect(store.get().providers["ark-z-codex"]!.command).toEqual(oldCommand);
  await manager.manage({ action: "remove", connectionId: "ark-z", modelId: "ep-example" });
  expect(store.get().providers["ark-z-codex"]!.command).toBeUndefined();
  expect(store.get().providers["ark-z-codex"]!.models).toEqual([]);
  await manager.manage({ action: "remove", connectionId: "ark-a" });
  expect(Object.keys(store.get().providers)).toEqual(["custom"]);
  expect(await readFile(path.join(home, "projects.json"), "utf8")).toBe(project);
  expect(
    JSON.parse(await readFile(path.join(home, "config.json"), "utf8")).daemon.arkConnections,
  ).toEqual({});
});
test("default remove never touches Agent artifacts; agent scope removes only matching inactive model artifacts", async () => {
  const { manager, store, home } = await setup();
  const first = await manager.manage({ action: "save", connection: input });
  const id = first.connectionId!;
  await manager.manage({ action: "save", connection: { ...input, endpoint: "ep-second" } });
  const ledger = new ArkRuntimeLedger(home);
  const directory = path.join(home, "ark", "runtime", "test");
  await mkdir(directory, { recursive: true });
  const owned = path.join(directory, "owned.json");
  const shared = path.join(directory, "shared.json");
  const otherAgent = path.join(directory, "claude.json");
  for (const file of [owned, shared, otherAgent]) await writeFile(file, "private", { mode: 0o600 });
  for (const [file, agent, modelIds] of [
    [owned, "codex", ["ep-example"]],
    [shared, "codex", ["ep-example", "ep-second"]],
    [otherAgent, "claude", ["ep-example"]],
  ] as const)
    await ledger.register({
      connectionId: id,
      modelIds: [...modelIds],
      agent,
      state: "inactive",
      files: [file],
    });
  await expect(
    manager.manage({ action: "remove", connectionId: id, scope: "agent", agent: "opencode" }),
  ).rejects.toThrow("not bound");
  await manager.manage({ action: "remove", connectionId: id, modelId: "ep-second" });
  expect(await readFile(shared, "utf8")).toBe("private");
  const result = await manager.manage({
    action: "remove",
    connectionId: id,
    modelId: "ep-example",
    scope: "agent",
    agent: "codex",
  });
  await expect(readFile(owned)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(shared, "utf8")).toBe("private");
  expect(await readFile(otherAgent, "utf8")).toBe("private");
  expect(result.cleanup!.warnings!.join(" ")).toContain("global configuration unchanged");
  expect(store.get().arkConnections[id]!.models).toEqual({});
});
test("OpenCode migration retains prefixed local model aliases and their executable configuration", async () => {
  const { manager, store, home } = await setup();
  for (const [id, localId] of [
    ["ark-a", "canonical"],
    ["ark-z", "retained"],
  ] as const) {
    await seedHistoricalConnection(store, home, {
      ...input,
      id,
      providerName: "Historical service",
      agents: ["opencode"],
      models: { [localId]: { endpoint: "ep-example" } },
    });
  }
  const oldProvider = store.get().providers["ark-z-opencode"]!;
  const oldTerminal = store
    .get()
    .terminalProfiles!.find((entry) => entry.id === "ark-z-opencode-terminal")!;
  await manager.manage({ action: "save", connection: { ...input, agents: ["opencode"] } });
  expect(store.get().providers["ark-z-opencode"]).toMatchObject({
    command: oldProvider.command,
    enabled: true,
    shownModels: ["paseo-ark/retained"],
    models: [{ id: "paseo-ark/retained", isDefault: true }],
  });
  expect(store.get().terminalProfiles).toContainEqual(oldTerminal);
  const persisted = loadPersistedConfig(home);
  expect(persisted.agents?.providers?.["ark-z-opencode"]?.command).toEqual(oldProvider.command);
  expect(persisted.agents?.providers?.["ark-z-opencode"]?.enabled).toBe(true);
  await manager.manage({
    action: "rename-model",
    connectionId: "ark-z",
    modelId: "paseo-ark/retained",
    name: "Renamed alias model",
  });
  expect(store.get().providers["ark-z-opencode"]!.models![0]!.label).toBe("Renamed alias model");
  expect(store.get().arkConnections["ark-a"]!.models!.canonical.name).toBe("Renamed alias model");
});
test("native preclean race restores changed bytes and rejects before committing config removal", async () => {
  const { manager, store, home } = await setup();
  const saved = await manager.manage({ action: "save", connection: input });
  const id = saved.connectionId!;
  const file = path.join(home, "ark", "runtime", "test", "original.json");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "original", { mode: 0o600 });
  const registration = await new ArkRuntimeLedger(home).register({
    connectionId: id,
    modelIds: ["ep-example"],
    agent: "codex",
    state: "inactive",
    files: [file],
  });
  const ledgerBytes = await readFile(registration);
  const configBytes = await readFile(path.join(home, "config.json"));
  const before = structuredClone(store.get());
  const changed = Buffer.from([0, 255, 10, 13, 128, 42]);
  let injected = false;
  vi.mocked(rename).mockImplementation(async (source, destination) => {
    if (source === file) {
      injected = true;
      await writeFile(file, changed);
    }
    await actual.rename(source, destination);
  });
  const error = await manager
    .manage({ action: "remove", connectionId: id, scope: "agent", agent: "codex" })
    .then(
      () => undefined,
      (failure: unknown) => failure,
    );
  expect(injected).toBe(true);
  expect(await readFile(file).catch((failure) => failure.code)).toEqual(changed);
  expect(await readFile(registration)).toEqual(ledgerBytes);
  expect(await readFile(path.join(home, "config.json"))).toEqual(configBytes);
  expect(store.get()).toEqual(before);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toMatch(/changed during cleanup/i);
});
test("native cleanup rolls back inside the store queue on apply failure and preserves a concurrent replacement", async () => {
  const { manager, store, home } = await setup();
  const saved = await manager.manage({ action: "save", connection: input });
  const id = saved.connectionId!;
  const directory = path.join(home, "ark", "runtime", "test");
  await mkdir(directory, { recursive: true });
  const original = path.join(directory, "original.json");
  const changed = path.join(directory, "changed.json");
  for (const file of [original, changed]) await writeFile(file, "original", { mode: 0o600 });
  const ledger = new ArkRuntimeLedger(home);
  await ledger.register({
    connectionId: id,
    modelIds: ["ep-example"],
    agent: "codex",
    state: "inactive",
    files: [original, changed],
  });
  const before = await readFile(path.join(home, "config.json"), "utf8");
  const apply = vi.spyOn(store as never, "applyReplacement" as never).mockImplementation(() => {
    writeFileSync(changed, "external");
    throw new Error("runtime apply failed");
  });
  await expect(
    manager.manage({ action: "remove", connectionId: id, scope: "agent", agent: "codex" }),
  ).rejects.toThrow("runtime apply failed");
  apply.mockRestore();
  expect(await readFile(original, "utf8")).toBe("original");
  expect(await readFile(changed, "utf8")).toBe("external");
  expect(await readFile(path.join(home, "config.json"), "utf8")).toBe(before);
  expect(store.get().arkConnections[id]).toBeDefined();
});
test("agent cleanup preserves a file shared with a retained inactive model", async () => {
  const { manager, home } = await setup();
  const saved = await manager.manage({ action: "save", connection: input });
  const id = saved.connectionId!;
  await manager.manage({ action: "save", connection: { ...input, endpoint: "ep-retained" } });
  const file = path.join(home, "ark", "runtime", "shared", "config");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "retained", { mode: 0o600 });
  const ledger = new ArkRuntimeLedger(home);
  for (const modelId of ["ep-example", "ep-retained"])
    await ledger.register({
      connectionId: id,
      modelIds: [modelId],
      agent: "codex",
      state: "inactive",
      files: [file],
    });
  const result = await manager.manage({
    action: "remove",
    connectionId: id,
    modelId: "ep-example",
    scope: "agent",
    agent: "codex",
  });
  expect(await readFile(file, "utf8")).toBe("retained");
  expect(result.cleanup!.warnings!.join(" ")).toMatch(/shared/i);
});
test("continuous and concurrent adds reuse stable models and merge Agent bindings on disk", async () => {
  const { manager, store, home } = await setup();
  const first = await manager.manage({
    action: "save",
    connection: { ...input, name: "Original", providerName: "Service", agents: ["codex"] },
  });
  const id = Object.keys(first.connections)[0]!;
  const modelId = Object.keys(first.connections[id]!.models!)[0]!;
  const originalMetadata = first.connections[id]!.models![modelId]!.metadata;
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      manager.manage({
        action: "save",
        connection: {
          ...input,
          name: "Changed",
          providerName: "Other",
          base_url: "https://ARK-cn-beijing.bytedance.net:443/api/v3///",
          agents: ["claude"],
        },
      }),
    ),
  );
  expect(results.every((result) => result.reused && result.connectionId === id)).toBe(true);
  expect(Object.keys(store.get().arkConnections)).toEqual([id]);
  const connection = store.get().arkConnections[id]!;
  expect(connection.providerName).toBe("Service");
  expect(connection.models![modelId]).toMatchObject({
    name: "Original",
    metadata: originalMetadata,
    agents: ["codex", "claude"],
  });
  expect(Object.keys(store.get().providers).sort()).toEqual(
    [`${id}-claude`, `${id}-codex`, "custom"].sort(),
  );
  const disk = JSON.parse(await readFile(path.join(home, "config.json"), "utf8"));
  expect(disk.daemon.arkConnections).toEqual(store.get().arkConnections);
});
test("connectionId-only edit preserves the ID and does not become an idempotent add", async () => {
  const { manager, store } = await setup();
  const first = await manager.manage({ action: "save", connection: input });
  const id = first.connectionId!;
  const edited = await manager.manage({
    action: "save",
    connectionId: id,
    connection: { ...input, endpoint: "ep-edited" },
  });
  expect(edited.connectionId).toBe(id);
  expect(edited.reused).toBe(false);
  expect(Object.keys(store.get().arkConnections)).toEqual([id]);
  expect(store.get().arkConnections[id]!.endpoint).toBe("ep-edited");
});
test("explicit canonical and old-alias edits retain restoration mappings without becoming adds", async () => {
  const { manager, store, home } = await setup();
  for (const id of ["ark-a", "ark-z"])
    await seedHistoricalConnection(store, home, { ...input, id });
  await manager.manage({ action: "save", connection: input });
  const aliases = store.get().arkConnections["ark-a"]!.legacyAliases;
  const command = store.get().providers["ark-z-codex"]!.command;
  for (const connectionId of ["ark-a", "ark-z"]) {
    const result = await manager.manage({
      action: "save",
      connectionId,
      connection: { ...input, name: "Edited", providerName: "Edited service" },
    });
    expect(result.connectionId).toBe("ark-a");
    expect(result.reused).toBe(false);
    expect(Object.keys(result.connections)).toEqual(["ark-a"]);
    expect(result.connections["ark-a"]!.legacyAliases).toEqual(aliases);
    expect(store.get().providers["ark-z-codex"]!.command).toEqual(command);
    expect(store.get().providers["ark-z-codex"]!.models![0]!.label).toBe("Edited");
  }
  const persisted = JSON.parse(await readFile(path.join(home, "config.json"), "utf8"));
  expect(persisted.daemon.arkConnections["ark-a"].legacyAliases).toEqual(aliases);
  expect(persisted.agents.providers["ark-z-codex"].command).toEqual(command);
});
test.each(["connectionId", "connection.id"])(
  "pre-migration old-ID edit via %s persists one canonical connection and retains executable references",
  async (idField) => {
    const { manager, store, home } = await setup();
    for (const id of ["ark-a", "ark-z"])
      await seedHistoricalConnection(store, home, {
        ...input,
        id,
        agents: ["codex", "opencode"],
        providerName: "Original service",
        defaultModelId: "first",
        models: {
          first: { endpoint: "ep-example", name: "First" },
          second: { endpoint: "ep-second", name: "Second" },
        },
      });
    const before = loadPersistedConfig(home);
    expect(Object.keys(before.daemon!.arkConnections!)).toEqual(["ark-a", "ark-z"]);
    const old = store.get().arkConnections["ark-z"]!;
    const project = JSON.stringify({
      provider: "ark-z-opencode",
      model: "paseo-ark/second",
      terminalProfileId: "ark-z-opencode-terminal",
    });
    await writeFile(path.join(home, "projects.json"), project);
    const edited = {
      ...old,
      id: undefined,
      providerName: "Edited service",
      defaultModelId: "second",
      models: {
        first: { endpoint: "ep-example", name: "Edited first" },
        second: { endpoint: "ep-second", name: "Edited second", contextWindow: 64000 },
        third: { endpoint: "ep-third", name: "Added third" },
      },
    };
    const result = await manager.manage({
      action: "save",
      ...(idField === "connectionId" ? { connectionId: "ark-z" } : {}),
      connection: { ...edited, ...(idField === "connection.id" ? { id: "ark-z" } : {}) },
    });
    expect(result.connectionId).toBe("ark-a");
    expect(result.reused).toBe(false);
    expect(Object.keys(result.connections)).toEqual(["ark-a"]);
    expect(result.providerIds).toEqual(["ark-a-codex", "ark-a-opencode"]);
    expect(result.diagnostic!.agents.map((agent) => agent.providerId)).toEqual(result.providerIds);
    const canonical = result.connections["ark-a"]!;
    expect(canonical).toMatchObject({
      id: "ark-a",
      providerName: "Edited service",
      defaultModelId: "second",
      name: "Edited second",
      endpoint: "ep-second",
      contextWindow: 64000,
      models: edited.models,
      legacyAliases: {
        connectionIds: ["ark-a", "ark-z"],
        providerIds: ["ark-a-codex", "ark-a-opencode", "ark-z-codex", "ark-z-opencode"],
      },
    });
    expect(Object.keys(canonical.models!)).toEqual(["first", "second", "third"]);
    expect(canonical.legacyAliases!.modelRefs).toEqual(
      expect.arrayContaining(
        old.legacyAliases!.modelRefs!.map((ref) => expect.objectContaining(ref)),
      ),
    );
    const persisted = loadPersistedConfig(home);
    expect(persisted.daemon!.arkConnections).toEqual(result.connections);
    expect(store.get().arkConnections).toEqual(result.connections);
    for (const agent of ["codex", "opencode"]) {
      const providerId = `ark-z-${agent}`;
      const previous = before.agents!.providers![providerId]!;
      const provider = persisted.agents!.providers![providerId]!;
      expect(provider).toMatchObject({
        command: previous.command,
        env: previous.env,
        enabled: true,
        shownModels: previous.shownModels,
        models: previous.models!.map((model, index) =>
          Object.assign({}, model, {
            label: index === 0 ? "Edited first" : "Edited second",
            isDefault: model.isDefault,
          }),
        ),
      });
      const terminalId = `${providerId}-terminal`;
      const terminal = persisted.daemon!.terminalProfiles!.find(
        (entry) => entry.id === terminalId,
      )!;
      const previousTerminal = before.daemon!.terminalProfiles!.find(
        (entry) => entry.id === terminalId,
      )!;
      expect(terminal).toEqual({ ...previousTerminal, name: provider.label });
    }
    expect(await readFile(path.join(home, "projects.json"), "utf8")).toBe(project);
  },
);
test.each([
  ["connectionId", false],
  ["connection.id", false],
  ["connectionId", true],
  ["connection.id", true],
] as const)(
  "old-ID local model edit via %s (migrated=%s) restores canonical and retained references on disk",
  async (idField, migrated) => {
    const { manager, store, home } = await setup();
    for (const [id, prefix] of [
      ["ark-a", "canonical"],
      ["ark-z", "retained"],
    ])
      await seedHistoricalConnection(store, home, {
        ...input,
        id,
        agents: ["codex", "opencode"],
        defaultModelId: `${prefix}-first`,
        models: {
          [`${prefix}-first`]: { endpoint: "ep-example", name: "First" },
          [`${prefix}-second`]: { endpoint: "ep-second", name: "Second" },
        },
      });
    const before = loadPersistedConfig(home);
    expect(Object.keys(before.daemon!.arkConnections!)).toEqual(["ark-a", "ark-z"]);
    const old = store.get().arkConnections["ark-z"]!;
    const projects = JSON.stringify([
      { provider: "ark-a-codex", model: "canonical-second" },
      { provider: "ark-z-codex", model: "retained-second" },
      { provider: "ark-a-opencode", model: "paseo-ark/canonical-second" },
      { provider: "ark-z-opencode", model: "paseo-ark/retained-second" },
    ]);
    await writeFile(path.join(home, "projects.json"), projects);
    if (migrated) await manager.manage({ action: "save", connection: { ...old, id: undefined } });
    const result = await manager.manage({
      action: "save",
      ...(idField === "connectionId" ? { connectionId: "ark-z" } : {}),
      connection: {
        ...old,
        id: idField === "connection.id" ? "ark-z" : undefined,
        providerName: "Edited service",
        defaultModelId: "retained-second",
        models: {
          "retained-first": { endpoint: "ep-example", name: "Edited first" },
          "retained-second": { endpoint: "ep-second", name: "Edited second", contextWindow: 64000 },
          added: { endpoint: "ep-added", name: "Added model" },
        },
      },
    });
    expect(result.connectionId).toBe("ark-a");
    expect(result.reused).toBe(false);
    expect(Object.keys(result.connections)).toEqual(["ark-a"]);
    const canonical = result.connections["ark-a"]!;
    expect(Object.keys(canonical.models!)).toEqual([
      "added",
      "canonical-first",
      "canonical-second",
    ]);
    expect(canonical).toMatchObject({
      defaultModelId: "canonical-second",
      name: "Edited second",
      endpoint: "ep-second",
      contextWindow: 64000,
      models: {
        "canonical-first": { endpoint: "ep-example", name: "Edited first" },
        "canonical-second": { endpoint: "ep-second", name: "Edited second", contextWindow: 64000 },
        added: { endpoint: "ep-added", name: "Added model" },
      },
    });
    const persisted = loadPersistedConfig(home);
    expect(persisted.daemon!.arkConnections).toEqual(result.connections);
    expect(store.get().arkConnections).toEqual(result.connections);
    const normalized = normalizeArkConnections(persisted.daemon!.arkConnections!);
    for (const [connectionId, prefix] of [
      ["ark-a", "canonical"],
      ["ark-z", "retained"],
    ]) {
      for (const part of ["first", "second"]) {
        for (const modelId of [`${prefix}-${part}`, part === "first" ? "ep-example" : "ep-second"])
          expect(
            resolveArkOperation(normalized, { action: "test", connectionId, modelId }).modelId,
          ).toBe(`canonical-${part}`);
        for (const agent of ["codex", "opencode"] as const) {
          const modelId =
            agent === "opencode" ? `paseo-ark/${prefix}-${part}` : `${prefix}-${part}`;
          expect(normalized.references.modelRefs).toContainEqual(
            expect.objectContaining({
              connectionId,
              providerId: `${connectionId}-${agent}`,
              agent,
              modelId,
              targetConnectionId: "ark-a",
              targetModelId: `canonical-${part}`,
            }),
          );
          expect(
            resolveArkOperation(normalized, { action: "test", connectionId, modelId, agent })
              .modelId,
          ).toBe(`canonical-${part}`);
        }
      }
      for (const agent of ["codex", "opencode"]) {
        const providerId = `${connectionId}-${agent}`;
        const provider = persisted.agents!.providers![providerId]!;
        const previous = before.agents!.providers![providerId]!;
        expect(provider.command).toEqual(previous.command);
        expect(provider.env).toEqual(previous.env);
        expect(provider.enabled).toBe(true);
        expect(
          provider.models!.filter((model) => model.isDefault).map((model) => model.id),
        ).toEqual([
          agent === "opencode"
            ? `paseo-ark/${prefix}-${connectionId === "ark-a" ? "second" : "first"}`
            : `${prefix}-${connectionId === "ark-a" ? "second" : "first"}`,
        ]);
        expect(
          provider.models!.filter((model) => model.id.includes(prefix)).map((model) => model.label),
        ).toEqual(["Edited first", "Edited second"]);
        const terminalId = `${providerId}-terminal`;
        expect(
          persisted.daemon!.terminalProfiles!.find((entry) => entry.id === terminalId),
        ).toEqual({
          ...before.daemon!.terminalProfiles!.find((entry) => entry.id === terminalId)!,
          name: provider.label,
        });
      }
    }
    expect(await readFile(path.join(home, "projects.json"), "utf8")).toBe(projects);
  },
);
test("agent model cleanup distinguishes colliding legacy model IDs by connection owner", async () => {
  const { manager, store, home } = await setup();
  await seedHistoricalConnection(store, home, {
    ...input,
    id: "ark-a",
    models: {
      other: { endpoint: "ep-retained" },
      stable: { endpoint: "ep-example" },
    },
  });
  await seedHistoricalConnection(store, home, {
    ...input,
    id: "ark-z",
    models: { other: { endpoint: "ep-example" } },
  });
  await manager.manage({ action: "save", connection: input });
  const root = path.join(home, "ark", "runtime", "test");
  await mkdir(root, { recursive: true });
  const retained = path.join(root, "retained");
  const removed = path.join(root, "removed");
  const ledger = new ArkRuntimeLedger(home);
  for (const [connectionId, file] of [
    ["ark-a", retained],
    ["ark-z", removed],
  ] as const) {
    await writeFile(file, "private", { mode: 0o600 });
    await ledger.register({
      connectionId,
      modelIds: ["other"],
      agent: "codex",
      state: "inactive",
      files: [file],
    });
  }
  await manager.manage({
    action: "remove",
    connectionId: "ark-a",
    modelId: "stable",
    scope: "agent",
    agent: "codex",
  });
  expect(await readFile(retained, "utf8")).toBe("private");
  await expect(readFile(removed)).rejects.toMatchObject({ code: "ENOENT" });
  expect(Object.keys(store.get().arkConnections["ark-a"]!.models!)).toEqual(["other"]);
});
test("alias model removal prunes only the selected model while retaining alias launch IDs", async () => {
  const { manager, store, home } = await setup();
  await seedHistoricalConnection(store, home, {
    ...input,
    id: "ark-a",
    models: { stable: { endpoint: "ep-example" }, other: { endpoint: "ep-second" } },
    defaultModelId: "other",
  });
  await seedHistoricalConnection(store, home, { ...input, id: "ark-z" });
  await manager.manage({ action: "save", connection: input });
  expect(store.get().arkConnections["ark-a"]!.defaultModelId).toBe("other");
  await manager.manage({ action: "remove", connectionId: "ark-z", modelId: "ep-example" });
  expect(Object.keys(store.get().arkConnections["ark-a"]!.models!)).toEqual(["other"]);
  expect(store.get().providers["ark-a-codex"]!.models![0]!.id).toBe("other");
  expect(store.get().providers["ark-z-codex"]!.models).toEqual([]);
  expect(store.get().providers["ark-z-codex"]!.command).toBeUndefined();
});
test("verification checks each upstream model before any multi-model save reaches disk", async () => {
  const { home, store } = await setup();
  const verify = vi.fn(async (connection: { endpoint: string }) => {
    if (connection.endpoint === "ep-bad") throw new Error("bad model");
    return { model: connection.endpoint, source: "response" as const };
  });
  const manager = new ArkConnectionManager(home, store, {
    credential: async () => ({ status: "found", value: "private" }),
    executable: async () => "/bin/agent",
    verify,
  });
  await expect(
    manager.manage({
      action: "save",
      connection: {
        ...input,
        models: { first: { endpoint: "ep-good" }, second: { endpoint: "ep-bad" } },
      },
    }),
  ).rejects.toThrow("bad model");
  expect(verify.mock.calls.map(([connection]) => connection.endpoint)).toEqual([
    "ep-good",
    "ep-bad",
  ]);
  expect(store.get().arkConnections).toEqual({});
});
test("cleanup restores owned files when a disk guard rejects, leaving external config bytes unchanged", async () => {
  const { manager, home } = await setup();
  const saved = await manager.manage({ action: "save", connection: input });
  const id = saved.connectionId!;
  const directory = path.join(home, "ark", "runtime", "guard");
  await mkdir(directory, { recursive: true });
  const owned = path.join(directory, "config");
  await writeFile(owned, "owned", { mode: 0o600 });
  await new ArkRuntimeLedger(home).register({
    connectionId: id,
    modelIds: ["ep-example"],
    agent: "codex",
    state: "inactive",
    files: [owned],
  });
  const configPath = path.join(home, "config.json");
  const changed = JSON.parse(await readFile(configPath, "utf8"));
  changed.agents.providers[`${id}-codex`].label = "external";
  const bytes = JSON.stringify(changed);
  await writeFile(configPath, bytes);
  await expect(
    manager.manage({ action: "remove", connectionId: id, scope: "agent", agent: "codex" }),
  ).rejects.toThrow("changed on disk");
  expect(await readFile(owned, "utf8")).toBe("owned");
  expect(await readFile(configPath, "utf8")).toBe(bytes);
});
test("two models yield one provider per Agent and preserve the selected default", async () => {
  const { manager, store } = await setup();
  const first = await manager.manage({ action: "save", connection: input });
  const id = Object.keys(first.connections)[0]!;
  await manager.manage({
    action: "save",
    connection: { ...input, endpoint: "ep-second", agents: ["codex"] },
  });
  expect(Object.keys(store.get().arkConnections)).toEqual([id]);
  expect(store.get().providers[`${id}-codex`]!.models).toEqual([
    { id: "ep-example", label: "test-model", isDefault: true },
    { id: "ep-second", label: "test-model", isDefault: false },
  ]);
  expect(store.get().providers[`${id}-claude`]!.models).toHaveLength(1);
  expect(store.get().arkConnections[id]!.defaultModelId).toBe("ep-example");
});
test("simultaneous first saves deduplicate inside the store lock, including different models", async () => {
  const { manager, store, home } = await setup();
  const results = await Promise.all(
    [input, { ...input, endpoint: "ep-second" }, input].map((connection) =>
      manager.manage({ action: "save", connection }),
    ),
  );
  expect(new Set(results.map((result) => result.connectionId)).size).toBe(1);
  const [connection] = Object.values(store.get().arkConnections);
  expect(Object.keys(connection!.models!)).toHaveLength(2);
  expect(
    Object.keys(
      JSON.parse(await readFile(path.join(home, "config.json"), "utf8")).daemon.arkConnections,
    ),
  ).toHaveLength(1);
});
test("explicit edits update provider defaults while adding a model preserves the selection", async () => {
  const { manager, store, home } = await setup();
  for (const id of ["ark-a", "ark-z"]) {
    await seedHistoricalConnection(store, home, {
      ...input,
      id,
      agents: ["codex", "opencode"],
      defaultModelId: "first",
      models: { first: { endpoint: "ep-example" }, second: { endpoint: "ep-second" } },
    });
  }
  await manager.manage({ action: "save", connection: input });
  for (const [connectionId, defaultModelId] of [
    ["ark-a", "second"],
    ["ark-z", "first"],
    ["ark-a", "second"],
  ]) {
    const edited = await manager.manage({
      action: "save",
      connectionId,
      connection: { ...store.get().arkConnections["ark-a"]!, id: connectionId, defaultModelId },
    });
    expect(edited.connectionId).toBe("ark-a");
    expect(edited.reused).toBe(false);
    const persisted = loadPersistedConfig(home);
    expect(store.get().arkConnections["ark-a"]!.defaultModelId).toBe(defaultModelId);
    for (const owner of ["ark-a", "ark-z"]) {
      for (const agent of ["codex", "opencode"]) {
        const providerId = `${owner}-${agent}`;
        const selected = owner === "ark-a" ? defaultModelId : "first";
        const selectedId = agent === "opencode" ? `paseo-ark/${selected}` : selected;
        expect(
          store
            .get()
            .providers[providerId]!.models!.filter((model) => model.isDefault)
            .map((model) => model.id),
        ).toEqual([selectedId]);
        expect(
          persisted.agents?.providers?.[providerId]?.models
            ?.filter((model) => model.isDefault)
            .map((model) => model.id),
        ).toEqual([selectedId]);
      }
    }
  }
  await manager.manage({
    action: "save",
    connection: { ...input, endpoint: "ep-third", agents: ["codex", "opencode"] },
  });
  expect(store.get().arkConnections["ark-a"]!.defaultModelId).toBe("second");
  for (const agent of ["codex", "opencode"]) {
    expect(
      store
        .get()
        .providers[`ark-a-${agent}`]!.models!.filter((model) => model.isDefault)
        .map((model) => model.id),
    ).toEqual([agent === "opencode" ? "paseo-ark/second" : "second"]);
  }
});

test.each(["fallback", "custom"])(
  "model rename preserves %s provider and terminal presentation exactly",
  async (presentation) => {
    const { manager, store, home } = await setup();
    for (const id of ["ark-a", "ark-z"]) {
      await seedHistoricalConnection(store, home, {
        ...input,
        id,
        name: "Original model",
        models: {
          first: { endpoint: "ep-example", name: "Original model" },
          second: { endpoint: "ep-second" },
        },
      });
    }
    await manager.manage({ action: "save", connection: input });
    await store.patch({
      providers: Object.fromEntries(
        Object.entries(store.get().providers)
          .filter(([id]) => id !== "custom")
          .map(([id, provider]) => [
            id,
            {
              ...(presentation === "custom" ? { label: `Custom ${id}` } : {}),
              models: provider.models!.map((model) =>
                Object.assign({}, model, { label: `Custom ${model.id}`, description: "Keep" }),
              ),
            },
          ]),
      ),
      ...(presentation === "custom"
        ? {
            terminalProfiles: store
              .get()
              .terminalProfiles!.map((entry) =>
                Object.assign({}, entry, { name: `Custom ${entry.id}` }),
              ),
          }
        : {}),
    });
    const before = structuredClone(store.get());
    const previousPersisted = loadPersistedConfig(home);
    await manager.manage({
      action: "rename-model",
      connectionId: "ark-z",
      modelId: "first",
      name: "Renamed model",
    });
    expect(store.get().arkConnections["ark-a"]!.providerName).toBeUndefined();
    expect(store.get().terminalProfiles).toEqual(before.terminalProfiles);
    const persisted = loadPersistedConfig(home);
    for (const [id, provider] of Object.entries(before.providers)) {
      const expected = {
        ...provider,
        ...(provider.models
          ? {
              models: provider.models.map((model) =>
                model.id === "first" ? Object.assign({}, model, { label: "Renamed model" }) : model,
              ),
            }
          : {}),
      };
      expect(store.get().providers[id]).toEqual(expected);
      expect(persisted.agents?.providers?.[id]).toEqual(
        id === "custom" ? previousPersisted.agents?.providers?.[id] : expected,
      );
    }
    expect(persisted.daemon?.terminalProfiles).toEqual(before.terminalProfiles);
  },
);

test("provider rename preserves custom model presentation exactly", async () => {
  const { manager, store, home } = await setup();
  for (const id of ["ark-a", "ark-z"])
    await seedHistoricalConnection(store, home, { ...input, id });
  await manager.manage({ action: "save", connection: input });
  await store.patch({
    providers: Object.fromEntries(
      Object.entries(store.get().providers)
        .filter(([id]) => id !== "custom")
        .map(([id, provider]) => [
          id,
          {
            label: `Custom ${id}`,
            models: provider.models!.map((model) =>
              Object.assign({}, model, { label: `Custom ${id} model`, description: "Keep" }),
            ),
          },
        ]),
    ),
  });
  const before = structuredClone(store.get());
  await manager.manage({
    action: "rename-provider",
    connectionId: "ark-z",
    name: "Renamed service",
  });
  const persisted = loadPersistedConfig(home);
  for (const [id, provider] of Object.entries(before.providers)) {
    expect(store.get().providers[id]).toEqual({
      ...provider,
      ...(id === "custom"
        ? {}
        : { label: `${id.endsWith("codex") ? "Codex" : "Claude Code"} · Renamed service` }),
    });
    expect(persisted.agents?.providers?.[id]?.models).toEqual(provider.models);
  }
  for (const terminal of before.terminalProfiles!) {
    expect(store.get().terminalProfiles).toContainEqual({
      ...terminal,
      ...(terminal.arkConnectionId
        ? { name: `${terminal.id.includes("codex") ? "Codex" : "Claude Code"} · Renamed service` }
        : {}),
    });
  }
});
test("offline renames change only labels and preserve projects, commands and stable identifiers", async () => {
  const { manager, store, home } = await setup();
  const saved = await manager.manage({ action: "save", connection: input });
  const id = Object.keys(saved.connections)[0]!;
  const file = path.join(home, "config.json");
  const persisted = JSON.parse(await readFile(file, "utf8"));
  const projects = JSON.stringify({ unchanged: { provider: `${id}-codex`, model: "ep-example" } });
  await writeFile(path.join(home, "projects.json"), projects);
  const credential = vi.fn(async () => {
    throw new Error("offline");
  });
  const executable = vi.fn(async () => {
    throw new Error("offline");
  });
  const verify = vi.fn(async () => {
    throw new Error("offline");
  });
  const offline = new ArkConnectionManager(home, store, { credential, executable, verify });
  const command = store.get().providers[`${id}-codex`]!.command;
  const terminalId = `${id}-codex-terminal`;
  const customTerminal = store
    .get()
    .terminalProfiles!.map((entry) =>
      entry.id === terminalId
        ? Object.assign({}, entry, { command: "/custom/launcher", args: ["preserve"] })
        : entry,
    );
  await store.patch({ terminalProfiles: customTerminal });
  await offline.manage({ action: "rename-provider", connectionId: id, name: "Renamed service" });
  await offline.manage({
    action: "rename-model",
    connectionId: id,
    modelId: "ep-example",
    name: "Renamed model",
  });
  expect(store.get().arkConnections[id]!.providerName).toBe("Renamed service");
  expect(store.get().providers[`${id}-codex`]!.models![0]!.label).toBe("Renamed model");
  expect(store.get().providers[`${id}-codex`]!.command).toEqual(command);
  expect(store.get().terminalProfiles!.find((entry) => entry.id === terminalId)).toMatchObject({
    command: "/custom/launcher",
    args: ["preserve"],
  });
  expect(await readFile(path.join(home, "projects.json"), "utf8")).toBe(projects);
  expect(JSON.parse(await readFile(file, "utf8")).daemon.arkConnections[id].api_key).toBe(
    persisted.daemon.arkConnections[id].api_key,
  );
  expect(credential).not.toHaveBeenCalled();
  expect(executable).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
});
test("single-model removal retains shared providers, and the last model leaves a non-launchable empty provider", async () => {
  const { manager, store } = await setup();
  const first = await manager.manage({ action: "save", connection: input });
  const id = Object.keys(first.connections)[0]!;
  await manager.manage({ action: "save", connection: { ...input, endpoint: "ep-second" } });
  const removed = await manager.manage({
    action: "remove",
    connectionId: id,
    modelId: "ep-example",
  });
  expect(removed.cleanup).toMatchObject({
    scope: "paseo",
    removedModelIds: ["ep-example"],
    removedProviderIds: [],
  });
  expect(store.get().providers[`${id}-codex`]!.models).toHaveLength(1);
  expect(store.get().arkConnections[id]!.endpoint).toBe("ep-second");
  await manager.manage({ action: "remove", connectionId: id, modelId: "ep-second" });
  expect(store.get().arkConnections[id]!.models).toEqual({});
  expect(store.get().providers[`${id}-codex`]!.models).toEqual([]);
  expect(store.get().providers[`${id}-codex`]!.enabled).toBe(false);
  expect(store.get().providers[`${id}-codex`]!.command).toBeUndefined();
  expect(store.get().terminalProfiles!.filter((entry) => entry.arkConnectionId === id)).toEqual([]);
});
test("last TraeCLI model removal keeps a valid empty provider on disk and can add it back", async () => {
  const { manager, store, home } = await setup();
  const saved = await manager.manage({
    action: "save",
    connection: { ...input, agents: ["traecli"] },
  });
  const id = saved.connectionId!;
  await manager.manage({ action: "remove", connectionId: id, modelId: "ep-example" });
  const empty = loadPersistedConfig(home).agents?.providers?.[`${id}-traecli`];
  expect(empty).toMatchObject({ enabled: false, models: [] });
  expect(empty?.command).toBeUndefined();
  const added = await manager.manage({
    action: "save",
    connection: { ...input, agents: ["traecli"] },
  });
  expect(added.connectionId).toBe(id);
  expect(store.get().providers[`${id}-traecli`]!.command).toBeDefined();
});
test("offline rename preserves model configuration beyond labels and reports migration conflicts", async () => {
  const { store, home } = await setup();
  await seedHistoricalConnection(store, home, { ...input, id: "ark-a", providerName: "First" });
  await seedHistoricalConnection(store, home, { ...input, id: "ark-z", providerName: "Other" });
  const previous = [
    {
      id: "ep-example",
      label: "Original",
      isDefault: true,
      description: "Keep",
      thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
    },
  ];
  await store.patch({ providers: { "ark-a-codex": { models: previous } } });
  const offline = new ArkConnectionManager("", store, {
    credential: async () => {
      throw new Error("offline");
    },
    executable: async () => {
      throw new Error("offline");
    },
    verify: async () => {
      throw new Error("offline");
    },
  });
  const result = await offline.manage({
    action: "rename-model",
    connectionId: "ark-a",
    modelId: "ep-example",
    name: "Renamed",
  });
  expect(store.get().providers["ark-a-codex"]!.models).toEqual([
    Object.assign({}, previous[0], { label: "Renamed" }),
  ]);
  expect(result.diagnostic?.warnings.join(" ")).toContain("provider-name conflict");
  expect(result.diagnostic?.verified).toBe(false);
});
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
  expect(
    store
      .get()
      .terminalProfiles!.filter((entry) => entry.arkConnectionId)
      .map((entry) => entry.icon),
  ).toEqual(["codex", "claude"]);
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
