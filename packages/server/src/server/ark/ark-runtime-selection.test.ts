import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { ArkAgent, ArkConnection } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnections } from "@getpaseo/protocol/ark-model-normalization";
import { runArkLauncher } from "./ark-launcher.js";
import { AGENT_WIRE_API } from "../model-gateway/transport.js";
import { ArkRuntimeLedger } from "./ark-runtime-ledger.js";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { ArkProjectGateway } from "./ark-project-gateway.js";
import { ARK_AGENT_MARKER, ARK_CONNECTION_MARKER, arkLaunchCommand } from "./ark-launch-command.js";
import { launchFactory } from "./test-utils/bootstrap.js";
import type {
  AgentClient,
  AgentSession,
  AgentSessionConfig,
  AgentLaunchContext,
  AgentPersistenceHandle,
} from "../agent/agent-sdk-types.js";

const fixture = vi.hoisted(() => ({
  binary: "",
  connections: {} as Record<string, ArkConnection>,
}));
vi.mock("../../executable-resolution/executable-resolution.js", () => ({
  findExecutable: async () => fixture.binary,
}));
vi.mock("../persisted-config.js", () => ({
  loadPersistedConfigAsync: async () => ({ daemon: { arkConnections: fixture.connections } }),
}));
vi.mock("./ark-credentials.js", () => ({
  resolveArkCredential: async () => ({ value: "fixture-secret", status: "found" }),
}));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(cleanups.splice(0).map((close) => close()));
});
async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/v3`;
}

const visibleSession = (name: string) => !name.startsWith(".");

test.each([false, true])(
  "old terminal/Project two-model defaults survive migration: %s",
  async (migrated) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "ark-historical-default-"));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    await nativeFixture("codex", home, ["first", "second"]);
    const observed: string[] = [];
    const upstream = createServer((request, response) => {
      void (async () => {
        const chunks = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        observed.push(JSON.parse(Buffer.concat(chunks).toString()).model);
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ id: "ok", output: [] }));
      })().catch((error) => response.writeHead(500).end(String(error)));
    });
    const base_url = await listen(upstream);
    const common = {
      base_url,
      endpoint: "stale",
      api_key: "ARK_KEY",
      wire_api: "responses" as const,
      agents: ["codex"] as ArkAgent[],
      addTerminal: true,
    };
    const originals = {
      "ark-a": {
        ...common,
        id: "ark-a",
        models: { first: { endpoint: "ep-FIRST" }, second: { endpoint: "ep-SECOND" } },
        defaultModelId: "first",
      },
      "ark-z": {
        ...common,
        id: "ark-z",
        models: { oldFirst: { endpoint: "ep-FIRST" }, oldSecond: { endpoint: "ep-SECOND" } },
        defaultModelId: "oldSecond",
      },
    };
    fixture.connections = migrated ? normalizeArkConnections(originals).connections : originals;
    const config = MutableDaemonConfigSchema.parse({
      arkConnections: fixture.connections,
      mcp: { injectIntoAgents: false },
    });
    config.providers["ark-z-codex"] = {
      command: arkLaunchCommand(home, "ark-z", "codex"),
      env: { [ARK_CONNECTION_MARKER]: "ark-z", [ARK_AGENT_MARKER]: "codex" },
    };
    const gateway = new ArkProjectGateway({
      enabled: () => true,
      authorize: vi.fn(async () => ({ allowed: true })) as never,
      fetchImplementation: fetch,
      credential: async () => ({ value: "fixture-secret", status: "found" }),
    });
    cleanups.push(async () => gateway.close());
    const factory = await launchFactory({
      config: { paseoHome: home },
      daemonConfigStore: { get: () => config },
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
    for (const modelId of [undefined, "oldFirst", "oldSecond"]) {
      const args = [
        "--paseo-home",
        home,
        "--connection",
        "ark-z",
        "--agent",
        "codex",
        "--",
        ...(modelId ? ["--model", modelId] : []),
      ];
      expect(await runArkLauncher(args)).toBe(0);
      const context = await factory({
        agentId: "restored",
        provider: "ark-z-codex",
        cwd: home,
        workspaceId: "workspace",
        reason: "resume",
        purpose: "interactive",
        modelId,
        labels: {},
        approveProjectResources: true,
      });
      try {
        for (const [key, value] of Object.entries(context?.env ?? {})) vi.stubEnv(key, value);
        expect(await runArkLauncher(args)).toBe(0);
      } finally {
        vi.unstubAllEnvs();
      }
    }
    expect(observed).toEqual([
      "ep-SECOND",
      "ep-SECOND",
      "ep-FIRST",
      "ep-FIRST",
      "ep-SECOND",
      "ep-SECOND",
    ]);
    await expect(
      runArkLauncher([
        "--paseo-home",
        home,
        "--connection",
        "ark-z",
        "--agent",
        "codex",
        "--",
        "--model",
        "missing",
      ]),
    ).rejects.toThrow("Unknown");
  },
  30000,
);

test("actual native launcher selects two local upstream models and owns files until exit", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ark-selected-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  fixture.binary = path.join(home, "native-cli.mjs");
  await writeFile(
    fixture.binary,
    `#!${process.execPath}
