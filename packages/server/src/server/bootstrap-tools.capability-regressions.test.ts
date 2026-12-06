import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import { createPaseoDaemon } from "./bootstrap.js";
import { createTestAgentClients } from "./test-utils/fake-agent-client.js";
import { DaemonClient } from "./test-utils/daemon-client.js";
import { BuiltinPluginLoader } from "./plugins/builtin/index.js";
import { OpenCodeBridge } from "./agent/providers/opencode/bridge.js";
import type { AgentLaunchContext } from "./agent/agent-sdk-types.js";
import { normalizeDaemonToolGroups } from "./tools-config.js";

test("bootstrap applies provider policy and live tool groups to native catalogs and the real bridge", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-bootstrap-tools-"));
  const paseoHome = path.join(root, ".paseo");
  const staticDir = path.join(root, "static");
  await mkdir(staticDir);
  const clients = createTestAgentClients();
  const nativeClient = clients.codex!;
  Object.defineProperty(nativeClient, "capabilities", {
    value: { ...nativeClient.capabilities, supportsNativePaseoTools: true },
  });
  const launchContexts: Array<AgentLaunchContext | undefined> = [];
  const createSession = nativeClient.createSession.bind(nativeClient);
  const launchSpy = vi
    .spyOn(nativeClient, "createSession")
    .mockImplementation(async (config, context) => {
      launchContexts.push(context);
      return createSession(config, context);
    });
  const bridgeSpy = vi.spyOn(OpenCodeBridge.prototype, "setManifestCatalogFactory");
  const daemon = await createPaseoDaemon(
    {
      listen: "127.0.0.1:0",
      paseoHome,
      staticDir,
      agentStoragePath: path.join(paseoHome, "agents"),
      corsAllowedOrigins: [],
      hostnames: [],
      relayEnabled: false,
      mcpEnabled: true,
      mcpDebug: false,
      tools: { enabled: true, groups: normalizeDaemonToolGroups() },
      providerOverrides: { codex: { paseoTools: { disabledTools: ["list_agents"] } } },
      agentClients: clients,
      appBaseUrl: "https://app.paseo.sh",
    },
    pino({ level: "silent" }),
    {
      builtinPlugins: new BuiltinPluginLoader(undefined, []),
      lazyTerminalWorker: true,
    },
  );
  let client: DaemonClient | undefined;
  try {
    await daemon.start();
    const target = daemon.getListenTarget();
    if (target?.type !== "tcp") throw new Error("Expected TCP listener");
    client = new DaemonClient({ url: `ws://127.0.0.1:${target.port}/ws` });
    await client.connect();
    const bridge = bridgeSpy.mock.instances[0];
    if (!bridge) throw new Error("Expected bootstrap OpenCode bridge");
    const connection = bridge.sharedV2Connection();
    async function bridgeToolNames(): Promise<string[]> {
      const response = await fetch(`${connection.baseUrl}/_internal/opencode/tools`, {
        headers: { authorization: `Bearer ${connection.token}` },
      });
      expect(response.status).toBe(200);
      const manifest = (await response.json()) as { tools: Array<{ name: string }> };
      return manifest.tools.map((tool) => tool.name);
    }
    async function launch() {
      const agent = await daemon.agentManager.createAgent(
        { provider: "codex", cwd: root },
        undefined,
        { workspaceId: undefined },
      );
      const catalog = launchContexts.at(-1)?.paseoTools;
      return { agent, catalog };
    }
    const initial = await launch();
    expect(daemon.agentManager.getPaseoToolPolicy(initial.agent.id)).toEqual({
      disabledTools: ["list_agents"],
    });
    expect(initial.catalog?.tools.has("list_agents")).toBe(false);
    expect(initial.catalog?.tools.has("list_workspaces")).toBe(true);
    expect(initial.catalog?.tools.has("list_schedules")).toBe(true);
    expect(await bridgeToolNames()).toContain("list_schedules");

    await client.patchDaemonConfig({ tools: { groups: { schedules: false } } });
    const withoutSchedules = await launch();
    expect(withoutSchedules.catalog?.tools.has("list_schedules")).toBe(false);
    expect(withoutSchedules.catalog?.tools.has("list_workspaces")).toBe(true);
    expect(await bridgeToolNames()).not.toContain("list_schedules");

    await client.patchDaemonConfig({ tools: { enabled: false } });
    expect(daemon.agentManager.isPaseoToolsEnabled()).toBe(false);
    expect(await bridgeToolNames()).toEqual([]);
    await client.patchDaemonConfig({ tools: { enabled: true, groups: { schedules: true } } });
    expect(daemon.agentManager.isPaseoToolsEnabled()).toBe(true);
    expect((await launch()).catalog?.tools.has("list_schedules")).toBe(true);
    expect(await bridgeToolNames()).toContain("list_schedules");
  } finally {
    await client?.close();
    await daemon.stop();
    launchSpy.mockRestore();
    bridgeSpy.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
