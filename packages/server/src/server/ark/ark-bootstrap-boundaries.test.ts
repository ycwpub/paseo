import { readFile } from "node:fs/promises";
import ts from "typescript";
import { afterEach, expect, test, vi } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { ArkProjectGateway } from "./ark-project-gateway.js";
import { ARK_AGENT_MARKER, ARK_CONNECTION_MARKER, arkLaunchCommand } from "./ark-launch-command.js";
import type { AgentLaunchContext } from "../agent/agent-sdk-types.js";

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

async function launchFactory(bindings: Record<string, unknown>) {
  const call = await sourceNode(
    "../bootstrap.ts",
    (node) =>
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "setProjectToolAuditLaunchContextFactory",
  );
  const compiled = ts.transpileModule(call, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  let factory!: (input: Record<string, unknown>) => Promise<AgentLaunchContext>;
  const agentManager = {
    setProjectToolAuditLaunchContextFactory(value: typeof factory) {
      factory = value;
    },
  };
  new Function(...Object.keys(bindings), "agentManager", compiled)(
    ...Object.values(bindings),
    agentManager,
  );
  return factory;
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
    opening: { workspaceId: string },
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
    const gateway = new ArkProjectGateway({
      enabled: () => true,
      authorize: vi.fn() as never,
      credential: async () => ({ value: "fixture-secret", status: "found" }),
      fetchImplementation: vi.fn(),
    });
    gateways.push(gateway);
    const issue = vi.spyOn(gateway, "issue");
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
    });
    expect(observed).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "ark-target-codex", providerId: source }),
    );
    expect(configuredHooks).toHaveBeenCalledWith(expect.objectContaining({ provider: source }));
    expect(prepare.mock.calls.at(-1)?.[0].providerId).toBe("ark-target-codex");
    expect(prepare.mock.calls.at(-1)?.[0].workspaceId).toBe("workspace-a");
    expect(context.env?.PASEO_ARK_PROJECT_TOKEN).toMatch(/^[a-f0-9]{64}$/);
    expect(context.env?.PASEO_ARK_PROJECT_PORT).toBe("43124");
    expect(issue.mock.calls.at(-1)?.[0].connection.id).toBe("ark-target");
  },
);
