import { describe, expect, it, vi } from "vitest";
import { AgentManager } from "../agent/agent-manager.js";
import type { AgentClient, AgentLaunchContext, AgentSession } from "../agent/agent-sdk-types.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { prepareProjectAgentNetworkEnvironment } from "./project-agent-network-boundary.js";

describe("Project agent network launch boundary", () => {
  it("prepares fresh enforcement for create, resume, import and reload", async () => {
    const contexts: AgentLaunchContext[] = [];
    const capabilities = {
      supportsStreaming: false,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    };
    const session = (): AgentSession =>
      ({
        id: "provider-session",
        provider: "codex",
        capabilities,
        subscribe: () => () => {},
        streamHistory: async function* () {},
        getRuntimeInfo: async () => ({
          provider: "codex",
          sessionId: "provider-session",
          model: null,
          modeId: null,
        }),
        getAvailableModes: async () => [],
        getCurrentMode: async () => null,
        getPendingPermissions: () => [],
        getAvailableFeatures: async () => [],
        describePersistence: () => ({ provider: "codex", sessionId: "provider-session" }),
        close: async () => {},
      }) as AgentSession;
    const client = {
      provider: "codex",
      capabilities,
      isAvailable: async () => true,
      fetchCatalog: async () => ({ models: [], modes: [] }),
      createSession: async (_config: unknown, context: AgentLaunchContext) => {
        contexts.push(context);
        return session();
      },
      resumeSession: async (_handle: unknown, _config: unknown, context: AgentLaunchContext) => {
        contexts.push(context);
        return session();
      },
      importSession: async (_input: unknown, context: { launchContext: AgentLaunchContext }) => {
        contexts.push(context.launchContext);
        return {
          session: session(),
          config: { provider: "codex", cwd: process.cwd() },
          timeline: [],
        };
      },
    } as unknown as AgentClient;
    const prepare = vi.fn(async () => ({
      PASEO_PROJECT_NETWORK_ISOLATION: "1",
      GENERATION: String(contexts.length + 1),
    }));
    const manager = new AgentManager({
      clients: { codex: client },
      logger: createTestLogger(),
      projectToolAuditLaunchContextFactory: async ({ workspaceId }) => ({
        env: await prepareProjectAgentNetworkEnvironment({
          platform: "darwin",
          workspaceId,
          enforcer: { prepareScopedExecutionEnvironment: prepare },
        }),
      }),
    });
    try {
      const created = await manager.createAgent(
        { provider: "codex", cwd: process.cwd() },
        undefined,
        { workspaceId: "workspace-a" },
      );
      await manager.resumeAgentFromPersistence(
        { provider: "codex", sessionId: "persisted", metadata: { cwd: process.cwd() } },
        undefined,
        undefined,
        { workspaceId: "workspace-a" },
      );
      await manager.importProviderSession({
        provider: "codex",
        providerHandleId: "imported",
        cwd: process.cwd(),
        workspaceId: "workspace-a",
      });
      await manager.reloadAgentSession(created.id);
      expect(contexts.map((context) => context.env?.GENERATION)).toEqual(["1", "2", "3", "4"]);
      expect(prepare).toHaveBeenCalledTimes(4);
      expect(
        contexts.every((context) => context.env?.PASEO_PROJECT_NETWORK_ISOLATION === "1"),
      ).toBe(true);
    } finally {
      await manager.flush();
    }
  });

  it("propagates failed preparation on macOS and Linux", async () => {
    const enforcer = {
      prepareScopedExecutionEnvironment: vi.fn(async () => {
        throw new Error("unavailable");
      }),
    };
    await expect(
      prepareProjectAgentNetworkEnvironment({ platform: "darwin", workspaceId: "a", enforcer }),
    ).rejects.toThrow("unavailable");
    await expect(
      prepareProjectAgentNetworkEnvironment({
        platform: "linux",
        workspaceId: "a",
        enforcer,
      }),
    ).rejects.toThrow("unavailable");
    expect(enforcer.prepareScopedExecutionEnvironment).toHaveBeenCalledTimes(2);
  });
});