const args = process.argv.slice(2), config = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-c') { const entry = args[++i], eq = entry.indexOf('='); config[entry.slice(0, eq)] = entry.slice(eq + 1); }
  if (args[i] === '--model' || args[i] === '-m') config.model = JSON.stringify(args[++i]);
}
const provider = config['model_providers.paseo_ark'];
const base = /base_url = "([^"]+)"/.exec(provider)[1];
const response = await fetch(base + '/responses', {method:'POST', headers:{authorization:'Bearer ' + process.env.PASEO_ARK_LOCAL_TOKEN}, body:JSON.stringify({model:JSON.parse(config.model), input:'hello'})});
if (!response.ok) process.exit(2);
`,
    { mode: 0o700 },
  );
  const observed: string[] = [];
  const nativeModels: string[] = [];
  const registrations: unknown[] = [];
  for (const [index, endpoint] of ["ep-first", "ep-second"].entries()) {
    const server = createServer((request, response) => {
      void (async () => {
        const chunks = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString());
        observed.push(body.model);
        const root = path.join(home, "ark", "runtime");
        const names = await readdir(path.join(root, ".ownership"));
        registrations.push(
          JSON.parse(await readFile(path.join(root, ".ownership", names[0]!), "utf8")),
        );
        const session = (await readdir(root)).find(visibleSession)!;
        const catalog = JSON.parse(await readFile(path.join(root, session, "models.json"), "utf8"));
        nativeModels.push(catalog.models[0].slug);
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ id: "ok", model: body.model, output: [] }));
      })().catch((error) => {
        response.writeHead(500).end(String(error));
      });
    });
    const baseUrl = await listen(server);
    const id = `ark-local-${index}`;
    fixture.connections = {
      [id]: {
        id,
        base_url: baseUrl,
        api_key: "ARK_KEY",
        wire_api: "responses",
        agents: ["codex"],
        addTerminal: false,
        endpoint: "ep-default",
        models: { default: { endpoint: "ep-default" }, selected: { endpoint } },
        defaultModelId: "default",
      },
    };
    expect(
      await runArkLauncher([
        "--paseo-home",
        home,
        "--connection",
        id,
        "--agent",
        "codex",
        "--",
        "--model",
        "selected",
      ]),
    ).toBe(0);
    expect(await readdir(path.join(home, "ark", "runtime"))).toEqual([".ownership"]);
    expect(await readdir(path.join(home, "ark", "runtime", ".ownership"))).toEqual([]);
  }
  expect(observed).toEqual(["ep-first", "ep-second"]);
  expect(nativeModels).toEqual(observed);
  expect(registrations).toEqual(
    [0, 1].map((index) =>
      expect.objectContaining({
        version: 1,
        connectionId: `ark-local-${index}`,
        modelIds: ["selected"],
        agent: "codex",
        state: "active",
        files: [expect.objectContaining({ hash: expect.stringMatching(/^[a-f0-9]{64}$/) })],
      }),
    ),
  );
}, 15000);

async function nativeFixture(agent: ArkAgent, home: string, allowedModels = ["second"]) {
  fixture.binary = path.join(home, "native-cli.mjs");
  await writeFile(
    fixture.binary,
    `#!${process.execPath}
