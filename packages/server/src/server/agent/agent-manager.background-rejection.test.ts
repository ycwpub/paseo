import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import type {
  AgentClient,
  AgentPromptInput,
  AgentRunOptions,
  AgentSession,
  AgentStreamEvent,
} from "./agent-sdk-types.js";
import { RecoveryStoreSchema } from "./confirmed-recovery-store.js";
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

const privateError = "PRIVATE input options binding actor stack SECRET";
const restorationCue = "恢复核验出现异常，请手动核对";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function callbackValue(raw: unknown, id: string): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object") return;
  const row = raw as Record<string, unknown>;
  if (row.kind === "paseo_recovery" && row.actionId === id && !row.operation) return row;
  for (const child of Object.values(row)) {
    const found = callbackValue(child, id);
    if (found) return found;
  }
}

interface TaskOwner {
  backgroundTasks: Set<Promise<void>>;
  trackBackgroundTask(task: Promise<void>): void;
}

async function setup() {
  const evidence = process.env.PASEO_BACKGROUND_EVIDENCE;
  if (evidence) mkdirSync(evidence, { recursive: true });
  const home = mkdtempSync(join(evidence ?? tmpdir(), "terminal-"));
  const logger = createTestLogger();
  const entered = deferred();
  const release = deferred();
  let emit!: (event: AgentStreamEvent) => void;
  let ordinal = 0;
  let model: string | null = "original";
  let restoration: "unarmed" | "resolved" | "rejected" = "unarmed";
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
    id: "background-session",
    capabilities,
    run: async () => ({ sessionId: "background-session", finalText: "", timeline: [] }),
    startTurn: vi.fn(async (prompt, options) => {
      const turnId = `native-${++ordinal}`;
      trace.push({ type: "native-start", turnId, model, prompt, options });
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
    setModel: vi.fn(async (value) => {
      if (value === "original" && restoration !== "unarmed") {
        trace.push({ type: "restore-entered", value, restoration });
        entered.resolve();
        await release.promise;
        if (restoration === "rejected") throw new Error(privateError);
      }
      model = value;
    }),
    subscribe: (handler) => {
      emit = handler;
      return () => {};
    },
    streamHistory: async function* () {},
    getRuntimeInfo: async () => ({ provider: "codex", sessionId: "background-session", model }),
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
    close: vi.fn(async () => {}),
  };
  const client: AgentClient = {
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
    clients: { codex: client },
    logger,
    paseoHome: home,
    registry: storage,
    confirmedRecovery: { now: Date.now },
    runLiveness: { enabled: true },
  });
  const tasks = manager as unknown as TaskOwner;
  const agent = await manager.createAgent(
    { provider: "codex", cwd: home, model: "original" },
    undefined,
    { workspaceId: "background-test" },
  );
  const input: AgentPromptInput = [{ type: "text", text: "PRIVATE immutable input" }];
  const options: AgentRunOptions = {
    resumeFrom: { provider: "codex", sessionId: "resource", metadata: { actor: "PRIVATE actor" } },
  };
  const frozen = structuredClone({ prompt: input, options });
  const stream = manager.streamAgent(agent.id, input, options);
  await stream.next();
  input[0] = { type: "text", text: "mutated caller input" };
  options.resumeFrom!.metadata!.actor = "mutated caller actor";
  const confirmSpy = vi.spyOn(manager, "confirmAgentRecoveryAction");
  const readSpy = vi.spyOn(manager, "getAgentRecoveryAction");
  let cards!: LarkCardEventHandlers;
  const sent: LarkSendMessageInput[] = [];
  const binding: LarkConversationBinding = {
    botId: "background-bot",
    appId: "background-app",
    agentId: agent.id,
    chatId: "background-chat",
    userOpenId: "background-user",
    sourceMessageId: "background-source",
    replyMessageId: "background-source",
    config: {
      enabled: true,
      appId: "background-app",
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
    resolveBindings: (id) => (id === agent.id ? [binding] : []),
    adapter: {
      startEvents: async (_config, _handler, handlers) => {
        cards = handlers!;
        return { close: () => {} };
      },
      sendMessage: async (_config, message) => {
        sent.push(message);
        return { messageId: "background-card", threadId: null };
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
    (row) => row.kind === "once" && row.modelId === "alternate",
  )!;
  expect(action).toMatchObject({ kind: "once", status: "offered", modelId: "alternate" });
  await transport.publishPending(agent.id);
  expect(sent).toHaveLength(1);
  const value = callbackValue(JSON.parse(sent[0].content), action.actionId)!;
  expect(value).toMatchObject({ kind: "paseo_recovery", actionId: action.actionId });
  const callback = async (operation?: string) => {
    const event = normalizeLarkCardAction(
      {
        header: { app_id: binding.appId },
        event: {
          operator: { open_id: binding.userOpenId },
          context: { open_chat_id: binding.chatId, open_message_id: "background-card" },
          action: { value: { ...value, ...(operation ? { operation } : {}) } },
        },
      },
      binding.appId,
    )!;
    expect(event).toMatchObject({
      appId: binding.appId,
      chatId: binding.chatId,
      userOpenId: binding.userOpenId,
      messageId: "background-card",
    });
    return cards.onCardAction(event);
  };
  const disk = () =>
    RecoveryStoreSchema.parse(
      JSON.parse(readFileSync(join(home, "runtime", "confirmed-recovery.json"), "utf8")),
    ).operations.find((row) => row.actionId === action.actionId)!;
  const save = async (label: string, extra: unknown) => {
    if (!evidence) return;
    writeFileSync(
      join(home, `${label}.json`),
      JSON.stringify(
        {
          action,
          disk: disk(),
          trace,
          frozen,
          extra,
          receipt: manager.getAgentRecoveryAction(agent.id, action.actionId),
          restoration: manager.getAgentRecoveryRestoration(agent.id, action.actionId),
          saved: await storage.get(agent.id),
          model,
          nativeStarts: ordinal,
          backgroundTasks: tasks.backgroundTasks.size,
          confirms: confirmSpy.mock.calls,
          reads: readSpy.mock.calls,
          limits:
            "Actual Manager/controller/store/normalized Lark; controlled native and synthetic outbound; no live account",
        },
        null,
        2,
      ) + "\n",
      { flag: "wx" },
    );
  };
  return {
    manager,
    agent,
    tasks,
    session,
    storage,
    action,
    frozen,
    disk,
    callback,
    save,
    confirmSpy,
    readSpy,
    model: () => model,
    terminal: async (outcome: "resolved" | "rejected") => {
      restoration = outcome;
      emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await entered.promise;
    },
    release: release.resolve,
    close: async () => {
      release.resolve();
      await transport.close();
      manager.prepareForShutdown();
      await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      await stream.return(undefined);
      expect(tasks.backgroundTasks.size).toBe(0);
      expect(session.close).toHaveBeenCalledTimes(1);
      await save("shutdown-returned", {
        closed: true,
        backgroundTasks: tasks.backgroundTasks.size,
      });
      confirmSpy.mockRestore();
      readSpy.mockRestore();
      if (!evidence) rmSync(home, { recursive: true, force: true });
    },
  };
}

describe("Manager-owned terminal background restoration", () => {
  it("drains a failed restoration without an unhandled rejection and preserves accepted same-ID truth", async () => {
    const f = await setup();
    try {
      expect((await f.callback()).toast).toEqual({
        type: "success",
        content: "原生已接受；恢复待确认",
      });
      const accepted = f.manager.getAgentRecoveryAction(f.agent.id, f.action.actionId);
      expect(accepted).toMatchObject({ status: "accepted", nativeTurnId: "native-2" });
      const before = f.disk();
      expect(before.originalInput).toEqual(f.frozen);
      expect(before.binding).toMatchObject({
        confirmedBy: { clientId: "lark:background-app:background-user" },
        resource: { agentId: f.agent.id },
      });
      expect(f.session.startTurn).toHaveBeenLastCalledWith(f.frozen.prompt, f.frozen.options);
      await f.terminal("rejected");
      expect(f.tasks.backgroundTasks.size).toBeGreaterThan(0);
      let flushed = false;
      const flush = f.manager.flush().then(() => {
        flushed = true;
        return undefined;
      });
      await setImmediate();
      expect(flushed).toBe(false);
      f.release();
      await flush;
      await setImmediate();
      expect(f.tasks.backgroundTasks.size).toBe(0);
      expect(f.manager.getAgentRecoveryRestoration(f.agent.id, f.action.actionId)).toEqual({
        status: "failed",
        error: privateError,
      });
      expect(f.manager.getAgentRecoveryAction(f.agent.id, f.action.actionId)).toEqual(accepted);
      expect(f.disk()).toMatchObject({
        status: "accepted",
        nativeTurnId: "native-2",
        originalInput: before.originalInput,
        binding: before.binding,
        policy: before.policy,
        restoration: "failed",
        restorationError: privateError,
      });
      expect(f.model()).toBe("alternate");
      expect(f.manager.getAgent(f.agent.id)!.config.model).toBe("original");
      expect((await f.storage.get(f.agent.id))?.config?.model).toBe("original");
      const failed = await f.callback("reconcile");
      expect(failed.toast).toEqual({
        type: "info",
        content: `原生已接受；原模型恢复失败；${restorationCue}`,
      });
      expect(JSON.stringify(failed)).not.toContain("PRIVATE");
      expect((await f.callback("confirm")).toast).toEqual(failed.toast);
      expect(f.confirmSpy).toHaveBeenCalledTimes(1);
      expect(
        f.readSpy.mock.calls.filter((call) => call[1] === f.action.actionId).length,
      ).toBeGreaterThanOrEqual(2);
      expect(f.session.startTurn).toHaveBeenCalledTimes(2);
      expect(f.session.interrupt).toHaveBeenCalledTimes(1);
      const later = f.manager.streamAgent(f.agent.id, "unsafe later input");
      await expect(later.next()).rejects.toThrow(privateError);
      await later.return(undefined);
      expect(f.session.startTurn).toHaveBeenCalledTimes(2);
      await f.manager.flushForShutdown();
      expect(f.tasks.backgroundTasks.size).toBe(0);
      await f.save("failed-terminal-read-and-blocked-input", failed);
    } finally {
      await f.close();
    }
  });

  it("drains a resolved terminal restoration and keeps the normalized accepted receipt compatible", async () => {
    const f = await setup();
    try {
      await f.callback();
      const accepted = f.manager.getAgentRecoveryAction(f.agent.id, f.action.actionId);
      await f.terminal("resolved");
      let flushed = false;
      const flush = f.manager.flushForShutdown().then(() => {
        flushed = true;
        return undefined;
      });
      await setImmediate();
      expect(flushed).toBe(false);
      f.release();
      await flush;
      await setImmediate();
      expect(f.tasks.backgroundTasks.size).toBe(0);
      expect(f.manager.getAgentRecoveryRestoration(f.agent.id, f.action.actionId)).toEqual({
        status: "restored",
      });
      expect(f.manager.getAgentRecoveryAction(f.agent.id, f.action.actionId)).toEqual(accepted);
      expect(f.model()).toBe("original");
      expect((await f.storage.get(f.agent.id))?.config?.model).toBe("original");
      const reply = await f.callback("reconcile");
      expect(reply.toast).toEqual({ type: "success", content: "原生已接受；原模型已恢复" });
      expect(f.confirmSpy).toHaveBeenCalledTimes(1);
      expect(f.session.startTurn).toHaveBeenCalledTimes(2);
      await f.save("resolved-terminal-read", reply);
    } finally {
      await f.close();
    }
  });
});

describe("Manager background task ownership", () => {
  it("preserves the original rejected task for its caller without a second unhandled rejection", async () => {
    const manager = new AgentManager({ logger: createTestLogger() });
    const tasks = manager as unknown as TaskOwner;
    const error = new Error("owned caller failure");
    let reject!: (error: Error) => void;
    const task = new Promise<void>((_resolve, fail) => {
      reject = fail;
    });
    tasks.trackBackgroundTask(task);
    const caller = expect(task).rejects.toBe(error);
    expect(tasks.backgroundTasks.has(task)).toBe(true);
    reject(error);
    await caller;
    await manager.flushForShutdown();
    await setImmediate();
    expect(tasks.backgroundTasks.size).toBe(0);
  });

  it("flush waits for resolved work spawned while an owned task is settling", async () => {
    const manager = new AgentManager({ logger: createTestLogger() });
    const tasks = manager as unknown as TaskOwner;
    const first = deferred();
    const child = deferred();
    tasks.trackBackgroundTask(
      first.promise.then(() => {
        tasks.trackBackgroundTask(child.promise);
        return undefined;
      }),
    );
    let flushed = false;
    const flush = manager.flush().then(() => {
      flushed = true;
      return undefined;
    });
    first.resolve();
    await setImmediate();
    expect(flushed).toBe(false);
    expect(tasks.backgroundTasks.has(child.promise)).toBe(true);
    child.resolve();
    await flush;
    expect(tasks.backgroundTasks.size).toBe(0);
    manager.prepareForShutdown();
    await manager.flushForShutdown();
  });
});
