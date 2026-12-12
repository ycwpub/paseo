import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AgentManager, type ManagedAgent } from "../../agent/agent-manager.js";
import { AgentStorage } from "../../agent/agent-storage.js";
import type { AgentClient, AgentSession, AgentStreamEvent } from "../../agent/agent-sdk-types.js";
import { RecoveryStoreSchema } from "../../agent/confirmed-recovery-store.js";
import type { ConfirmedRecoveryController } from "../../agent/confirmed-recovery.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import {
  LarkConversationTransport,
  type LarkConversationBinding,
} from "./lark-conversation-transport.js";
import { normalizeLarkCardAction } from "./lark-sdk-transport.js";
import type { LarkCardEventHandlers, LarkSendMessageInput } from "./lark-transport-types.js";

const incomplete = "后续处理未完成，请手动核对；不会重复执行";
const restorationError = "恢复核验出现异常，请手动核对";
const privateError = "PRIVATE input options binding actor stack SECRET";

function callbackValue(raw: unknown, id: string): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object") return;
  const row = raw as Record<string, unknown>;
  if (row.kind === "paseo_recovery" && row.actionId === id && !row.operation) return row;
  for (const child of Object.values(row)) {
    const found = callbackValue(child, id);
    if (found) return found;
  }
}
function boundary(kind: "once" | "fixed") {
  const text = readFileSync(new URL("../../agent/agent-manager.ts", import.meta.url), "utf8");
  const start = text.indexOf("private async dispatchConfirmedRecovery(");
  const end = text.indexOf("private async drainRecoveryStream(", start);
  const fixed = text.indexOf('if (action.kind === "fixed")', start);
  const offset = text
    .slice(0, kind === "fixed" ? end : fixed)
    .lastIndexOf("check.assertCurrent();");
  expect(offset).toBeGreaterThan(start);
  expect(end).toBeGreaterThan(fixed);
  const line = text.slice(0, offset).split("\n").length;
  return new RegExp(`AgentManager\\.dispatchConfirmedRecovery .*agent-manager\\.ts:${line}:\\d+`);
}