import { readFileSync, readdirSync } from 'node:fs';
const args = process.argv.slice(2), config = {}, agent = ${JSON.stringify(agent)};
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-c') { const entry = args[++i], eq = entry.indexOf('='); config[entry.slice(0, eq)] = entry.slice(eq + 1); }
  if (args[i] === '--model' || args[i] === '-m') config.model = JSON.stringify(args[++i]);
}
let base, model, route = '/responses', token = process.env.PASEO_ARK_LOCAL_TOKEN;
if (agent === 'claude') {
  base = process.env.ANTHROPIC_BASE_URL + '/v1'; model = JSON.parse(config.model); route = '/messages';
  if (model !== process.env.ANTHROPIC_MODEL || args.filter(arg => arg === '--model').length !== 1) process.exit(4);
} else if (agent === 'opencode') {
  const native = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT), provider = native.provider['paseo-ark'];
  base = provider.options.baseURL; model = provider.models[native.model.replace('paseo-ark/', '')].id; route = '/chat/completions';
} else {
  base = /base_url = "([^"]+)"/.exec(config['model_providers.paseo_ark'])[1]; model = JSON.parse(config.model);
  if (args.filter(arg => arg.startsWith('model=')).length !== 1) process.exit(5);
  if (agent === 'traecli' && !readFileSync(process.env.TRAE_HOME + '/traecli.toml', 'utf8').includes('model = ' + JSON.stringify(model))) process.exit(6);
}
const root = ${JSON.stringify(path.join(home, "ark", "runtime", ".ownership"))};
const record = JSON.parse(readFileSync(root + '/' + readdirSync(root)[0], 'utf8'));
if (record.state !== 'active' || !${JSON.stringify(allowedModels)}.includes(record.modelIds[0])) process.exit(7);
const body = route === '/responses' ? {model,input:'hello'} : {model,max_tokens:50,messages:[{role:'user',content:'hello'}]};
const response = await fetch(base + route, {method:'POST', headers:{authorization:'Bearer ' + token,'content-type':'application/json'}, body:JSON.stringify(body)});
if (!response.ok) process.exit(2);
`,
    { mode: 0o700 },
  );
}

test.each(["codex", "claude", "traecli", "opencode"] as const)(
  "real %s child uses the selected endpoint and private owned native format",
  async (agent) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "ark-native-selected-"));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    await nativeFixture(agent, home);
    const observed: string[] = [];
    const server = createServer((request, response) => {
      void (async () => {
        const chunks = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        observed.push(JSON.parse(Buffer.concat(chunks).toString()).model);
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ id: "ok", model: observed.at(-1), output: [] }));
      })().catch((error) => response.writeHead(500).end(String(error)));
    });
    const id = "ark-native",
      base_url = await listen(server);
    fixture.connections = {
      [id]: {
        id,
        endpoint: "stale",
        base_url,
        api_key: "ARK_KEY",
        wire_api: AGENT_WIRE_API[agent],
        agents: [agent],
        addTerminal: false,
        models: { first: { endpoint: "ep-first" }, second: { endpoint: "ep-SECOND" } },
        defaultModelId: "first",
      },
    };
    const selectors: Record<ArkAgent, string[]> = {
      opencode: ["-m", "paseo-ark/second"],
      traecli: ["acp", "serve", "-c", 'model="second"'],
      codex: ["--model", "second"],
      claude: ["--model", "second"],
    };
    const selector = selectors[agent];
    expect(
      await runArkLauncher([
        "--paseo-home",
        home,
        "--connection",
        id,
        "--agent",
        agent,
        "--",
        ...selector,
      ]),
    ).toBe(0);
    expect(observed).toEqual(["ep-SECOND"]);
    expect(await readdir(path.join(home, "ark", "runtime"))).toEqual([".ownership"]);
    expect(await readdir(path.join(home, "ark", "runtime", ".ownership"))).toEqual([]);
  },
  15000,
);

test.each(["codex", "claude", "traecli", "opencode"] as const)(
  "production manager/bootstrap %s selects two nondefault models in normal and strict launches",
  async (agent) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "ark-manager-native-"));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    await nativeFixture(agent, home, ["second", "third"]);
    const observed: string[] = [];
    const upstream = createServer((request, response) => {
      void (async () => {
        const chunks = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        observed.push(JSON.parse(Buffer.concat(chunks).toString()).model);
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ id: "ok", model: observed.at(-1), output: [] }));
      })().catch((error) => response.writeHead(500).end(String(error)));
    });
    const base_url = await listen(upstream),
      id = "ark-manager-native",
      oldId = "ark-original",
      provider = `${oldId}-${agent}`;
    fixture.connections = {
      [id]: {
        id,
        base_url,
        endpoint: "ep-FIRST",
        api_key: "ARK_KEY",
        wire_api: AGENT_WIRE_API[agent],
        agents: [agent],
        addTerminal: false,
        models: {
          first: { endpoint: "ep-FIRST" },
          second: { endpoint: "ep-SECOND" },
          third: { endpoint: "ep-THIRD" },
        },
        defaultModelId: "first",
        legacyAliases: {
          connectionIds: [oldId],
          providerIds: [provider],
          modelRefs: [
            {
              connectionId: oldId,
              providerId: provider,
              agent,
              modelId: "legacy-second",
              targetModelId: "second",
            },
          ],
        },
      },
    };
    const config = MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } });
    config.arkConnections = fixture.connections;
    config.providers[provider] = {
      command: [
        ...arkLaunchCommand(home, oldId, agent),
        ...(agent === "traecli" ? ["acp", "serve"] : []),
      ],
      env: { [ARK_CONNECTION_MARKER]: oldId, [ARK_AGENT_MARKER]: agent },
    };
    const authorize = vi.fn(async () => ({ allowed: true }));
    const gateway = new ArkProjectGateway({
      enabled: () => true,
      authorize: authorize as never,
      fetchImplementation: fetch,
      credential: async () => ({ value: "fixture-secret", status: "found" }),
    });
    cleanups.push(async () => gateway.close());
    const listener = createServer((request, response) => {
      if (!gateway.handle(request, response)) response.writeHead(404).end();
    });
    const listenerUrl = await listen(listener),
      port = new URL(listenerUrl).port;
    let strict = false;
    const factory = await launchFactory({
      config: { paseoHome: home },
      daemonConfigStore: { get: () => config },
      arkGateway: gateway,
      workspaceRegistry: { get: async () => null },
      projectRegistry: { get: async () => null },
      createProjectToolAuditLaunchContext: () => ({ env: {} }),
      resolvePaseoCliExecutablePath: () => undefined,
      createConfiguredAgentHooksLaunchContext: () => undefined,
      projectNetworkEnforcer: {},
      prepareManagedClaudeModel: vi.fn(),
      prepareProjectAgentNetworkEnvironment: async () =>
        strict ? { PASEO_PROJECT_NETWORK_ISOLATION: "1", PASEO_PROJECT_PROXY_PORT: port } : {},
    });
    const capabilities = {
      supportsStreaming: false,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    };
    const sessionFor = (sessionConfig: AgentSessionConfig): AgentSession => {
      const sessionId = "native-fixture";
      return {
        id: sessionId,
        provider: sessionConfig.provider,
        capabilities,
        subscribe: () => () => {},
        streamHistory: async function* () {},
        getRuntimeInfo: async () => ({
          provider: sessionConfig.provider,
          sessionId,
          model: sessionConfig.model ?? null,
        }),
        getAvailableModes: async () => [],
        getCurrentMode: async () => null,
        setMode: async () => {},
        getPendingPermissions: () => [],
        respondToPermission: async () => {},
        describePersistence: () => ({
          provider: sessionConfig.provider,
          sessionId,
          metadata: sessionConfig,
        }),
        startTurn: async () => ({ turnId: "turn" }),
        run: async () => ({ sessionId, finalText: "", timeline: [] }),
        interrupt: async () => {},
        close: async () => {},
      };
    };
    const launch = async (
      sessionConfig: AgentSessionConfig,
      context?: AgentLaunchContext,
    ): Promise<AgentSession> => {
      context?.finalizeEnv?.(context.env ?? {});
      for (const [key, value] of Object.entries(context?.env ?? {})) vi.stubEnv(key, value);
      try {
        const sdkArgs =
          agent === "claude"
            ? ["--model", JSON.parse(context!.env!.PASEO_ARK_AGENT_MODEL!).endpoint]
            : [];
        expect(
          await runArkLauncher([
            "--paseo-home",
            home,
            "--connection",
            oldId,
            "--agent",
            agent,
            "--",
            ...sdkArgs,
          ]),
        ).toBe(0);
      } finally {
        vi.unstubAllEnvs();
      }
      return sessionFor(sessionConfig);
    };
    const client: AgentClient = {
      provider,
      capabilities,
      isAvailable: async () => true,
      createSession: launch,
      resumeSession: async (_handle: AgentPersistenceHandle, resumedConfig, context) =>
        launch(resumedConfig as AgentSessionConfig, context),
      importSession: async (_input, context) => {
        const session = await launch(context.config, context.launchContext);
        return {
          session,
          config: context.storedConfig,
          persistence: session.describePersistence()!,
          timeline: [],
        };
      },
    };
    const logger = createTestLogger(),
      storage = new AgentStorage(path.join(home, "agents"), logger);
    const sourceProvider = "fixture-source";
    const sourceClient: AgentClient = {
      ...client,
      provider: sourceProvider,
      createSession: async (sourceConfig) => sessionFor(sourceConfig),
    };
    const manager = new AgentManager({
      clients: { [provider]: client, [sourceProvider]: sourceClient },
      registry: storage,
      logger,
      projectToolAuditLaunchContextFactory: factory,
    });
    try {
      for (const mode of [false, true]) {
        strict = mode;
        const selected = await manager.createAgent(
          { provider, cwd: home, model: "legacy-second" },
          undefined,
          { workspaceId: "workspace" },
        );
        await manager.setAgentModel(selected.id, "third");
        expect((await storage.get(selected.id))?.config?.model).toBe("third");
        await manager.reloadAgentSession(selected.id, { model: "legacy-second" });
        expect((await storage.get(selected.id))?.config?.model).toBe("legacy-second");
        await manager.closeAgent(selected.id);
        const imported = await manager.importProviderSession({
          provider,
          providerHandleId: "imported-native",
          cwd: home,
          workspaceId: "workspace",
          model: "third",
        });
        expect((await storage.get(imported.id))?.config?.model).toBe("third");
        await manager.closeAgent(imported.id);
        const saved = (await storage.get(selected.id))!;
        await manager.resumeAgentFromPersistence(saved.persistence!, saved.config!, selected.id, {
          workspaceId: "workspace",
        });
        expect(manager.getAgent(selected.id)?.config.model).toBe("legacy-second");
        await manager.closeAgent(selected.id);
        const source = await manager.createAgent(
          { provider: sourceProvider, cwd: home, model: "source-model" },
          undefined,
          { workspaceId: "workspace" },
        );
        const switched = await manager.switchAgentProvider(source.id, {
          toProvider: provider,
          model: "third",
          prompt: "switch",
          messageId: "native-switch",
        });
        expect((await storage.get(switched.agent.id))?.config?.model).toBe("third");
        await manager.closeAgent(switched.agent.id);
      }
      expect(observed).toEqual([
        "ep-SECOND",
        "ep-THIRD",
        "ep-SECOND",
        "ep-THIRD",
        "ep-SECOND",
        "ep-THIRD",
        "ep-SECOND",
        "ep-THIRD",
        "ep-SECOND",
        "ep-THIRD",
        "ep-SECOND",
        "ep-THIRD",
      ]);
      expect(authorize).toHaveBeenCalledTimes(6);
      expect(await readdir(path.join(home, "ark", "runtime"))).toEqual([".ownership"]);
      expect(await readdir(path.join(home, "ark", "runtime", ".ownership"))).toEqual([]);
    } finally {
      for (const selected of manager.listAgents()) await manager.closeAgent(selected.id);
    }
  },
  30000,
);

test("live child artifacts survive configuration rename/delete and ledger cleanup, then clean on signal exit", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ark-live-selected-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  await nativeFixture("codex", home);
  let release: (() => void) | undefined;
  const server = createServer((request, response) => {
    request.resume();
    release = () => response.end(JSON.stringify({ id: "ok", output: [] }));
  });
  const id = "ark-live",
    base_url = await listen(server);
  fixture.connections = {
    [id]: {
      id,
      endpoint: "stale",
      base_url,
      api_key: "ARK_KEY",
      wire_api: "responses",
      agents: ["codex"],
      addTerminal: false,
      models: { first: { endpoint: "ep-first" }, second: { endpoint: "ep-second" } },
      defaultModelId: "first",
    },
  };
  const running = runArkLauncher([
    "--paseo-home",
    home,
    "--connection",
    id,
    "--agent",
    "codex",
    "--",
    "-m",
    "second",
  ]);
  try {
    await vi.waitFor(() => expect(release).toBeDefined());
    const root = path.join(home, "ark", "runtime"),
      ownership = path.join(root, ".ownership");
    const record = JSON.parse(
      await readFile(path.join(ownership, (await readdir(ownership))[0]!), "utf8"),
    );
    expect(record.state).toBe("active");
    expect(record.pid).toBeGreaterThan(0);
    expect(record.pid).not.toBe(process.pid);
    for (const file of record.files) {
      expect((await stat(file.path)).mode & 0o777).toBe(0o600);
      expect(file.hash).toBe(
        createHash("sha256")
          .update(await readFile(file.path))
          .digest("hex"),
      );
    }
    const session = (await readdir(root)).find((name) => !name.startsWith("."))!;
    expect((await stat(path.join(root, session))).mode & 0o777).toBe(0o700);
    fixture.connections[id]!.models!.second!.name = "renamed";
    fixture.connections = {};
    const cleanup = await new ArkRuntimeLedger(home).prepareCleanup({
      connectionIds: [id],
      modelIds: ["second"],
      agent: "codex",
    });
    expect(cleanup.warnings.join(" ")).toContain("Active");
    await cleanup.commit();
    for (const file of record.files) expect((await stat(file.path)).isFile()).toBe(true);
    process.kill(record.pid, "SIGTERM");
    expect(await running).toBe(128);
    expect(await readdir(ownership)).toEqual([]);
    expect((await readdir(root)).filter((name) => !name.startsWith("."))).toEqual([]);
  } finally {
    release?.();
    await running;
  }
}, 15000);

test.each(["exit", "spawn-error"])(
  "real native %s cleans its session files and ownership",
  async (failure) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "ark-failure-selected-"));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    fixture.binary = path.join(home, "native-cli.mjs");
    const script =
      failure === "exit"
        ? `#!${process.execPath}\nprocess.exit(17);\n`
        : "#!/nonexistent-ark-fixture-runtime\n";
    await writeFile(fixture.binary, script, { mode: 0o700 });
    const id = "ark-failure";
    fixture.connections = {
      [id]: {
        id,
        endpoint: "ep-default",
        base_url: "http://127.0.0.1:1/v3",
        api_key: "ARK_KEY",
        wire_api: "responses",
        agents: ["codex"],
        addTerminal: false,
      },
    };
    const launched = runArkLauncher([
      "--paseo-home",
      home,
      "--connection",
      id,
      "--agent",
      "codex",
      "--",
    ]);
    if (failure === "exit") expect(await launched).toBe(17);
    else await expect(launched).rejects.toThrow("ENOENT");
    const root = path.join(home, "ark", "runtime");
    expect(await readdir(root)).toEqual([".ownership"]);
    expect(await readdir(path.join(root, ".ownership"))).toEqual([]);
  },
  15000,
);

test("unsafe runtime root never changes or writes outside the owned directory", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ark-unsafe-selected-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const external = path.join(home, "external");
  await mkdir(external);
  await chmod(external, 0o755);
  await mkdir(path.join(home, "ark"));
  await symlink(external, path.join(home, "ark", "runtime"));
  await nativeFixture("codex", home);
  fixture.connections = {
    "ark-unsafe": {
      id: "ark-unsafe",
      endpoint: "ep-default",
      base_url: "http://127.0.0.1:1/v3",
      api_key: "ARK_KEY",
      wire_api: "responses",
      agents: ["codex"],
      addTerminal: false,
    },
  };
  await expect(
    runArkLauncher(["--paseo-home", home, "--connection", "ark-unsafe", "--agent", "codex", "--"]),
  ).rejects.toThrow("Unsafe");
  expect((await stat(external)).mode & 0o777).toBe(0o755);
  expect(await readdir(external)).toEqual([]);
});
