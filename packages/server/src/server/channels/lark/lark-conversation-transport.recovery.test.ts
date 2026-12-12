import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LarkConversationTransport,
  type LarkConversationTransportOptions,
} from "./lark-conversation-transport.js";
import type {
  LarkCardAction,
  LarkCardEventHandlers,
  LarkSendMessageInput,
} from "./lark-transport-types.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { RecoveryAction } from "@getpaseo/protocol/confirmed-recovery-messages";
import { AgentManager } from "../../agent/agent-manager.js";
import { AgentStorage } from "../../agent/agent-storage.js";
import type { AgentClient, AgentSession, AgentStreamEvent } from "../../agent/agent-sdk-types.js";
import type { AgentPermissionRequest } from "../../agent/agent-sdk-types.js";
import type { RecoveryConfirmationContext } from "../../agent/confirmed-recovery.js";
import { RecoveryStoreSchema } from "../../agent/confirmed-recovery-store.js";

const directories: string[] = [];
const transports: LarkConversationTransport[] = [];
afterEach(async () => {
  await Promise.all(transports.splice(0).map((transport) => transport.close()));
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
  vi.useRealTimers();
});
const config = { appId: "app", appSecret: "SECRET", domain: "feishu" } as StoredLarkChannelConfig;
const binding = {
  botId: "bot",
  appId: "app",
  agentId: "agent",
  chatId: "chat",
  userOpenId: "user",
  sourceMessageId: "source",
  replyMessageId: "source",
  config,
};
const actions: RecoveryAction[] = ["wait", "once", "fixed"].map((kind) => ({
  actionId: `issued-${kind}`,
  agentId: "agent",
  kind: kind as RecoveryAction["kind"],
  modelId: kind === "wait" ? null : "alternate",
  policy: { modelId: "original", source: "config", revision: 1 },
  runtimeGeneration: "generation",
  turnId: "turn",
  pendingToken: "pending",
  requestVersion: "version",
  expiresAt: Date.now() + 600_000,
  status: "offered",
}));
function callbackValues(raw: unknown): Record<string, unknown>[] {
  const values: Record<string, unknown>[] = [];
  const walk = (item: unknown) => {
    if (!item || typeof item !== "object") return;
    const record = item as Record<string, unknown>;
    if (record.kind === "paseo_recovery") values.push(record);
    Object.values(record).forEach(walk);
  };
  walk(raw);
  return values;
}
function callbackValue(raw: unknown, actionId: string) {
  const value = callbackValues(raw).find(
    (choice) => choice.actionId === actionId && !choice.operation,
  );
  if (!value) throw new Error(`Missing captured callback for ${actionId}`);
  return value;
}
async function harness() {
  const dir = mkdtempSync(path.join(tmpdir(), "recovery-transport-"));
  directories.push(dir);
  let cards!: LarkCardEventHandlers;
  let authorized = true;
  let current = actions;
  const sent: LarkSendMessageInput[] = [];
  const manager = {
    subscribe: vi.fn(() => () => {}),
    getPendingPermissions: (): AgentPermissionRequest[] => [],
    respondToPermission: vi.fn(),
    getAgent: () => (authorized ? { id: "agent" } : null),
    tryRunOutOfBand: () => false,
    hasInFlightRun: () => false,
    replaceAgentRun: vi.fn(),
    steerOrReplaceActiveTurn: vi.fn(),
    streamAgent: vi.fn(),
    listAgentRecoveryActions: vi.fn(async () => current),
    getAgentRecoveryModels: vi.fn(async () => [
      { provider: "claude", id: "alternate", label: "Catalog Alternate" },
    ]),
    getAgentRecoveryAction: vi.fn(
      (_agent: string, id: string) => current.find((a) => a.actionId === id) ?? null,
    ),
    getAgentRecoveryRestoration: vi.fn(() => ({ status: "pending" })),
    confirmAgentRecoveryAction: vi.fn(
      async (_agent: string, id: string, context: RecoveryConfirmationContext) => {
        context.assertAuthorized();
        current = current.map((a) =>
          a.actionId === id ? { ...a, status: "accepted", nativeTurnId: "native" } : a,
        );
        context.assertAuthorized();
        return current.find((a) => a.actionId === id)!;
      },
    ),
  };
  const api = {
    startEvents: vi.fn<LarkConversationTransportOptions["adapter"]["startEvents"]>(
      async (_config, _handler, handlers) => {
        cards = handlers!;
        return { close: vi.fn() };
      },
    ),
    sendMessage: vi.fn(async (_config: StoredLarkChannelConfig, input: LarkSendMessageInput) => {
      sent.push(input);
      return { messageId: `card-${sent.length}`, threadId: null };
    }),
    deleteMessage: vi.fn(async () => {}),
  };
  const transport = await LarkConversationTransport.open({
    adapter: api,
    agentManager: manager as unknown as LarkConversationTransportOptions["agentManager"],
    logger: pino({ level: "silent" }),
    receiptsPath: path.join(dir, "receipts.json"),
    resolveBindings: () => (authorized ? [{ ...binding }] : []),
  });
  transports.push(transport);
  const payload = (kind = "once") => {
    const card = sent
      .map((input): unknown => JSON.parse(input.content))
      .find((value) => JSON.stringify(value).includes("paseo_recovery"));
    return callbackValue(card, `issued-${kind}`);
  };
  const event = (value = payload()): LarkCardAction => ({
    appId: "app",
    chatId: "chat",
    userOpenId: "user",
    messageId: "card-1",
    value,
    formValue: {},
  });
  return {
    transport,
    manager,
    api,
    sent,
    cards: () => cards,
    payload,
    event,
    invalidate: () => {
      authorized = false;
    },
    expire: () => {
      current = [];
    },
  };
}
async function publish(h: Awaited<ReturnType<typeof harness>>) {
  await h.transport.startBotEvents("bot", config, async () => {});
  await h.transport.publishPending("agent");
  expect(h.payload()).toBeTruthy();
}
describe("trusted normalized Lark recovery callback", () => {
  it("publishes real catalog and choices, derives actor internally and confirms each ID only once", async () => {
    const h = await harness();
    await publish(h);
    const content = h.sent[0].content;
    for (const label of ["继续等待", "一次性换模型", "固定模型", "Catalog Alternate", "config"])
      expect(content).toContain(label);
    const event = h.event({
      ...h.payload(),
      actor: "FORGED",
      modelId: "FORGED",
      runtimeGeneration: "FORGED",
    });
    await h.cards().onCardAction(event);
    await h.cards().onCardAction(event);
    expect(h.manager.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
    const [agent, id, context] = h.manager.confirmAgentRecoveryAction.mock.calls[0];
    expect([agent, id]).toEqual(["agent", "issued-once"]);
    expect(context.actor.clientId).toContain("user");
    expect(context.actor.sessionId).not.toBe("FORGED");
    expect(h.manager.replaceAgentRun).not.toHaveBeenCalled();
  });
  it.each(["appId", "chatId", "userOpenId", "messageId"])(
    "rejects foreign %s before effects",
    async (field) => {
      const h = await harness();
      await publish(h);
      const result = await h.cards().onCardAction({ ...h.event(), [field]: "foreign" });
      expect(result.toast.type).toBe("error");
      expect(h.manager.confirmAgentRecoveryAction).not.toHaveBeenCalled();
    },
  );
  it.each(["source", "card-1"])("rejects deleted %s", async (messageId) => {
    const h = await harness();
    await publish(h);
    const event = h.event();
    await h.cards().onMessageDeleted!({ appId: "app", chatId: "chat", messageId });
    expect((await h.cards().onCardAction(event)).toast.type).toBe("error");
    expect(h.manager.confirmAgentRecoveryAction).not.toHaveBeenCalled();
  });
  it.each(["binding", "source", "ttl", "reconnect", "close"])(
    "rejects stale %s",
    async (change) => {
      const h = await harness();
      await publish(h);
      const cards = h.cards();
      const event = h.event();
      if (change === "binding") h.invalidate();
      if (change === "source") h.expire();
      if (change === "ttl") {
        vi.useFakeTimers();
        vi.setSystemTime(Date.now() + 700_000);
      }
      if (change === "reconnect") await h.transport.startBotEvents("bot", config, async () => {});
      if (change === "close") await h.transport.close();
      expect((await cards.onCardAction(event)).toast.type).toBe("error");
      expect(h.manager.confirmAgentRecoveryAction).not.toHaveBeenCalled();
    },
  );
  it("rechecks authorization at every delayed Manager checkpoint", async () => {
    const h = await harness();
    await publish(h);
    let checkpoint!: () => void;
    let release!: () => void;
    h.manager.confirmAgentRecoveryAction.mockImplementationOnce(async (_agent, _id, context) => {
      checkpoint = context.assertAuthorized;
      checkpoint();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      checkpoint();
      throw new Error("unreachable");
    });
    const callback = h.cards().onCardAction(h.event());
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    h.invalidate();
    release();
    expect((await callback).toast.type).toBe("error");
    expect(() => checkpoint()).toThrow();
  });
  it.each(["binding", "reconnect", "close", "source"])(
    "cannot activate a delayed publication after %s",
    async (change) => {
      const h = await harness();
      await h.transport.startBotEvents("bot", config, async () => {});
      let release!: () => void;
      h.api.sendMessage.mockImplementationOnce(async (_config, input) => {
        h.sent.push(input);
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { messageId: "card-1", threadId: null };
      });
      const sending = h.transport.publishPending("agent").catch(() => {});
      await vi.waitFor(() => expect(release).toBeTypeOf("function"));
      const cards = h.cards();
      const event = h.event();
      let recall: Promise<void> | undefined;
      if (change === "binding") h.invalidate();
      if (change === "reconnect") await h.transport.startBotEvents("bot", config, async () => {});
      if (change === "close") await h.transport.close();
      if (change === "source")
        recall = cards.onMessageDeleted!({ appId: "app", chatId: "chat", messageId: "source" });
      release();
      await Promise.all([sending, recall]);
      expect((await cards.onCardAction(event)).toast.type).toBe("error");
      expect(h.manager.confirmAgentRecoveryAction).not.toHaveBeenCalled();
    },
  );
  it("does not publish after startEvents fails", async () => {
    const h = await harness();
    h.api.startEvents.mockRejectedValueOnce(new Error("start failed"));
    await expect(h.transport.startBotEvents("bot", config, async () => {})).rejects.toThrow(
      "start failed",
    );
    await h.transport.publishPending("agent");
    expect(h.sent).toHaveLength(0);
  });
  it("does not let an older pending start replace a newer bot connection", async () => {
    const h = await harness();
    let release!: () => void;
    const oldClose = vi.fn();
    h.api.startEvents.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { close: oldClose };
    });
    const old = h.transport.startBotEvents("bot", config, async () => {}).catch(() => {});
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await h.transport.startBotEvents("bot", config, async () => {});
    release();
    await old;
    await h.transport.publishPending("agent");
    expect(oldClose).toHaveBeenCalledTimes(1);
    expect((await h.cards().onCardAction(h.event())).toast.type).toBe("success");
  });
  it("keeps permission delivery available when recovery catalog reads fail", async () => {
    const h = await harness();
    h.manager.getPendingPermissions = () => [
      { id: "permission", provider: "claude", kind: "tool", name: "Run" },
    ];
    h.manager.listAgentRecoveryActions.mockRejectedValueOnce(new Error("recovery unavailable"));
    await h.transport.startBotEvents("bot", config, async () => {});
    await h.transport.publishPending("agent");
    expect(h.sent.some((input) => input.content.includes("paseo_permission"))).toBe(true);
  });
  it("uses read-only reconciliation for an ambiguous result without repeating confirm", async () => {
    const h = await harness();
    await publish(h);
    h.manager.confirmAgentRecoveryAction.mockRejectedValueOnce(new Error("PRIVATE"));
    await h.cards().onCardAction(h.event());
    await h.cards().onCardAction(h.event({ ...h.payload(), operation: "reconcile" }));
    await h.cards().onCardAction(h.event());
    expect(h.manager.confirmAgentRecoveryAction).toHaveBeenCalledTimes(1);
  });
  it.each(
    (["wait", "once", "fixed"] as const).flatMap((kind) =>
      [false, true].map((withStartupSignal) => ({ kind, withStartupSignal })),
    ),
  )(
    "joins the actual Manager $kind callback to one controlled native dispatch and private durable intent (startup signal: $withStartupSignal)",
    async ({ kind, withStartupSignal }) => {
      const home = mkdtempSync(path.join(tmpdir(), "r2d-real-manager-"));
      directories.push(home);
      const logger = pino({ level: "silent" });
      let emit!: (event: AgentStreamEvent) => void;
      let ordinal = 0;
      let model: string | null = "original";
      const capabilities = {
        supportsStreaming: true,
        supportsSessionPersistence: false,
        supportsDynamicModes: false,
        supportsMcpServers: false,
        supportsReasoningStream: true,
        supportsToolInvocations: true,
      };
      const start = vi.fn(async () => ({ turnId: `native-${++ordinal}` }));
      const session: AgentSession = {
        provider: "codex",
        id: "session",
        capabilities,
        run: async () => ({ sessionId: "session", finalText: "", timeline: [] }),
        startTurn: start,
        startRecoveryTurn: async (prompt, options, context) => {
          context.assertCurrent();
          const turn = await session.startTurn(prompt, options);
          context.signal.throwIfAborted();
          context.assertCurrent();
          context.submitted(turn.turnId);
          return { ...turn, nativeReplyId: `controlled-${turn.turnId}` };
        },
        setModel: async (value) => {
          model = value;
        },
        subscribe: (handler) => {
          emit = handler;
          return () => {};
        },
        streamHistory: async function* () {},
        getRuntimeInfo: async () => ({ provider: "codex", sessionId: "session", model }),
        getAvailableModes: async () => [],
        getCurrentMode: async () => null,
        setMode: async () => {},
        setThinkingOption: async () => {},
        setFeature: async () => {},
        getPendingPermissions: () => [],
        respondToPermission: async () => {},
        describePersistence: () => null,
        interrupt: async () => {
          emit({
            type: "turn_canceled",
            provider: "codex",
            turnId: `native-${ordinal}`,
            reason: "interrupted",
          });
        },
        close: async () => {},
      };
      const provider: AgentClient = {
        provider: "codex",
        capabilities,
        isAvailable: async () => true,
        createSession: async () => session,
        resumeSession: async () => session,
        fetchCatalog: async () => ({
          models: ["original", "alternate"].map((id) => ({
            provider: "codex",
            id,
            label: id,
          })),
          modes: [],
        }),
      };
      const registry = new AgentStorage(path.join(home, "agents"), logger);
      await registry.initialize();
      const manager = new AgentManager({
        clients: { codex: provider },
        logger,
        paseoHome: home,
        registry,
        confirmedRecovery: { now: Date.now },
        runLiveness: { enabled: true },
      });
      const agent = await manager.createAgent(
        { provider: "codex", cwd: home, model: "original" },
        undefined,
        { workspaceId: "r2d-controlled" },
      );
      const stream = manager.streamAgent(
        agent.id,
        "PRIVATE original immutable input",
        withStartupSignal
          ? { startupSignal: new AbortController().signal, maxThinkingTokens: 128 }
          : undefined,
      );
      let transport: LarkConversationTransport | undefined;
      try {
        await stream.next();
        let cards!: LarkCardEventHandlers;
        let payload!: LarkSendMessageInput;
        transport = await LarkConversationTransport.open({
          agentManager: manager,
          logger,
          receiptsPath: path.join(home, "receipts.json"),
          resolveBindings: (id) => (id === agent.id ? [{ ...binding, agentId: id }] : []),
          adapter: {
            startEvents: async (_config, _handler, handlers) => {
              cards = handlers!;
              return { close: () => {} };
            },
            sendMessage: async (_config, input) => {
              payload = input;
              return { messageId: "controlled-card", threadId: null };
            },
          },
        });
        await transport.startBotEvents("bot", config, async () => {});
        emit({
          type: "timeline",
          provider: "codex",
          turnId: "native-1",
          providerWait: { subtype: "capacity", code: "serverOverloaded" },
          item: { type: "error", message: "controlled capacity" },
        });
        const offered = (await manager.listAgentRecoveryActions(agent.id)).find(
          (action) => action.kind === kind && (kind === "wait" || action.modelId === "alternate"),
        )!;
        expect(offered).toBeTruthy();
        await vi.waitFor(() => expect(payload).toBeDefined());
        const card: unknown = JSON.parse(payload.content);
        const value = callbackValue(card, offered.actionId);
        expect(value).toBeTruthy();
        const event: LarkCardAction = {
          appId: "app",
          chatId: "chat",
          userOpenId: "user",
          messageId: "controlled-card",
          value,
          formValue: {},
        };
        const reply = await cards.onCardAction(event);
        await cards.onCardAction(event);
        expect(reply.toast.content).toContain(kind === "wait" ? "继续等待中" : "原生已接受");
        expect(start).toHaveBeenCalledTimes(kind === "wait" ? 1 : 2);
        const receipt = manager.getAgentRecoveryAction(agent.id, offered.actionId)!;
        expect(receipt.actionId).toBe(offered.actionId);
        expect(manager.getAgent(agent.id)!.config.model).toBe(
          kind === "fixed" ? "alternate" : "original",
        );
        const rawStore = readFileSync(path.join(home, "runtime", "confirmed-recovery.json"));
        const disk = RecoveryStoreSchema.parse(JSON.parse(rawStore.toString("utf8")));
        const operation = disk.operations.find((row) => row.actionId === offered.actionId)!;
        const originalInput = z.object({ prompt: z.string() }).parse(operation.originalInput);
        const privateBinding = z
          .object({
            confirmedBy: z.object({ clientId: z.string(), sessionId: z.string() }),
          })
          .parse(operation.binding);
        expect(originalInput.prompt).toBe("PRIVATE original immutable input");
        if (withStartupSignal) {
          expect(operation.originalInput).toMatchObject({ options: { maxThinkingTokens: 128 } });
          expect(JSON.stringify(operation.originalInput)).not.toContain("startupSignal");
        }
        expect(privateBinding.confirmedBy.clientId).toBe("lark:app:user");
        expect(privateBinding.confirmedBy.sessionId).toBeTypeOf("string");
        expect(JSON.stringify({ card, receipt, reply })).not.toContain("PRIVATE");
        expect(JSON.stringify(card)).not.toContain("confirmedBy");
        const evidenceDirectory = process.env.PASEO_R2D_EVIDENCE_DIR;
        if (evidenceDirectory) {
          mkdirSync(evidenceDirectory, { recursive: true });
          const label = `${kind}${withStartupSignal ? "-startup" : ""}`;
          writeFileSync(path.join(evidenceDirectory, `${label}-private-store.json`), rawStore, {
            flag: "wx",
          });
          writeFileSync(
            path.join(evidenceDirectory, `${label}-public-observation.json`),
            JSON.stringify(
              { payload, event, receipt, reply, nativeStartCalls: start.mock.calls.length },
              null,
              2,
            ),
            { flag: "wx" },
          );
        }
        if (process.env.PASEO_R2D_CAPTURE === "1")
          console.info(
            "R2D_CONTROLLED_LARK",
            JSON.stringify({
              kind,
              payload,
              normalizedCallback: event,
              publicReceipt: receipt,
              reply,
              nativeStartCalls: start.mock.calls.length,
              permanentModel: manager.getAgent(agent.id)!.config.model,
              physicalIntent: {
                actionId: operation.actionId,
                status: operation.status,
                immutableInputPreserved: true,
                normalizedActorPreserved: true,
              },
            }),
          );
      } finally {
        await transport?.close();
        manager.prepareForShutdown();
        if (manager.getAgent(agent.id)) await manager.closeAgent(agent.id);
        await manager.flushForShutdown();
        await stream.return(undefined);
      }
    },
  );
});
