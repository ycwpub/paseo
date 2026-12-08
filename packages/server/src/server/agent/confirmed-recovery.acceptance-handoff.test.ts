import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { ConfirmedRecoveryController } from "./confirmed-recovery.js";
import type { AgentClient, AgentSession, AgentStreamEvent } from "./agent-sdk-types.js";
import {
  ConfirmedRecoveryStore,
  recoveryFileIO,
  RecoveryStoreSchema,
} from "./confirmed-recovery-store.js";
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

type Fault = "projection" | "checkpoint" | "revocation" | "receipt" | "clean";
const input = "PRIVATE immutable original input\npreserve whitespace";

function callbackValue(value: unknown, actionId: string): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Record<string, unknown>;
  if (row.kind === "paseo_recovery" && row.actionId === actionId && !row.operation) return row;
  for (const child of Object.values(row)) {
    const found = callbackValue(child, actionId);
    if (found) return found;
  }
}

async function fixture(fault: Fault = "projection", kind: "once" | "fixed" = "fixed") {
  const evidence = process.env.HANDOFF_EVIDENCE;
  const home = mkdtempSync(join(evidence ?? tmpdir(), "acceptance-handoff-"));
  const logger = createTestLogger();
  const trace: Record<string, unknown>[] = [];
  const streams: AsyncGenerator<AgentStreamEvent>[] = [];
  let emit!: (event: AgentStreamEvent) => void;
  let ordinal = 0;
  let model: string | null = "original";
  let authorized = true;
  let catalog = ["original", "alternate", "manual"];
  let armed = false;
  let failed = false;
  let failNativeRestore = false;
  let failProjectionCleanup = false;
  let onProjection: (() => void) | undefined;
  let laterIntent: Promise<void> | undefined;
  const capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: false,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  };
  const session: AgentSession = {
    id: "acceptance-handoff-session",
    provider: "codex",
    capabilities,
    run: async () => ({ sessionId: "acceptance-handoff-session", finalText: "", timeline: [] }),
    startTurn: async (prompt, options) => {
      const turnId = `native-${++ordinal}`;
      trace.push({ type: "provider-start", turnId, model, prompt, options, authorized });
      return { turnId };
    },
    startRecoveryTurn: async (prompt, options, context) => {
      context.assertCurrent();
      const turn = await session.startTurn(prompt, options);
      context.signal.throwIfAborted();
      context.assertCurrent();
      context.submitted(turn.turnId);
      trace.push({ type: "native-proof", turnId: turn.turnId, authorized });
      return { ...turn, nativeReplyId: `controlled-${turn.turnId}` };
    },
    setModel: async (value) => {
      trace.push({ type: "set-model", model: value });
      if (value === "original" && failNativeRestore)
        throw new Error("PRIVATE native restoration failed");
      model = value;
    },
    subscribe: (handler) => {
      emit = handler;
      return () => {};
    },
    streamHistory: async function* () {},
    getRuntimeInfo: async () => ({ provider: "codex", sessionId: session.id, model }),
    getAvailableModes: async () => [],
    getCurrentMode: async () => null,
    setMode: async () => {},
    setThinkingOption: async () => {},
    setFeature: async () => {},
    getPendingPermissions: () => [],
    respondToPermission: async () => {},
    describePersistence: () => null,
    interrupt: async () => {
      trace.push({ type: "interrupt", turnId: `native-${ordinal}` });
      emit({
        type: "turn_canceled",
        provider: "codex",
        turnId: `native-${ordinal}`,
        reason: "controlled interrupt",
      });
    },
    close: async () => {
      trace.push({ type: "session-closed" });
    },
  };
  const client: AgentClient = {
    provider: "codex",
    capabilities,
    isAvailable: async () => true,
    createSession: async () => session,
    resumeSession: async () => session,
    fetchCatalog: async () => {
      if (armed && fault === "checkpoint" && !failed && canonical("native-2")) {
        failed = true;
        trace.push({ type: "checkpoint-failure", ordinal });
        throw new Error("PRIVATE inside-dispatch post-acceptance checkpoint failed");
      }
      return { models: catalog.map((id) => ({ provider: "codex", id, label: id })), modes: [] };
    },
  };
  const storage = new AgentStorage(join(home, "agents"), logger);
  await storage.initialize();
  const apply = storage.applySnapshot.bind(storage);
  storage.applySnapshot = async (snapshot, options) => {
    trace.push({ type: "snapshot", model: snapshot.config.model, ordinal });
    if (armed && snapshot.config.model === "alternate") {
      onProjection?.();
      if (fault === "projection" && !failed) {
        failed = true;
        trace.push({ type: "projection-failure", ordinal });
        throw new Error("PRIVATE fixed projection failed after native proof");
      }
    }
    if (failed && snapshot.config.model === "original" && failProjectionCleanup)
      throw new Error("PRIVATE fixed projection cleanup failed");
    await apply(snapshot, options);
  };
  const manager = new AgentManager({
    clients: { codex: client },
    logger,
    paseoHome: home,
    registry: storage,
    paseoToolsEnabled: false,
    agentStreamCoalesceWindowMs: 0,
    confirmedRecovery: {
      io: {
        ...recoveryFileIO,
        directorySync: (path) => {
          recoveryFileIO.directorySync(path);
          if (
            armed &&
            fault === "receipt" &&
            !failed &&
            JSON.parse(
              readFileSync(join(home, "runtime", "confirmed-recovery.json"), "utf8"),
            ).operations.some((row: { status: string }) => row.status === "accepted")
          ) {
            failed = true;
            throw new Error("CONTROLLED receipt directory durability unknown");
          }
        },
      },
    },
  });
  const canonical = (turnId: string) =>
    trace.some((row) => row.type === "canonical-start" && row.turnId === turnId);
  const detach = manager.subscribe(
    (event) => {
      if (event.type === "agent_stream" && event.event.type === "turn_started") {
        trace.push({ type: "canonical-start", turnId: event.event.turnId });
        if (armed && event.event.turnId === "native-2" && fault === "revocation")
          authorized = false;
      }
    },
    { replayState: false },
  );
  const agent = await manager.createAgent(
    { provider: "codex", cwd: home, model: "original" },
    undefined,
    { workspaceId: "acceptance-handoff-test" },
  );
  const original = manager.streamAgent(agent.id, input);
  streams.push(original);
  await original.next();
  emit({
    type: "timeline",
    provider: "codex",
    turnId: "native-1",
    providerWait: { subtype: "capacity", code: "serverOverloaded" },
    item: { type: "error", message: "owned native capacity" },
  });
  const action = (await manager.listAgentRecoveryActions(agent.id)).find(
    (row) => row.kind === kind && row.modelId === "alternate",
  )!;
  expect(action).toBeTruthy();
  const store = new ConfirmedRecoveryStore(home, { now: Date.now });
  const receipt = () => manager.getAgentRecoveryAction(agent.id, action.actionId);
  const restoration = () => manager.getAgentRecoveryRestoration(agent.id, action.actionId);
  const context = {
    actor: { clientId: "controlled-handoff", sessionId: "controlled-handoff-session" },
    assertAuthorized: () => {
      if (!authorized) throw new Error("PRIVATE binding revoked");
    },
  };
  async function save(label: string, extra: unknown = null) {
    if (!evidence) return;
    writeFileSync(
      join(home, `${label}.json`),
      JSON.stringify(
        {
          home,
          fault,
          kind,
          action,
          receipt: receipt(),
          restoration: restoration(),
          trace,
          model,
          ordinal,
          authorized,
          config: manager.getAgent(agent.id)?.config,
          active: manager.getAgent(agent.id)?.activeTurnId,
          saved: await storage.get(agent.id),
          disk: RecoveryStoreSchema.parse(JSON.parse(readFileSync(store.path, "utf8"))),
          extra,
          limits:
            "Actual Manager/controller/store/normalizer/transport; controlled Provider and storage IO, synthetic outbound, no daemon/account/real send/build/native Provider.",
        },
        null,
        2,
      ) + "\n",
      { flag: "wx" },
    );
  }
  return {
    manager,
    agent,
    home,
    session,
    store,
    trace,
    receipt,
    restoration,
    save,
    model: () => model,
    starts: () => ordinal,
    arm: () => {
      armed = true;
    },
    authorize: (value: boolean) => {
      authorized = value;
    },
    catalog: (ids: string[]) => {
      catalog = ids;
    },
    failRestore: () => {
      failNativeRestore = true;
    },
    failCleanup: () => {
      failProjectionCleanup = true;
    },
    manualDuringProjection: () => {
      onProjection = () => {
        laterIntent = manager.setAgentModel(agent.id, "manual");
      };
    },
    replaceOwner: async () => {
      await manager.closeAgent(agent.id);
      const foreign: AgentSession = {
        ...session,
        id: "foreign-session",
        setModel: async (value) => {
          trace.push({ type: "foreign-set-model", model: value });
        },
        subscribe: () => () => {},
        getRuntimeInfo: async () => ({
          provider: "codex",
          sessionId: "foreign-session",
          model: "manual",
        }),
      };
      client.createSession = async () => foreign;
      await manager.createAgent({ provider: "codex", cwd: home, model: "manual" }, agent.id, {
        workspaceId: "foreign-owner",
      });
    },
    waitManual: async () => laterIntent,
    confirm: async () => {
      armed = true;
      return manager.confirmAgentRecoveryAction(agent.id, action.actionId, context);
    },
    action,
    emit: (event: AgentStreamEvent) => emit(event),
    drain: async () => {
      await manager.listAgentRecoveryActions(agent.id);
      await manager.flushForShutdown();
    },
    next: async () => {
      const stream = manager.streamAgent(agent.id, "ordinary next input");
      streams.push(stream);
      return stream.next();
    },
    close: async () => {
      failNativeRestore = false;
      failProjectionCleanup = false;
      await laterIntent;
      manager.prepareForShutdown();
      if (manager.getAgent(agent.id)?.session) await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      for (const stream of streams) await stream.return(undefined);
      detach();
      await save("shutdown", { closed: true });
      if (!evidence) rmSync(home, { recursive: true, force: true });
      else
        console.log(
          JSON.stringify({ evidence: home, fault, kind, nativeStarts: ordinal, closed: true }),
        );
    },
  };
}

