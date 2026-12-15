import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, expect, test, vi } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { buildProviderRegistry } from "../agent/provider-registry.js";
import { CodexAppServerAgentClient } from "../agent/providers/codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  waitForNextEvent,
} from "../agent/providers/codex/test-utils/fake-app-server.js";
import { OpenCodeAgentClient } from "../agent/providers/opencode-agent.js";
import { ClaudeAgentClient } from "../agent/providers/claude/agent.js";
import { TraeACPAgentClient } from "../agent/providers/trae-acp-agent.js";
import {
  TestOpenCodeClient,
  TestOpenCodeHarness,
} from "../agent/providers/opencode/test-utils/test-opencode-harness.js";
import type { AgentClient, AgentLaunchContext } from "../agent/agent-sdk-types.js";
import type { OpenCodeDedicatedLaunch } from "../agent/providers/opencode/server-manager.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { ArkProjectGateway } from "./ark-project-gateway.js";
import { arkLaunchCommand, ARK_AGENT_MARKER, ARK_CONNECTION_MARKER } from "./ark-launch-command.js";
import { launchFactory } from "./test-utils/bootstrap.js";
import { startArkProxy } from "./ark-proxy.js";
import { acquireArkManagedTransport } from "./ark-managed-transport.js";

// Kernel enclosure is covered separately; these fixtures exercise strict transport and native protocols.
vi.mock("../../utils/project-network-process.js", () => ({
  resolveProjectNetworkProcess: (input: {
    command: string;
    args: string[];
    env: NodeJS.ProcessEnv;
  }) => input,
}));

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((close) => close()));
  vi.restoreAllMocks();
});
async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return (server.address() as { port: number }).port;
}

async function sendNativeRequest(
  transport: Awaited<ReturnType<typeof startArkProxy>>,
  model: string,
) {
  try {
    const response = await fetch(`${transport.baseUrl}/responses`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${transport.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ model, input: "native hello" }),
    });
    expect(response.status).toBe(200);
  } finally {
    await transport.close();
  }
}

