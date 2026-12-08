import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AgentManager, type ManagedAgent } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import type { AgentClient, AgentSession, AgentStreamEvent } from "./agent-sdk-types.js";
import { ConfirmedRecoveryStore } from "./confirmed-recovery-store.js";
import type { ConfirmedRecoveryController } from "./confirmed-recovery.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  LarkConversationTransport,
  type LarkConversationBinding,
} from "../channels/lark/lark-conversation-transport.js";
import { normalizeLarkCardAction } from "../channels/lark/lark-sdk-transport.js";
import type {
  LarkCardEventHandlers,
  LarkSendMessageInput,
} from "../channels/lark/lark-transport-types.js";

// Locate the last direct checkpoint structurally so unrelated source lines cannot move the race.
function dispatchBoundary(kind: "once" | "fixed"): RegExp {
  const source = readFileSync(new URL("./agent-manager.ts", import.meta.url), "utf8");
  const start = source.indexOf("private async dispatchConfirmedRecovery(");
  const end = source.indexOf("private async drainRecoveryStream(", start);
  const fixed = source.indexOf('if (action.kind === "fixed")', start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(fixed);
  const offset = source
    .slice(0, kind === "fixed" ? end : fixed)
    .lastIndexOf("check.assertCurrent();");
  expect(offset).toBeGreaterThan(start);
  const line = source.slice(0, offset).split("\n").length;
  return new RegExp(`AgentManager\\.dispatchConfirmedRecovery .*agent-manager\\.ts:${line}:\\d+`);
}

function actionValue(value: unknown, actionId: string): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  if (row.kind === "paseo_recovery" && row.actionId === actionId && !row.operation) return row;
  for (const child of Object.values(row)) {
    const found = actionValue(child, actionId);
    if (found) return found;
  }
}