async function acceptedTruth(f: Awaited<ReturnType<typeof fixture>>) {
  expect(f.receipt()).toMatchObject({
    actionId: f.action.actionId,
    status: "accepted",
    nativeTurnId: "native-2",
    error: expect.any(String),
  });
  expect(f.store.get(f.agent.id, f.action.actionId)).toEqual(f.receipt());
  expect(statSync(f.store.path).mode & 0o777).toBe(0o600);
  const disk = RecoveryStoreSchema.parse(JSON.parse(readFileSync(f.store.path, "utf8")));
  expect(disk.operations.find((row) => row.actionId === f.action.actionId)).toMatchObject({
    status: "accepted",
    nativeTurnId: "native-2",
    originalInput: { prompt: input },
  });
  expect(f.receipt()).not.toHaveProperty("originalInput");
  expect(f.receipt()).not.toHaveProperty("binding");
  expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId)).toEqual(
    f.receipt(),
  );
  expect(await f.manager.listAgentRecoveryActions(f.agent.id)).toEqual([]);
  expect(f.starts()).toBe(2);
}

describe("actual canonical acceptance handoff before fallible dispatch work", () => {
  it.each(["projection", "checkpoint", "revocation"] as const)(
    "%s failure keeps fixed native acceptance, successor cleanup and the next original native policy",
    async (fault) => {
      const f = await fixture(fault);
      try {
        await f.confirm();
        const boundary = {
          projection: "projection-failure",
          checkpoint: "checkpoint-failure",
          revocation: "canonical-start",
        }[fault];
        expect(f.trace.findIndex((row) => row.type === "native-proof")).toBeLessThan(
          f.trace.findIndex((row) => row.type === "canonical-start" && row.turnId === "native-2"),
        );
        if (fault !== "revocation")
          expect(
            f.trace.findIndex((row) => row.type === "canonical-start" && row.turnId === "native-2"),
          ).toBeLessThan(f.trace.findIndex((row) => row.type === boundary));
        await acceptedTruth(f);
        expect(f.manager.getAgent(f.agent.id)?.config.model).toBe("original");
        expect((await f.store.pendingRestorations(f.agent.id)).map((row) => row.actionId)).toEqual([
          f.action.actionId,
        ]);
        expect(f.restoration()?.status).toBe("pending");
        f.emit({
          type: "turn_canceled",
          provider: "codex",
          turnId: "native-1",
          reason: "queued old cancel",
        });
        f.emit({ type: "turn_completed", provider: "codex", turnId: "foreign" });
        await f.manager.listAgentRecoveryActions(f.agent.id);
        expect(f.model()).toBe("alternate");
        expect(f.manager.getAgent(f.agent.id)?.activeTurnId).toBe("native-2");
        await f.save("after-old-and-foreign-terminals");
        f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
        await f.drain();
        expect(f.model()).toBe("original");
        expect(f.restoration()?.status).toBe("restored");
        await acceptedTruth(f);
        await f.next();
        expect(
          f.trace.find((row) => row.type === "provider-start" && row.turnId === "native-3"),
        ).toMatchObject({ model: "original", prompt: "ordinary next input" });
        expect(f.manager.getAgent(f.agent.id)?.config.model).toBe("original");
        await f.save("restored-next-native-input");
      } finally {
        await f.close();
      }
    },
  );

  it("early once checkpoint failure retains the same accepted identity and matching cleanup", async () => {
    const f = await fixture("checkpoint", "once");
    try {
      await f.confirm();
      await acceptedTruth(f);
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await f.drain();
      expect(f.model()).toBe("original");
      expect(f.restoration()?.status).toBe("restored");
      await f.save("early-once-restored");
    } finally {
      await f.close();
    }
  });

  it("failed fixed native restoration remains explicit and blocks subsequent native input", async () => {
    const f = await fixture();
    try {
      await f.confirm();
      await acceptedTruth(f);
      f.failRestore();
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await f.drain();
      expect(f.restoration()).toMatchObject({
        status: "failed",
        error: expect.stringContaining("native restoration failed"),
      });
      await expect(f.next()).rejects.toThrow("native restoration failed");
      expect(f.model()).toBe("alternate");
      expect(f.starts()).toBe(2);
      expect(f.manager.getAgent(f.agent.id)?.config.model).toBe("original");
      await f.save("failed-native-restoration-blocked");
    } finally {
      await f.close();
    }
  });

  it("projection cleanup failure qualifies accepted truth without losing successor restoration", async () => {
    const f = await fixture();
    try {
      f.failCleanup();
      await f.confirm();
      await acceptedTruth(f);
      expect(f.receipt()?.error).toContain("fixed projection failed after native proof");
      expect(f.receipt()?.error).toContain("fixed projection cleanup failed");
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await f.drain();
      expect(f.restoration()?.status).toBe("failed");
      await expect(f.next()).rejects.toThrow("fixed projection cleanup failed");
      expect(f.starts()).toBe(2);
      await f.save("failed-projection-cleanup-blocked");
    } finally {
      await f.close();
    }
  });

  it("later explicit model intent during failed fixed projection wins through successor termination", async () => {
    const f = await fixture();
    try {
      f.manualDuringProjection();
      await f.confirm();
      await f.waitManual();
      await acceptedTruth(f);
      expect(f.model()).toBe("manual");
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await f.drain();
      await f.next();
      expect(
        f.trace.find((row) => row.type === "provider-start" && row.turnId === "native-3"),
      ).toMatchObject({ model: "manual" });
      expect(f.manager.getAgent(f.agent.id)?.config.model).toBe("manual");
      await f.save("manual-intent-preserved");
    } finally {
      await f.close();
    }
  });

  it("catalog revocation after acceptance vetoes fixed projection and failed restoration blocks input", async () => {
    const f = await fixture("clean");
    try {
      f.arm();
      const detach = f.manager.subscribe(
        (event) => {
          if (
            event.type === "agent_stream" &&
            event.event.type === "turn_started" &&
            event.event.turnId === "native-2"
          )
            f.catalog(["manual"]);
        },
        { replayState: false },
      );
      try {
        await f.confirm();
      } finally {
        detach();
      }
      await acceptedTruth(f);
      expect(f.receipt()?.error).toContain("catalog expired");
      expect(f.trace.filter((row) => row.type === "snapshot" && row.model === "alternate")).toEqual(
        [],
      );
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await f.drain();
      expect(f.restoration()?.status).toBe("failed");
      await expect(f.next()).rejects.toThrow("could not be restored");
      expect(f.starts()).toBe(2);
      await f.save("catalog-veto-and-blocked-input");
    } finally {
      await f.close();
    }
  });

  it("genuine late receipt durability ambiguity remains unknown and cannot replay", async () => {
    const f = await fixture("receipt", "once");
    try {
      const result = await f.confirm();
      expect(result).toMatchObject({ status: "unknown", nativeTurnId: "native-2" });
      expect(existsSync(`${f.store.path}.lock`)).toBe(true);
      expect(f.receipt()?.status).toBe("unknown");
      expect(f.store.reconcileLock(f.store.readLock()!)).toBe(false);
      expect(
        await f.manager.confirmAgentRecoveryAction(f.agent.id, f.action.actionId),
      ).toMatchObject({ status: "unknown" });
      expect(f.starts()).toBe(2);
      await f.save("genuine-persistence-unknown");
    } finally {
      await f.close();
    }
  });

  it("accepted cleanup never restores into a publicly recreated owner with the same agent ID", async () => {
    const f = await fixture();
    try {
      await f.confirm();
      await acceptedTruth(f);
      await f.replaceOwner();
      const setters = f.trace.filter((row) => row.type === "set-model").length;
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await f.drain();
      expect(f.trace.filter((row) => row.type === "foreign-set-model")).toEqual([]);
      expect(f.trace.filter((row) => row.type === "set-model")).toHaveLength(setters);
      expect(f.manager.getAgent(f.agent.id)?.config.model).toBe("manual");
      expect(f.receipt()).toMatchObject({ status: "accepted", nativeTurnId: "native-2" });
      expect(f.restoration()?.status).toBe("pending");
      await f.save("foreign-recreated-owner-not-restored");
    } finally {
      await f.close();
    }
  });

  it("uncommitted fixed cleanup survives TTL as a tombstone and blocks a fresh controller", async () => {
    const f = await fixture();
    try {
      await f.confirm();
      await acceptedTruth(f);
      const expiredStore = new ConfirmedRecoveryStore(f.home, {
        now: () => f.action.expiresAt + 1,
      });
      expiredStore.prune();
      expect(expiredStore.pendingRestorations(f.agent.id)).toHaveLength(1);
      expect(expiredStore.getRestoration(f.agent.id, f.action.actionId)).toEqual({
        status: "pending",
      });
      const disk = RecoveryStoreSchema.parse(JSON.parse(readFileSync(f.store.path, "utf8")));
      expect(disk.tombstones?.find((row) => row.actionId === f.action.actionId)).toMatchObject({
        status: "unknown",
        nativeTurnId: "native-2",
        restoration: "pending",
      });
      expect(disk.tombstones?.find((row) => row.actionId === f.action.actionId)).not.toHaveProperty(
        "originalInput",
      );
      const fresh = new ConfirmedRecoveryController(
        undefined,
        (id) => f.manager.getAgent(id) ?? undefined,
        (id) => f.manager.getAgentRecoveryModels(id),
        f.home,
      );
      await expect(fresh.beforeInput(f.manager.getAgent(f.agent.id)!)).rejects.toThrow(
        "Persisted recovery restoration requires an explicit model choice",
      );
      expect(f.starts()).toBe(2);
      await f.save("expired-fixed-cleanup-blocks-fresh-controller");
    } finally {
      await f.close();
    }
  });
});