test.each(["codex", "opencode", "claude", "traecli"] as const)(
  "production manager/registry/bootstrap %s native requests preserve selection through loopback transport",
  async (agent) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "ark-manager-rpc-"));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const observed: string[] = [];
    const upstream = createServer((request, response) => {
      void (async () => {
        const chunks = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString());
        observed.push(body.model);
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ id: "native-response", model: body.model, output: [] }));
      })().catch((error) => response.writeHead(500).end(String(error)));
    });
    const port = await listen(upstream),
      id = "ark-native-rpc",
      provider = `${id}-${agent}`;
    const config = MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } });
    config.arkConnections[id] = {
      id,
      endpoint: "ep-first",
      base_url: `http://127.0.0.1:${port}/v3`,
      api_key: "ARK_KEY",
      agents: [agent],
      wire_api: "responses",
      addTerminal: false,
      models: {
        first: { endpoint: "ep-first" },
        second: { endpoint: "ep-SECOND" },
        third: { endpoint: "ep-THIRD" },
      },
      defaultModelId: "first",
      legacyAliases: {
        modelRefs: [{ connectionId: id, modelId: "legacy-second", targetModelId: "second" }],
      },
    };
    config.providers[provider] = {
      command: [
        ...arkLaunchCommand(home, id, agent),
        ...(agent === "traecli" ? ["acp", "serve"] : []),
      ],
      env: { [ARK_CONNECTION_MARKER]: id, [ARK_AGENT_MARKER]: agent },
    };
    const gateway = new ArkProjectGateway({
      enabled: () => true,
      authorize: vi.fn(async () => ({ allowed: true })) as never,
      fetchImplementation: fetch,
      credential: async () => ({ value: "fixture-key", status: "found" }),
    });
    cleanups.push(async () => gateway.close());
    const project = createServer((request, response) => {
      if (!gateway.handle(request, response)) response.writeHead(404).end();
    });
    const projectPort = await listen(project);
    for (const strict of [false, true]) {
      for (const selected of ["legacy-second", "third"]) {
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
            strict
              ? {
                  PASEO_PROJECT_NETWORK_ISOLATION: "1",
                  PASEO_PROJECT_PROXY_PORT: String(projectPort),
                  PASEO_PROJECT_PROXY_TOKEN: "fixture-network-token",
                }
              : {},
        });
        let context!: AgentLaunchContext;
        const logger = createTestLogger(),
          fake = createFakeCodexAppServer();
        const native = new TestOpenCodeClient();
        class Harness extends TestOpenCodeHarness {
          override async acquireDedicated(launch: OpenCodeDedicatedLaunch) {
            launch.finalizeEnv?.(launch.env);
            return super.acquireDedicated(launch);
          }
        }
        const harness = new Harness();
        harness.enqueueClient(native);
        let sdkModel: string | undefined;
        const claude = new ClaudeAgentClient({
          logger,
          resolveBinary: async () => "/test/claude",
          queryFactory: (input) => {
            sdkModel = input.options.model;
            const output = (async function* (): AsyncGenerator<SDKMessage> {
              if (typeof input.prompt === "string") throw new Error("Expected session input");
              for await (const _prompt of input.prompt) {
                yield {
                  type: "system",
                  subtype: "init",
                  session_id: "native-claude",
                  model: input.options.model,
                  permissionMode: "default",
                } as SDKMessage;
                yield {
                  type: "result",
                  subtype: "success",
                  result: "native done",
                  usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 },
                  total_cost_usd: 0,
                } as SDKMessage;
              }
            })();
            return Object.assign(output, {
              close: () => void output.return(undefined),
              interrupt: async () => {},
              setPermissionMode: async () => {},
              setModel: async () => {},
              supportedCommands: async () => [],
            }) as unknown as Query;
          },
        });
        const trae = new TraeACPAgentClient({
          logger,
          command: [
            process.execPath,
            fileURLToPath(new URL("./test-utils/native-model-acp.mjs", import.meta.url)),
          ],
        });
        let inner: AgentClient = trae;
        if (agent === "codex") {
          inner = new CodexAppServerAgentClient(logger, undefined, {
            appServerProcess: {
              resolvePrefix: async () => ({ command: "fixture-codex", args: [] }),
              spawn: () => fake.child,
            },
          });
        } else if (agent === "claude") {
          inner = claude;
        } else if (agent === "opencode") {
          inner = new OpenCodeAgentClient(logger, undefined, {
            serverManager: harness,
            createClient: harness.createClient,
          });
        }
        vi.spyOn(inner, "isAvailable").mockResolvedValue(true);
        const registry = buildProviderRegistry(logger, {
          pluginProviders: {
            [provider]: {
              id: provider,
              label: provider,
              description: "Native protocol fixture",
              defaultModeId: null,
              modes: [],
              supportsExactMcpPreapproval: false,
              supportsLaunchWrap: true,
              createClient: () => inner,
            },
          },
        });
        const client = registry[provider]!.createClient(logger);
        const storage = new AgentStorage(
          path.join(home, `agents-${agent}-${strict}-${selected}`),
          logger,
        );
        const endpoint = selected === "third" ? "ep-THIRD" : "ep-SECOND";
        let fixtureTransport:
          | Awaited<ReturnType<typeof startArkProxy>>
          | Awaited<ReturnType<typeof acquireArkManagedTransport>>
          | undefined;
        const manager = new AgentManager({
          clients: { [provider]: client },
          providerDefinitions: registry,
          registry: storage,
          logger,
          projectToolAuditLaunchContextFactory: async (input) => {
            context = await factory!(input);
            if (agent === "traecli") {
              fixtureTransport = strict
                ? await acquireArkManagedTransport(context.env!, id, agent)
                : await startArkProxy({
                    baseUrl: config.arkConnections[id]!.base_url,
                    endpoint,
                    apiKey: "fixture-key",
                    wireApi: "responses",
                  });
              Object.assign(context.env!, {
                PASEO_FIXTURE_PROXY_URL: fixtureTransport.baseUrl,
                PASEO_FIXTURE_PROXY_TOKEN: fixtureTransport.token,
              });
            }
            return context;
          },
        });
        try {
          const managed = await manager.createAgent(
            { provider, cwd: home, model: selected },
            undefined,
            { workspaceId: "workspace" },
          );
          const session = manager.getAgent(managed.id)!.session!;
          if (agent === "claude" || agent === "traecli") await session.run("native hello");
          else await session.startTurn("native hello");
          const mapping = JSON.parse(context.env!.PASEO_ARK_AGENT_MODEL!);
          let requestModel: string;
          if (agent === "codex") {
            expect(
              fake.requests().find((request) => request.method === "thread/start")?.params,
            ).toMatchObject({ model: endpoint });
            const turn = await fake.waitForTurnStart();
            expect(turn.model).toBe(endpoint);
            requestModel = turn.model as string;
            const completed = waitForNextEvent(session, "turn_completed");
            fake.completeTurn();
            await completed;
          } else if (agent === "opencode") {
            expect(native.calls.sessionPromptAsync[0]).toMatchObject({
              model: { providerID: "paseo-ark", modelID: mapping.modelId },
            });
            requestModel = mapping.endpoint;
          } else if (agent === "claude") {
            expect(sdkModel).toBe(endpoint);
            requestModel = sdkModel!;
          } else {
            requestModel = endpoint;
          }
          if (agent !== "traecli") {
            const transport = strict
              ? await acquireArkManagedTransport(context.env!, id, agent)
              : await startArkProxy({
                  baseUrl: config.arkConnections[id]!.base_url,
                  endpoint,
                  apiKey: "fixture-key",
                  wireApi: "responses",
                });
            await sendNativeRequest(transport, requestModel);
          }
          expect((await session.getRuntimeInfo()).model).toBe(selected);
          expect((await storage.get(managed.id))?.config?.model).toBe(selected);
          fake.assertNoErrors();
        } finally {
          for (const managed of manager.listAgents()) await manager.closeAgent(managed.id);
          await fixtureTransport?.close();
        }
      }
    }
    expect(observed).toEqual(["ep-SECOND", "ep-THIRD", "ep-SECOND", "ep-THIRD"]);
  },
  30000,
);