async function setup(kind: "once" | "fixed", partial = true) {
  const evidence = process.env.PASEO_PRESENTATION_EVIDENCE;
  if (evidence) mkdirSync(evidence, { recursive: true });
  const home = mkdtempSync(join(evidence ?? tmpdir(), `${kind}-`));
  const logger = createTestLogger();
  let emit!: (event: AgentStreamEvent) => void;
  let ordinal = 0;
  let model: string | null = "original";
  let authorized = true;
  let armed = false;
  let scheduled = false;
  let failRestoration = false;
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
    id: "presentation-session",
    capabilities,
    run: async () => ({ sessionId: "presentation-session", finalText: "", timeline: [] }),
    startTurn: vi.fn(async (prompt) => {
      const turnId = `native-${++ordinal}`;
      trace.push({ type: "native-start", turnId, model, authorized, prompt });
      return { turnId };
    }),
    startRecoveryTurn: async (prompt, options, context) => {
      context.assertCurrent();
      const turn = await session.startTurn(prompt, options);
      context.signal.throwIfAborted();
      context.assertCurrent();
      context.submitted(turn.turnId);
      return { ...turn, nativeReplyId: `controlled-${turn.turnId}` };
    },
    setModel: async (value) => {
      if (failRestoration && value === "original") throw new Error(privateError);
      model = value;
    },
    subscribe: (handler) => {
      emit = handler;
      return () => {};
    },
    streamHistory: async function* () {},
    getRuntimeInfo: async () => ({ provider: "codex", sessionId: "presentation-session", model }),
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
  // AgentManager wraps session methods; retain the controlled native spies before registration.
  const startSpy = session.startTurn;
  const interruptSpy = session.interrupt;
  const provider: AgentClient = {
    provider: "codex",
    capabilities,
    isAvailable: async () => true,
    createSession: async () => session,
    resumeSession: async () => session,
    fetchCatalog: async () => ({
      models: ["original", "alternate"].map((id) => ({ provider: "codex", id, label: id })),
      modes: [],
    }),
  };
  const storage = new AgentStorage(join(home, "agents"), logger);
  await storage.initialize();
  const manager = new AgentManager({
    clients: { codex: provider },
    logger,
    paseoHome: home,
    registry: storage,
    confirmedRecovery: { now: Date.now },
    runLiveness: { enabled: true },
  });
  const agent = await manager.createAgent(
    { provider: "codex", cwd: home, model: "original" },
    undefined,
    { workspaceId: "presentation-test" },
  );
  const stream = manager.streamAgent(agent.id, "PRIVATE immutable input");
  await stream.next();
  const confirmSpy = vi.spyOn(manager, "confirmAgentRecoveryAction");
  const readSpy = vi.spyOn(manager, "getAgentRecoveryAction");
  const exactBoundary = boundary(kind);
  let cards!: LarkCardEventHandlers;
  const sent: LarkSendMessageInput[] = [];
  const binding: LarkConversationBinding = {
    botId: "presentation-bot",
    appId: "presentation-app",
    agentId: agent.id,
    chatId: "presentation-chat",
    userOpenId: "presentation-user",
    sourceMessageId: "presentation-source",
    replyMessageId: "presentation-source",
    config: {
      enabled: true,
      appId: "presentation-app",
      appSecret: "SYNTHETIC",
      domain: "feishu",
      encryptKey: null,
      verificationToken: null,
      target: { kind: "workspace", provider: null, model: null, cwd: null, workspaceId: null },
      substitute: { enabled: false, openId: null, name: null },
    },
  };
  const transport = await LarkConversationTransport.open({
    agentManager: manager,
    logger,
    receiptsPath: join(home, "receipts.json"),
    subscribeAgentEvents: false,
    resolveBindings: (id) => {
      const stack = new Error().stack ?? "";
      if (partial && armed && !scheduled && exactBoundary.test(stack)) {
        scheduled = true;
        trace.push({ type: "last-direct-check", stack, ordinal, authorized });
        queueMicrotask(() => {
          authorized = false;
          trace.push({ type: "revoked-after-acceptance", ordinal, authorized });
        });
      }
      return authorized && id === agent.id ? [binding] : [];
    },
    adapter: {
      startEvents: async (_config, _handler, handlers) => {
        cards = handlers!;
        return { close: () => {} };
      },
      sendMessage: async (_config, input) => {
        sent.push(input);
        return { messageId: "presentation-card", threadId: null };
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
    (row) => row.kind === kind && row.modelId === "alternate",
  )!;
  expect(action).toBeTruthy();
  await transport.publishPending(agent.id);
  expect(sent).toHaveLength(1);
  const value = callbackValue(JSON.parse(sent[0].content), action.actionId)!;
  expect(value).toBeTruthy();
  function normalize(operation?: string, field?: string) {
    const event = normalizeLarkCardAction(
      {
        header: { app_id: field === "app" ? "foreign" : binding.appId },
        event: {
          operator: { open_id: field === "user" ? "foreign" : binding.userOpenId },
          context: {
            open_chat_id: field === "chat" ? "foreign" : binding.chatId,
            open_message_id: field === "message" ? "foreign" : "presentation-card",
          },
          action: { value: { ...value, ...(operation ? { operation } : {}) } },
        },
      },
      binding.appId,
    );
    if (field !== "app") expect(event).toBeTruthy();
    return event;
  }
  const receipt = () => manager.getAgentRecoveryAction(agent.id, action.actionId)!;
  const restoration = () => manager.getAgentRecoveryRestoration(agent.id, action.actionId);
  async function save(label: string, extra: unknown) {
    if (!evidence) return;
    writeFileSync(
      join(home, `${label}.json`),
      JSON.stringify(
        {
          home,
          action,
          callback: normalize("reconcile"),
          trace,
          receipt: receipt(),
          restoration: restoration(),
          permanentModel: manager.getAgent(agent.id)!.config.model,
          saved: await storage.get(agent.id),
          nativeStarts: ordinal,
          confirms: confirmSpy.mock.calls.map((call) => call.slice(0, 2)),
          reads: readSpy.mock.calls,
          authorized,
          sent,
          extra,
          privateDisk: RecoveryStoreSchema.parse(
            JSON.parse(readFileSync(join(home, "runtime", "confirmed-recovery.json"), "utf8")),
          ),
          limits:
            "Real Manager/store/transport/cards/normalizer; controlled native and synthetic outbound adapters; no live account",
        },
        null,
        2,
      ) + "\n",
      { flag: "wx" },
    );
  }
  return {
    agent,
    manager,
    session,
    startSpy,
    interruptSpy,
    transport,
    action,
    trace,
    receipt,
    restoration,
    confirmSpy,
    readSpy,
    save,
    normalize,
    confirm: async () => {
      armed = true;
      const reply = await cards.onCardAction(normalize()!);
      expect(receipt()).toMatchObject({
        actionId: action.actionId,
        status: "accepted",
        nativeTurnId: "native-2",
      });
      expect(ordinal).toBe(2);
      expect(
        trace.find((row) => row.type === "native-start" && row.turnId === "native-2"),
      ).toMatchObject({ authorized: true, model: "alternate", prompt: "PRIVATE immutable input" });
      if (partial) {
        expect(scheduled).toBe(true);
        expect(authorized).toBe(false);
        expect(receipt().error).toBeTruthy();
        expect(reply.toast.type).toBe("error");
        expect(manager.getAgent(agent.id)!.config.model).toBe("original");
        expect((await storage.get(agent.id))?.config?.model).toBe("original");
      } else {
        expect(receipt()).not.toHaveProperty("error");
        expect(reply.toast.type).toBe("success");
      }
      await save("after-confirm", reply);
      return reply;
    },
    authorize: (enabled: boolean) => {
      authorized = enabled;
      trace.push({ type: enabled ? "same-binding-restored" : "read-revoked", authorized, ordinal });
    },
    read: async (operation = "reconcile", field?: string) =>
      cards.onCardAction(normalize(operation, field)!),
    failRestoration: async () => {
      failRestoration = true;
      const runtime = (manager as unknown as { agents: Map<string, ManagedAgent> }).agents.get(
        agent.id,
      )!;
      const controller = (manager as unknown as { confirmedRecovery: ConfirmedRecoveryController })
        .confirmedRecovery;
      // Await the real owned restoration entry; production background-rejection handling is not this test's scope.
      await expect(
        controller.restore(runtime, {
          type: "turn_completed",
          provider: "codex",
          turnId: "native-2",
        }),
      ).rejects.toThrow(privateError);
      expect(restoration()?.status).toBe("failed");
    },
    close: async () => {
      failRestoration = false;
      await transport.close();
      manager.prepareForShutdown();
      await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      await stream.return(undefined);
      confirmSpy.mockRestore();
      readSpy.mockRestore();
      if (!evidence) rmSync(home, { recursive: true, force: true });
    },
  };
}

describe("actual normalized authorized accepted-plus-error receipt reads", () => {
  it("qualifies fresh fixed truth on the same live card without reconfirming or reviving a dropped entry", async () => {
    const f = await setup("fixed");
    try {
      await f.confirm();
      expect(f.restoration()).toEqual({ status: "pending" });
      // No intervening prune, token change, close, recall or TTL advance. Only the exact resolver binding returns.
      f.authorize(true);
      expect(f.normalize("reconcile", "app")).toBeNull();
      for (const field of ["chat", "user", "message"])
        expect((await f.read("reconcile", field)).toast.type).toBe("error");
      const reply = await f.read();
      await f.save("authorized-read", reply);
      expect(reply.toast).toEqual({
        type: "info",
        content: `原生已接受；${incomplete}；恢复待确认`,
      });
      expect((await f.read("confirm")).toast).toEqual(reply.toast);
      expect(f.confirmSpy).toHaveBeenCalledTimes(1);
      expect(f.startSpy).toHaveBeenCalledTimes(2);
      expect(f.interruptSpy).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(reply)).not.toContain("Recovery conversation");
      expect(JSON.stringify(reply)).not.toContain("PRIVATE");
      f.authorize(false);
      const rejected = await f.read();
      expect(rejected.toast.type).toBe("error");
      f.authorize(true);
      expect((await f.read()).toast.type).toBe("error");
      expect(f.confirmSpy).toHaveBeenCalledTimes(1);
      expect(f.startSpy).toHaveBeenCalledTimes(2);
      await f.save("revoked-and-pruned", rejected);
    } finally {
      await f.close();
    }
  });

  it("keeps once restoration pending then failed separate and sanitizes its native error", async () => {
    const f = await setup("once");
    try {
      await f.confirm();
      f.authorize(true);
      const pending = await f.read();
      await f.save("pending-read", pending);
      expect(pending.toast).toEqual({
        type: "info",
        content: `原生已接受；${incomplete}；恢复待确认`,
      });
      await f.failRestoration();
      expect(f.restoration()).toMatchObject({
        status: "failed",
        error: expect.stringContaining("PRIVATE"),
      });
      const failed = await f.read();
      await f.save("failed-read", failed);
      expect(failed.toast).toEqual({
        type: "info",
        content: `原生已接受；${incomplete}；原模型恢复失败；${restorationError}`,
      });
      expect(JSON.stringify(failed)).not.toContain(privateError);
      expect(f.receipt()).toMatchObject({
        status: "accepted",
        nativeTurnId: "native-2",
        error: expect.any(String),
      });
      expect(f.confirmSpy).toHaveBeenCalledTimes(1);
      expect(f.startSpy).toHaveBeenCalledTimes(2);
    } finally {
      await f.close();
    }
  });

  it.each(["fixed", "once"] as const)(
    "keeps clean accepted %s normalized reads compatible",
    async (kind) => {
      const f = await setup(kind, false);
      try {
        const reply = await f.confirm();
        expect((await f.read()).toast).toEqual(reply.toast);
        expect(reply.toast).toEqual({
          type: "success",
          content: kind === "once" ? "原生已接受；恢复待确认" : "原生已接受",
        });
        if (kind === "once") {
          await f.failRestoration();
          const failed = await f.read();
          expect(failed.toast).toEqual({
            type: "info",
            content: `原生已接受；原模型恢复失败；${restorationError}`,
          });
          expect(JSON.stringify(failed)).not.toContain("PRIVATE");
          await f.save("independent-restoration-error", failed);
        }
        expect(f.confirmSpy).toHaveBeenCalledTimes(1);
        expect(f.startSpy).toHaveBeenCalledTimes(2);
        await f.save("clean-read", reply);
      } finally {
        await f.close();
      }
    },
  );
});
