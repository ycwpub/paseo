import { readFile } from "node:fs/promises";
import ts from "typescript";
import { afterEach, expect, test, vi } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { ArkProjectGateway } from "./ark-project-gateway.js";
import { ARK_AGENT_MARKER, ARK_CONNECTION_MARKER, arkLaunchCommand } from "./ark-launch-command.js";
import type { AgentLaunchContext } from "../agent/agent-sdk-types.js";
import { launchFactory } from "./test-utils/bootstrap.js";

const gateways: ArkProjectGateway[] = [];
afterEach(() => {
  for (const gateway of gateways.splice(0)) gateway.close();
  vi.restoreAllMocks();
});

// Load the production callback without initializing the unrelated daemon dependency graph.
async function sourceNode(file: string, match: (node: ts.Node) => boolean) {
  const source = ts.createSourceFile(
    file,
    await readFile(new URL(file, import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  let found: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (match(node)) found = node;
    else ts.forEachChild(node, visit);
  };
  visit(source);
  if (!found) throw new Error(`Production caller not found: ${file}`);
  return found.getText(source);
}

async function attachAudit() {
  const method = await sourceNode(
    "../agent/agent-manager.ts",
    (node) =>
      ts.isMethodDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "attachLaunchAudit",
  );
  const compiled = ts.transpileModule(`class Caller { ${method} }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function(`${compiled}; return Caller.prototype.attachLaunchAudit;`)() as (
    this: object,
    context: AgentLaunchContext,
    agentId: string,
    client: { provider: string },
    cwd: string,
    opening: { workspaceId: string; modelId?: string },
  ) => Promise<void>;
}

test.each(["codex", "ark-source-codex"])(
  "bootstrap prepares the selected Ark target while audit providerId remains source %s",
  async (source) => {
    const home = "/tmp/ark-bootstrap-boundary";
    const config = MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } });
    for (const id of ["ark-source", "ark-target"]) {
      config.arkConnections[id] = {
        id,
        endpoint: `ep-${id}`,
        models: {
          first: { endpoint: `ep-${id}` },
          second: { endpoint: `ep-${id}-SECOND` },
        },
        defaultModelId: "first",
        api_key: "ARK_BOUNDARY_KEY",
        base_url: "https://model.example/v3",
        wire_api: "responses",
        agents: ["codex"],
        addTerminal: false,
      };
      config.providers[`${id}-codex`] = {
        command: arkLaunchCommand(home, id, "codex"),
        env: { [ARK_CONNECTION_MARKER]: id, [ARK_AGENT_MARKER]: "codex" },
      };
    }
    const authorize = vi.fn(async () => ({ allowed: true }));
    const gateway = new ArkProjectGateway({
      enabled: () => true,
      authorize: authorize as never,
      credential: async () => ({ value: "fixture-secret", status: "found" }),
      fetchImplementation: vi.fn(),
    });
    gateways.push(gateway);
    const prepare = vi.spyOn(ArkProjectGateway.prototype, "prepareProvider");
    const configuredHooks = vi.fn(() => ({ env: {} }));
    const factory = await launchFactory({
      config: { paseoHome: home },
      daemonConfigStore: { get: () => config },
      arkGateway: gateway,
      workspaceRegistry: { get: async () => null },
      projectRegistry: { get: async () => null },
      createProjectToolAuditLaunchContext: () => ({ env: {} }),
      resolvePaseoCliExecutablePath: () => undefined,
      createConfiguredAgentHooksLaunchContext: configuredHooks,
      projectNetworkEnforcer: {},
      prepareProjectAgentNetworkEnvironment: async () => ({
        PASEO_PROJECT_NETWORK_ISOLATION: "1",
        PASEO_PROJECT_PROXY_PORT: "43124",
      }),
      prepareManagedClaudeModel: vi.fn(),
    });
    const observed = vi.fn(factory);
    const manager = {
      agents: new Map([["switch-agent", { provider: source }]]),
      projectToolAuditLaunchContextFactory: observed,
    };
    const context: AgentLaunchContext = {};
    await (
      await attachAudit()
    ).call(manager, context, "switch-agent", { provider: "ark-target-codex" }, home, {
      workspaceId: "workspace-a",
      modelId: "second",
    });
    expect(observed).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "ark-target-codex",
        providerId: source,
        modelId: "second",
      }),
    );
    expect(configuredHooks).toHaveBeenCalledWith(expect.objectContaining({ provider: source }));
    expect(prepare.mock.calls.at(-1)?.[0].providerId).toBe("ark-target-codex");
    expect(prepare.mock.calls.at(-1)?.[0].workspaceId).toBe("workspace-a");
    expect(prepare.mock.calls.at(-1)?.[0].modelId).toBe("second");
    expect(context.env?.PASEO_ARK_PROJECT_TOKEN).toBeUndefined();
    expect(context.env?.PASEO_ARK_PROJECT_PORT).toBeUndefined();
    expect(context.env?.PASEO_ARK_AGENT_MODEL).toContain('"endpoint":"ep-ark-target-SECOND"');
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        request: { kind: "http", method: "POST", url: "https://model.example/v3/responses" },
      }),
    );
    expect(typeof context.prepareModel).toBe("function");
    await context.prepareModel!("first");
    expect(context.env?.PASEO_ARK_MODEL_ID).toBe("first~ep-ark-target");
    expect(context.env?.PASEO_ARK_PROJECT_LEASE).toBeUndefined();
    expect(context.env?.PASEO_ARK_AGENT_MODEL).toContain('"endpoint":"ep-ark-target"');
    const validatedModel = context.env?.PASEO_ARK_AGENT_MODEL;
    await expect(context.prepareModel!("missing")).rejects.toThrow(/Ark model/);
    expect(context.env?.PASEO_ARK_AGENT_MODEL).toBe(validatedModel);
    await context.prepareModel!("paseo-ark/second");
    expect(context.env?.PASEO_ARK_AGENT_MODEL).toContain('"requestedModelId":"second"');
  },
);
