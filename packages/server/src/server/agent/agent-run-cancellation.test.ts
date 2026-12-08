import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import type { AgentClient, AgentSession, AgentStreamEvent } from "./agent-sdk-types.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

async function fixture() {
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
    emit({
      type: "turn_canceled",
      provider: "codex",
      turnId: manager.getAgent(agent.id)?.activeForegroundTurnId ?? undefined,
      reason: "interrupted",
    });
  });
  let starts = 0;
  const startTurn = vi.fn(async () => ({ turnId: starts++ === 0 ? "old" : "new" }));
  const session: AgentSession = {
    provider: "codex",
    id: "session",
    capabilities,
    run: async () => ({ sessionId: "session", finalText: "", timeline: [] }),
    startTurn,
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
  const manager = new AgentManager({
    clients: { codex: client },
    logger: createTestLogger(),
    paseoHome: home,
    paseoToolsEnabled: false,
  });
  const agent = await manager.createAgent(
    { provider: "codex", cwd: home, model: "original" },
    undefined,
    { workspaceId: "cancel-ownership-test" },
  );
  const work: Promise<unknown>[] = [];
  return {
    manager,
    agent,
    session,
    client,
    startTurn,
    interrupt,
    work,
    emit: (event: AgentStreamEvent) => emit(event),
    close: async () => {
      manager.prepareForShutdown();
      await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      await Promise.allSettled(work);
      rmSync(home, { recursive: true, force: true });
    },
  };
}

it("rechecks recall ownership after waiting behind a foreground mutation", async () => {
  const f = await fixture();
  const { manager, agent, startTurn, interrupt, emit } = f;
  let release!: () => void;
  let gateReleased = false;
  const gate = new Promise<void>((resolve) => {
    release = () => {
      gateReleased = true;
      resolve();
    };
  });
  const internals = manager as unknown as {
    runForegroundMutation(id: string, operation: () => Promise<void>): Promise<void>;
  };
  try {
    const first = manager.runAgent(agent.id, "first");
    f.work.push(first);
    await vi.waitFor(() => expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBe("old"));
    startTurn.mockImplementationOnce(async () => {
      expect(gateReleased).toBe(true);
      return { turnId: "new" };
    });
    const blocking = internals.runForegroundMutation(agent.id, () => gate);
    const recall = manager.cancelAgentRun(agent.id, { expectedTurnId: "old" });
    f.work.push(blocking, recall);
    emit({ type: "turn_completed", provider: "codex", turnId: "old" });
    await first;
    const second = manager.runAgent(agent.id, "second");
    f.work.push(second);
    await vi.waitFor(() => expect(manager.getAgent(agent.id)?.waitState?.reason).toBe("provider"));
    expect(startTurn).toHaveBeenCalledOnce();
    expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBeNull();
    release();
    await blocking;
    await expect(recall).resolves.toEqual({ status: "not_running" });
    await vi.waitFor(() => expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBe("new"));
    expect(interrupt).not.toHaveBeenCalled();
    expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBe("new");
    await expect(manager.cancelAgentRun(agent.id, { expectedTurnId: "new" })).resolves.toEqual({
      status: "settled",
    });
    expect(interrupt).toHaveBeenCalledOnce();
    await second;
  } finally {
    release();
    await f.close();
  }
});

it("rechecks a queued old recall after public recovery accepts a successor", async () => {
  const f = await fixture();
  const { manager, agent, session, client, interrupt, emit } = f;
  let releaseModel!: () => void;
  let releaseCatalog!: () => void;
  const modelGate = new Promise<void>((resolve) => {
    releaseModel = resolve;
  });
  const catalogGate = new Promise<void>((resolve) => {
    releaseCatalog = resolve;
  });
  let model = "original";
  let catalogBlocked = false;
  let recallSettled = false;
  let confirmationSettled = false;
  session.setModel = vi.fn(async (value) => {
    if (value === "alternate") await modelGate;
    model = value ?? "original";
  });
  session.startRecoveryTurn = async (prompt, options, context) => {
    context.assertCurrent();
    const turn = await session.startTurn(prompt, options);
    context.signal.throwIfAborted();
    context.assertCurrent();
    context.submitted(turn.turnId);
    return { ...turn, nativeReplyId: "controlled-new" };
  };
  client.fetchCatalog = async () => {
    if (manager.getAgent(agent.id)?.activeForegroundTurnId === "new") {
      catalogBlocked = true;
      await catalogGate;
    }
    return {
      models: ["original", "alternate"].map((id) => ({ provider: "codex", id, label: id })),
      modes: [],
    };
  };
  try {
    const first = manager.runAgent(agent.id, "first");
    f.work.push(first);
    await vi.waitFor(() => expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBe("old"));
    emit({
      type: "timeline",
      provider: "codex",
      turnId: "old",
      providerWait: { subtype: "capacity", code: "serverOverloaded" },
      item: { type: "error", message: "controlled capacity wait" },
    });
    const action = (await manager.listAgentRecoveryActions(agent.id)).find(
      (row) => row.kind === "once" && row.modelId === "alternate",
    );
    expect(action?.kind).toBe("once");
    const confirmation = manager
      .confirmAgentRecoveryAction(agent.id, action!.actionId)
      .then((receipt) => {
        confirmationSettled = true;
        return receipt;
      });
    f.work.push(confirmation);
    await vi.waitFor(() => expect(session.setModel).toHaveBeenCalledWith("alternate"));
    await first;
    expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBeNull();
    expect(interrupt).toHaveBeenCalledOnce();
    // Recovery owns the lane after canceling old; recall must recheck when that lane is released.
    const recall = manager.cancelAgentRun(agent.id, { expectedTurnId: "old" }).then((result) => {
      recallSettled = true;
      return result;
    });
    f.work.push(recall);
    releaseModel();
    await vi.waitFor(() => expect(catalogBlocked).toBe(true));
    expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBe("new");
    expect(confirmationSettled).toBe(false);
    expect(recallSettled).toBe(false);
    expect(interrupt).toHaveBeenCalledOnce();
    releaseCatalog();
    await expect(confirmation).resolves.toMatchObject({ status: "accepted", nativeTurnId: "new" });
    expect(manager.getAgentRecoveryAction(agent.id, action!.actionId)).toMatchObject({
      status: "accepted",
      nativeTurnId: "new",
    });
    await expect(recall).resolves.toEqual({ status: "not_running" });
    expect(interrupt).toHaveBeenCalledOnce();
    expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBe("new");
    expect(model).toBe("alternate");
    emit({ type: "turn_canceled", provider: "codex", turnId: "old", reason: "delayed old cancel" });
    emit({ type: "turn_completed", provider: "codex", turnId: "foreign" });
    await manager.listAgentRecoveryActions(agent.id);
    expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBe("new");
    expect(model).toBe("alternate");
    expect(manager.getAgentRecoveryRestoration(agent.id, action!.actionId)?.status).toBe("pending");
    await expect(manager.cancelAgentRun(agent.id, { expectedTurnId: "new" })).resolves.toEqual({
      status: "settled",
    });
    expect(interrupt).toHaveBeenCalledTimes(2);
    await manager.listAgentRecoveryActions(agent.id);
    await manager.flushForShutdown();
    expect(manager.getAgentRecoveryRestoration(agent.id, action!.actionId)?.status).toBe(
      "restored",
    );
    expect(model).toBe("original");
  } finally {
    releaseModel();
    releaseCatalog();
    await f.close();
  }
});
