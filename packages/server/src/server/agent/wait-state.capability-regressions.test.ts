import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import { toAgentPayload } from "./agent-projections.js";
import { AgentSnapshotPayloadSchema, ServerInfoStatusPayloadSchema } from "../messages.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentClient, AgentSession, AgentStreamEvent } from "./agent-sdk-types.js";
import { Session } from "../session.js";

describe("agent wait public wiring", () => {
  it("publishes actual tool/question transitions through manager events and the wire snapshot", async () => {
    const directory = mkdtempSync(join(tmpdir(), "paseo-wait-"));
    let subscriber: ((event: AgentStreamEvent) => void) | undefined;
    const capabilities = {
      supportsStreaming: true,
      supportsSessionPersistence: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    };
    const session: AgentSession = {
      provider: "codex",
      id: "session",
      capabilities,
      run: async () => ({ sessionId: "session", finalText: "", timeline: [] }),
      startTurn: async () => ({ turnId: "t" }),
      subscribe: (callback) => {
        subscriber = callback;
        return () => {
          subscriber = undefined;
        };
      },
      streamHistory: async function* () {},
      getRuntimeInfo: async () => ({ provider: "codex", sessionId: "session" }),
      getAvailableModes: async () => [],
      getCurrentMode: async () => null,
      setMode: async () => {},
      getPendingPermissions: () => [],
      respondToPermission: async () => {},
      describePersistence: () => null,
      interrupt: async () => {},
      close: async () => {},
    };
    const client: AgentClient = {
      provider: "codex",
      capabilities,
      isAvailable: async () => true,
      createSession: async () => session,
      resumeSession: async () => session,
      fetchCatalog: async () => ({ models: [], modes: [] }),
    };
    const manager = new AgentManager({ clients: { codex: client }, logger: createTestLogger() });
    const changes: string[] = [];
    const unsubscribe = manager.subscribe(
      (event) => {
        if (event.type === "agent_state") changes.push(event.agent.waitState?.reason ?? "none");
      },
      { replayState: false },
    );
    try {
      const agent = await manager.createAgent(
        { provider: "codex", cwd: directory },
        "00000000-0000-4000-8000-000000000001",
        { workspaceId: undefined },
      );
      subscriber!({ type: "turn_started", provider: "codex", turnId: "t" });
      await vi.waitFor(() =>
        expect(manager.getAgent(agent.id)?.waitState?.reason).toBe("provider"),
      );
      subscriber!({
        type: "timeline",
        provider: "codex",
        turnId: "t",
        item: {
          type: "tool_call",
          callId: "call",
          name: "shell",
          status: "running",
          error: null,
          detail: { type: "unknown", input: {}, output: {} },
        },
      });
      await vi.waitFor(() => expect(manager.getAgent(agent.id)?.waitState?.reason).toBe("tool"));
      const questionId = await manager.requestFrameworkPermission(agent.id, {
        request: { kind: "question", title: "Which environment?" },
        onResponse: async () => {},
      });
      expect(manager.getAgent(agent.id)?.waitState?.reason).toBe("question");
      await manager.respondToPermission(agent.id, questionId, { behavior: "allow" });
      expect(manager.getAgent(agent.id)?.waitState?.reason).toBe("tool");
      const enrich = (
        Session.prototype as unknown as {
          enrichAgentPayload(
            payload: ReturnType<typeof toAgentPayload>,
          ): Promise<ReturnType<typeof toAgentPayload>>;
        }
      ).enrichAgentPayload;
      const payload = await enrich.call(
        {
          agentManager: manager,
          agentStorage: { get: async () => null },
        },
        toAgentPayload(manager.getAgent(agent.id)!),
      );
      expect(AgentSnapshotPayloadSchema.parse(payload).waitState).toMatchObject({
        reason: "tool",
        detail: "shell",
      });
      subscriber!({ type: "turn_completed", provider: "codex", turnId: "t" });
      await vi.waitFor(() => expect(manager.getAgent(agent.id)?.waitState).toBeNull());
      expect(changes).toEqual(expect.arrayContaining(["provider", "tool", "question", "none"]));
      await manager.closeAgent(agent.id);
    } finally {
      unsubscribe();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps the capability, optional schema, export, and cancellation adapter reachable", () => {
    const websocket = readFileSync(new URL("../websocket-server.ts", import.meta.url), "utf8");
    expect(websocket).toContain("agentWaitState: true");
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "host",
        features: { agentWaitState: true },
      }).features?.agentWaitState,
    ).toBe(true);
    const exports = readFileSync(
      new URL("../../../../protocol/src/extension-resource-exports.ts", import.meta.url),
      "utf8",
    );
    expect(exports).toContain('export * from "./agent-wait-state.js"');
    const manager = readFileSync(new URL("./agent-manager.ts", import.meta.url), "utf8");
    expect(manager).toContain("clearCanceledAgentWait(agent)");
    const session = readFileSync(new URL("../session.ts", import.meta.url), "utf8");
    expect(session).toContain(
      "enrichAgentWaitPayload(payload, this.agentManager.getAgent(payload.id))",
    );
    expect(session).toContain("enrichAgentPayload: (payload) => this.enrichAgentPayload(payload)");
  });
});