async function setup(kind: "once" | "fixed", revoke = true) {
  const evidence = process.env.Q1_EVIDENCE;
  if (evidence) mkdirSync(evidence, { recursive: true });
  const home = mkdtempSync(join(evidence ?? tmpdir(), "q1-home-"));
  const logger = createTestLogger();
  let emit!: (event: AgentStreamEvent) => void;
  let ordinal = 0;
  let model: string | null = "original";
  let available = true;
  let authorized = true;
  let armed = false;
  let scheduled = false;
  let onRevoked: (() => void) | undefined;
  const trace: Record<string, unknown>[] = [];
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
    id: "q1-session",
    capabilities,
    run: async () => ({ sessionId: "q1-session", finalText: "", timeline: [] }),
    startTurn: vi.fn(async (prompt) => {
      const turnId = `native-${++ordinal}`;
      trace.push({ type: "native-start", turnId, prompt, model, authorized });
      return { turnId };
    }),
    startRecoveryTurn: async (prompt, options, context) => {
      context.assertCurrent();
      const turn = await session.startTurn(prompt, options);
      context.signal.throwIfAborted();
      context.assertCurrent();
      context.submitted(turn.turnId);
      return { ...turn, nativeReplyId: `synthetic-${turn.turnId}` };
    },
    setModel: vi.fn(async (value) => {
      model = value;
    }),
    subscribe: (handler) => {
      emit = handler;
      return () => {};
    },
    streamHistory: async function* () {},
    getRuntimeInfo: async () => ({ provider: "codex", sessionId: "q1-session", model }),
    getAvailableModes: async () => [],
    getCurrentMode: async () => null,
    setMode: async () => {},
    setThinkingOption: async () => {},
    setFeature: async () => {},
    getPendingPermissions: () => [],
    respondToPermission: async () => {},
    describePersistence: () => null,
    interrupt: vi.fn(async () => {
      emit({
        type: "turn_canceled",
        provider: "codex",
        turnId: `native-${ordinal}`,
        reason: "interrupted",
      });
    }),
    close: async () => {},
  };
  const client: AgentClient = {
    provider: "codex",
    capabilities,
    isAvailable: async () => available,
    createSession: async () => session,
    resumeSession: async () => session,
    fetchCatalog: async () => ({
      models: ["original", "alternate", "manual"].map((id) => ({
        provider: "codex",
        id,
        label: id,
      })),
      modes: [],
    }),
  };
  const storage = new AgentStorage(join(home, "agents"), logger);
  await storage.initialize();
  const manager = new AgentManager({
    clients: { codex: client },
    logger,
    paseoHome: home,
    registry: storage,
    confirmedRecovery: { now: Date.now },
    runLiveness: { enabled: true },
  });
  const agent = await manager.createAgent(
    { provider: "codex", cwd: home, model: "original" },
    undefined,
    { workspaceId: "q1-test" },
  );
  const stream = manager.streamAgent(agent.id, "PRIVATE original input");
  await stream.next();
  const state = () => manager.getAgent(agent.id)!;
  const runtime = () =>
    (manager as unknown as { agents: Map<string, ManagedAgent> }).agents.get(agent.id)!;
  const controller = (manager as unknown as { confirmedRecovery: ConfirmedRecoveryController })
    .confirmedRecovery;
  const apply = storage.applySnapshot.bind(storage);
  vi.spyOn(storage, "applySnapshot").mockImplementation(async (snapshot, options) => {
    trace.push({ type: "snapshot", model: snapshot.config.model, authorized });
    await apply(snapshot, options);
  });
  const boundary = dispatchBoundary(kind);
  let handlers: LarkCardEventHandlers | undefined;
  const sent: LarkSendMessageInput[] = [];
  const binding: LarkConversationBinding = {
    botId: "q1-bot",
    appId: "q1-app",
    agentId: agent.id,
    chatId: "q1-chat",
    userOpenId: "q1-user",
    sourceMessageId: "q1-source",
    replyMessageId: "q1-source",
    config: {
      enabled: true,
      appId: "q1-app",
      appSecret: "SYNTHETIC",
      domain: "feishu",
      encryptKey: null,
      verificationToken: null,
      target: { kind: "workspace", provider: null, model: null, cwd: null, workspaceId: null },
      substitute: { enabled: false, openId: null, name: null },
    },
  };
  const transport = new LarkConversationTransport({
    agentManager: manager,
    logger,
    receiptsPath: join(home, "receipts.json"),
    subscribeAgentEvents: false,
    resolveBindings: (id) => {
      const stack = new Error().stack ?? "";
      if (armed && !scheduled && boundary.test(stack)) {
        scheduled = true;
        trace.push({ type: "last-direct-check", model: state().config.model, authorized, stack });
        if (revoke)
          queueMicrotask(() => {
            authorized = false;
            trace.push({ type: "revoked", permanentModel: state().config.model, model, ordinal });
            onRevoked?.();
          });
      }
      return authorized && id === agent.id ? [binding] : [];
    },
    adapter: {
      startEvents: async (_config, _handler, cards) => {
        handlers = cards;
        return { close: () => {} };
      },
      sendMessage: async (_config, input) => {
        sent.push(input);
        return { messageId: "q1-card", threadId: null };
      },
    },
  });
  await transport.startBotEvents(binding.botId, binding.config, async () => {});
  emit({
    type: "timeline",
    provider: "codex",
    turnId: "native-1",
    providerWait: { subtype: "capacity", code: "serverOverloaded" },
    item: { type: "error", message: "owned capacity" },
  });
  const action = (await manager.listAgentRecoveryActions(agent.id)).find(
    (candidate) => candidate.kind === kind && candidate.modelId === "alternate",
  )!;
  expect(action).toBeTruthy();
  await transport.publishPending(agent.id);
  const value = actionValue(JSON.parse(sent[0].content), action.actionId);
  expect(value).toBeTruthy();
  const callback = normalizeLarkCardAction(
    {
      header: { app_id: binding.appId },
      event: {
        operator: { open_id: binding.userOpenId },
        context: { open_chat_id: binding.chatId, open_message_id: "q1-card" },
        action: { value },
      },
    },
    binding.appId,
  )!;
  expect(callback).toBeTruthy();
  const store = new ConfirmedRecoveryStore(home, { now: Date.now });
  const receipt = () => manager.getAgentRecoveryAction(agent.id, action.actionId);
  function save(label: string, extra: Record<string, unknown> = {}) {
    const observation = {
      label,
      home,
      action,
      callback,
      trace,
      receipt: receipt(),
      restoration: manager.getAgentRecoveryRestoration(agent.id, action.actionId),
      permanentModel: state().config.model,
      nativeModel: model,
      ordinal,
      privateDisk: JSON.parse(readFileSync(store.path, "utf8")),
      ...extra,
    };
    writeFileSync(join(home, `${label}.json`), JSON.stringify(observation, null, 2) + "\n", {
      flag: "wx",
    });
    console.log("Q1_OBSERVATION", JSON.stringify(observation));
  }
  return {
    manager,
    agent,
    session,
    storage,
    transport,
    home,
    state,
    runtime,
    controller,
    action,
    trace,
    receipt,
    store,
    save,
    emit: (event: AgentStreamEvent) => emit(event),
    model: () => model,
    availability: (enabled: boolean) => {
      available = enabled;
    },
    revoked: (fn: () => void) => {
      onRevoked = fn;
    },
    confirm: async () => {
      armed = true;
      const reply = await handlers!.onCardAction(callback);
      save("after-confirm", { reply, scheduled, authorized, stored: await storage.get(agent.id) });
      expect(scheduled, "actual Manager last direct checkpoint reached").toBe(true);
      expect(
        trace.find((row) => row.type === "native-start" && row.turnId === "native-2"),
      ).toMatchObject({ authorized: true, model: "alternate", prompt: "PRIVATE original input" });
      if (revoke) {
        expect(trace.find((row) => row.type === "revoked")).toMatchObject({
          permanentModel: "original",
          ordinal: 2,
        });
        expect(reply).toMatchObject({ toast: { type: "error" } });
      } else expect(reply).toMatchObject({ toast: { type: "success" } });
      return reply;
    },
    close: async () => {
      await transport.close();
      manager.prepareForShutdown();
      if (manager.getAgent(agent.id)) await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      await stream.return(undefined);
      if (!evidence) rmSync(home, { recursive: true, force: true });
    },
  };
}