describe("normalized authorized Lark projection-failure handoff through actual Manager", () => {
  it("same live binding reads qualified acceptance without replay, rejects foreign/revoked callbacks and restores next input", async () => {
    const f = await fixture();
    const sent: LarkSendMessageInput[] = [];
    let cards!: LarkCardEventHandlers;
    let bindingLive = true;
    const binding: LarkConversationBinding = {
      botId: "handoff-bot",
      appId: "handoff-app",
      agentId: f.agent.id,
      chatId: "handoff-chat",
      userOpenId: "handoff-user",
      sourceMessageId: "handoff-source",
      replyMessageId: "handoff-source",
      config: {
        enabled: true,
        appId: "handoff-app",
        appSecret: "SYNTHETIC",
        domain: "feishu",
        encryptKey: null,
        verificationToken: null,
        target: { kind: "workspace", provider: null, model: null, cwd: null, workspaceId: null },
        substitute: { enabled: false, openId: null, name: null },
      },
    };
    const transport = new LarkConversationTransport({
      agentManager: f.manager,
      logger: createTestLogger(),
      receiptsPath: join(f.home, "lark-receipts.json"),
      subscribeAgentEvents: false,
      resolveBindings: (id) => (bindingLive && id === f.agent.id ? [binding] : []),
      adapter: {
        startEvents: async (_config, _handler, handlers) => {
          cards = handlers!;
          return { close: () => {} };
        },
        sendMessage: async (_config, message) => {
          sent.push(message);
          return { messageId: "handoff-card", threadId: null };
        },
      },
    });
    try {
      await transport.startBotEvents(binding.botId, binding.config, async () => {});
      await transport.publishPending(f.agent.id);
      expect(sent).toHaveLength(1);
      const value = callbackValue(JSON.parse(sent[0].content), f.action.actionId)!;
      expect(value).toBeTruthy();
      const normalized = (operation?: string, field?: string) =>
        normalizeLarkCardAction(
          {
            header: { app_id: field === "app" ? "foreign" : binding.appId },
            event: {
              operator: { open_id: field === "user" ? "foreign" : binding.userOpenId },
              context: {
                open_chat_id: field === "chat" ? "foreign" : binding.chatId,
                open_message_id: field === "message" ? "foreign" : "handoff-card",
              },
              action: { value: { ...value, ...(operation ? { operation } : {}) } },
            },
          },
          binding.appId,
        );
      f.arm();
      const confirmed = await cards.onCardAction(normalized()!);
      await acceptedTruth(f);
      expect(confirmed.toast.type).toBe("info");
      expect(f.receipt()?.error).toContain("projection failed");
      expect(normalized("reconcile", "app")).toBeNull();
      for (const field of ["user", "chat", "message"])
        expect((await cards.onCardAction(normalized("reconcile", field)!)).toast.type).toBe(
          "error",
        );
      const read = await cards.onCardAction(normalized("reconcile")!);
      expect(read.toast.type).toBe("info");
      expect(read.toast.content).toContain("原生已接受");
      expect(JSON.stringify(read)).not.toContain("PRIVATE");
      expect((await cards.onCardAction(normalized("confirm")!)).toast).toEqual(read.toast);
      expect(f.starts()).toBe(2);
      await f.save("normalized-live-read", { confirmed, read, sent });
      bindingLive = false;
      expect((await cards.onCardAction(normalized("reconcile")!)).toast.type).toBe("error");
      bindingLive = true;
      expect((await cards.onCardAction(normalized("reconcile")!)).toast.type).toBe("error");
      f.emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await f.drain();
      await f.next();
      expect(f.model()).toBe("original");
      expect(f.starts()).toBe(3);
      await f.save("normalized-restored-next-input");
    } finally {
      await transport.close();
      await f.close();
    }
  });
});
