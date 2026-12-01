import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import type { AgentClient, AgentSession, AgentStreamEvent } from "./agent-sdk-types.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

it("rechecks recall ownership after waiting behind a foreground mutation", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "paseo-cancel-ownership-"));
  let emit!: (event: AgentStreamEvent) => void;
  const capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: false,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: false,
    supportsToolInvocations: false,
  };
  const interrupt = vi.fn(async () => {
    emit({ type: "turn_canceled", provider: "codex", turnId: "new", reason: "interrupted" });
  });
  let starts = 0;
  const session: AgentSession = {
    provider: "codex",
    id: "session",
    capabilities,
    run: async () => ({ sessionId: "session", finalText: "", timeline: [] }),
    startTurn: async () => ({ turnId: starts++ === 0 ? "old" : "new" }),
    subscribe: (callback) => {
      emit = callback;
      return () => {};
    },
    streamHistory: async function* () {},
    getRuntimeInfo: async () => ({ provider: "codex", sessionId: "session" }),
    getAvailableModes: async () => [],
    getCurrentMode: async () => null,
    setMode: async () => {},
    getPendingPermissions: () => [],
    respondToPermission: async () => {},
    describePersistence: () => null,
    interrupt,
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
  const agent = await manager.createAgent({ provider: "codex", cwd: home }, undefined, {});
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const internals = manager as unknown as {
    runForegroundMutation(id: string, operation: () => Promise<void>): Promise<void>;
  };
  try {
    const first = manager.runAgent(agent.id, "first");
    await vi.waitFor(() => expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBe("old"));
    const blocking = internals.runForegroundMutation(agent.id, () => gate);
    const recall = manager.cancelAgentRun(agent.id, { expectedTurnId: "old" });
    emit({ type: "turn_completed", provider: "codex", turnId: "old" });
    await first;
    const second = manager.runAgent(agent.id, "second");
    await vi.waitFor(() => expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBe("new"));
    release();
    await blocking;
    await expect(recall).resolves.toEqual({ status: "not_running" });
    expect(interrupt).not.toHaveBeenCalled();
    expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBe("new");
    await expect(manager.cancelAgentRun(agent.id, { expectedTurnId: "new" })).resolves.toEqual({
      status: "settled",
    });
    expect(interrupt).toHaveBeenCalledOnce();
    await second;
  } finally {
    release();
    await manager.closeAgent(agent.id);
    rmSync(home, { recursive: true, force: true });
  }
});