function acceptedTruth(f: Awaited<ReturnType<typeof setup>>, revoked = true) {
  expect(f.receipt()).toMatchObject({
    status: "accepted",
    actionId: f.action.actionId,
    nativeTurnId: "native-2",
    ...(revoked ? { error: expect.any(String) } : {}),
  });
  expect(f.store.get(f.agent.id, f.action.actionId)).toEqual(f.receipt());
  const operation = JSON.parse(readFileSync(f.store.path, "utf8")).operations.find(
    (row: { actionId: string }) => row.actionId === f.action.actionId,
  );
  expect(operation).toMatchObject({
    status: "accepted",
    nativeTurnId: "native-2",
    originalInput: { prompt: "PRIVATE original input" },
    binding: { confirmedBy: { clientId: "lark:q1-app:q1-user" } },
  });
  expect(f.receipt()).not.toHaveProperty("originalInput");
  expect(f.receipt()).not.toHaveProperty("binding");
}

describe("live trusted authorization at actual Manager dispatch return", () => {
  it.each(["once", "fixed"] as const)(
    "revoked %s retains accepted truth, original policy and matching terminal cleanup",
    async (kind) => {
      const f = await setup(kind);
      try {
        await f.confirm();
        expect(f.state().config.model, "no fixed commit after revocation").toBe("original");
        expect((await f.storage.get(f.agent.id))?.config?.model, "fixed projection unwound").toBe(
          "original",
        );
        acceptedTruth(f);
        if (kind === "once")
          expect(f.manager.getAgentRecoveryRestoration(f.agent.id, f.action.actionId)).toEqual({
            status: "pending",
          });
        f.emit({ type: "turn_completed", provider: "codex", turnId: "foreign" });
        await f.manager.listAgentRecoveryActions(f.agent.id);
        expect(f.model()).toBe("alternate");
        f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
        await vi.waitFor(() => expect(f.model()).toBe("original"));
        await f.manager.flushForShutdown();
        if (kind === "once")
          expect(f.manager.getAgentRecoveryRestoration(f.agent.id, f.action.actionId)).toEqual({
            status: "restored",
          });
        acceptedTruth(f);
        expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId)).toEqual(
          f.receipt(),
        );
        expect(f.session.startTurn).toHaveBeenCalledTimes(2);
        expect(f.session.interrupt).toHaveBeenCalledOnce();
        f.save("after-terminal");
      } finally {
        await f.close();
      }
    },
  );

  it.each(["once", "fixed"] as const)(
    "revoked %s restores before later input without replaying the accepted action",
    async (kind) => {
      const f = await setup(kind);
      let replacement: AsyncGenerator<AgentStreamEvent> | undefined;
      try {
        await f.confirm();
        acceptedTruth(f);
        replacement = await f.manager.replaceAgentRun(f.agent.id, "later input");
        await replacement.next();
        expect(
          f.trace.find((row) => row.type === "native-start" && row.turnId === "native-3"),
        ).toMatchObject({ model: "original", prompt: "later input" });
        expect(f.state().config.model).toBe("original");
        expect(f.session.startTurn).toHaveBeenCalledTimes(3);
        acceptedTruth(f);
        f.save("after-input");
      } finally {
        await replacement?.return(undefined);
        await f.close();
      }
    },
  );

  it.each(["once", "fixed"] as const)("authorized %s still succeeds normally", async (kind) => {
    const f = await setup(kind, false);
    try {
      await f.confirm();
      acceptedTruth(f, false);
      expect(f.receipt()).not.toHaveProperty("error");
      expect(f.state().config.model).toBe(kind === "fixed" ? "alternate" : "original");
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await vi.waitFor(() => expect(f.state().activeTurnId).toBeNull());
      await f.manager.flushForShutdown();
      expect(f.model()).toBe(kind === "fixed" ? "alternate" : "original");
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId)).toEqual(
        f.receipt(),
      );
      expect(f.session.startTurn).toHaveBeenCalledTimes(2);
      f.save("normal-terminal");
    } finally {
      await f.close();
    }
  });

  it("unwinds fixed disk projection even when native restoration is unavailable, and blocks later input", async () => {
    const f = await setup("fixed");
    try {
      f.revoked(() => f.availability(false));
      await f.confirm();
      expect(f.state().config.model).toBe("original");
      expect((await f.storage.get(f.agent.id))?.config?.model).toBe("original");
      acceptedTruth(f);
      const blocked = await f.manager.replaceAgentRun(f.agent.id, "blocked input");
      await expect(blocked.next()).rejects.toThrow("could not be restored");
      await blocked.return(undefined);
      expect(f.session.startTurn).toHaveBeenCalledTimes(2);
      f.availability(true);
      const replacement = await f.manager.replaceAgentRun(f.agent.id, "later input");
      await replacement.next();
      expect(f.model()).toBe("original");
      await replacement.return(undefined);
      f.save("restoration-recovered");
    } finally {
      await f.close();
    }
  });

  it("retains accepted identity on fixed projection cleanup failure, then restores through the same owner", async () => {
    const f = await setup("fixed");
    const apply = vi.mocked(f.storage.applySnapshot).getMockImplementation()!;
    let failed = false;
    const failCleanup: typeof apply = async (snapshot, options) => {
      if (!failed && snapshot.config.model === "original") {
        failed = true;
        throw new Error("Q1 original projection cleanup failed");
      }
      await apply(snapshot, options);
    };
    try {
      f.revoked(() => {
        vi.mocked(f.storage.applySnapshot).mockImplementation(failCleanup);
      });
      await f.confirm();
      expect(failed).toBe(true);
      acceptedTruth(f);
      expect(f.receipt()?.error).toContain("cleanup failed");
      expect(f.state().config.model).toBe("original");
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await vi.waitFor(() => expect(f.model()).toBe("original"));
      await f.manager.flushForShutdown();
      expect((await f.storage.get(f.agent.id))?.config?.model).toBe("original");
      expect(f.session.startTurn).toHaveBeenCalledTimes(2);
      f.save("cleanup-recovered");
    } finally {
      await f.close();
    }
  });

  it("does not restore a revoked once override into a foreign session", async () => {
    const f = await setup("once");
    try {
      await f.confirm();
      acceptedTruth(f);
      const calls = vi.mocked(f.session.setModel!).mock.calls.length;
      const foreign = { ...f.session, id: "foreign-session", setModel: vi.fn(async () => {}) };
      f.runtime().session = foreign;
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await f.manager.listAgentRecoveryActions(f.agent.id);
      await f.controller.restore(f.runtime(), {
        type: "turn_completed",
        provider: "codex",
        turnId: "native-2",
      });
      expect(foreign.setModel).not.toHaveBeenCalled();
      expect(f.session.setModel).toHaveBeenCalledTimes(calls);
      acceptedTruth(f);
      f.save("foreign-session");
    } finally {
      f.runtime().session = f.session;
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await f.manager.listAgentRecoveryActions(f.agent.id);
      await f.close();
    }
  });

  it("does not overwrite a later explicit model intent after accepted fixed revocation", async () => {
    const f = await setup("fixed");
    let later: Promise<void> | undefined;
    try {
      f.revoked(() => {
        later = f.manager.setAgentModel(f.agent.id, "manual");
      });
      await f.confirm();
      await later;
      acceptedTruth(f);
      expect(f.state().config.model).toBe("manual");
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await f.manager.listAgentRecoveryActions(f.agent.id);
      await f.manager.flushForShutdown();
      expect((await f.storage.get(f.agent.id))?.config?.model).toBe("manual");
      expect(f.model()).toBe("manual");
      expect(f.session.startTurn).toHaveBeenCalledTimes(2);
      f.save("explicit-model");
    } finally {
      await f.close();
    }
  });

  it("detects ownership lost during awaited fixed projection cleanup without restoring a foreign session", async () => {
    const f = await setup("fixed");
    const apply = vi.mocked(f.storage.applySnapshot).getMockImplementation()!;
    const foreign = { ...f.session, id: "foreign-cleanup", setModel: vi.fn(async () => {}) };
    const loseOwnership: typeof apply = async (snapshot, options) => {
      await apply(snapshot, options);
      if (snapshot.config.model === "original") f.runtime().session = foreign;
    };
    try {
      f.revoked(() => {
        vi.mocked(f.storage.applySnapshot).mockImplementation(loseOwnership);
      });
      await f.confirm();
      acceptedTruth(f);
      expect(f.receipt()?.error).toContain("cleanup ownership expired");
      expect((await f.storage.get(f.agent.id))?.config?.model).toBe("original");
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await f.manager.listAgentRecoveryActions(f.agent.id);
      expect(foreign.setModel).not.toHaveBeenCalled();
      expect(f.session.setModel).toHaveBeenCalledOnce();
      expect(f.session.startTurn).toHaveBeenCalledTimes(2);
      f.save("cleanup-ownership-lost");
    } finally {
      vi.mocked(f.storage.applySnapshot).mockImplementation(apply);
      f.runtime().session = f.session;
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await f.manager.listAgentRecoveryActions(f.agent.id);
      await f.close();
    }
  });
});
