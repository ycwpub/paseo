import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentManager, ManagedAgent } from "../../agent/agent-manager.js";
import { AgentRunState, type ForegroundPromptStart } from "../../agent/agent-run-state.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import { createAgentMessageDeliveryStub } from "../../test-utils/session-stubs.js";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import type { AssistantStore } from "../../assistants/assistant-store.js";
import type { TeamStore } from "../../team/team-store.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type { LarkSendMessageInput } from "./lark-transport-types.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "lark-relay-queueing-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

test("a follow-up relay queues instead of interrupting an in-flight answer", async () => {
  const logger = pino({ level: "silent" });
  const store = await LarkChannelStore.open({ paseoHome: home, logger });
  const bot = await store.configure({
    appId: "cli_source",
    appSecret: "source-secret",
    target: {
      kind: "workspace",
      provider: "claude",
      cwd: home,
      model: null,
      modeId: null,
      thinkingOptionId: null,
      workspaceId: null,
    },
  });
  await store.setEnabled(bot.id, true);
  const pairing = await store.upsertPendingPairing(bot.id, {
    openId: "ou_user",
    unionId: null,
    chatId: "oc_chat",
    displayName: "User",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const user = (await store.approvePairing(bot.id, pairing.code, new Date().toISOString()))!;
  const event = (turn: string): NormalizedLarkMessageEvent => ({
    eventId: `evt_${turn}`,
    messageId: `om_${turn}`,
    chatId: "oc_chat",
    chatType: "group",
    threadId: "omt_shared",
    rootMessageId: "om_root_shared",
    parentMessageId: null,
    quotedMessageId: null,
    openId: "ou_user",
    unionId: null,
    displayName: "User",
    topicName: `Question ${turn}`,
    text: `Question ${turn}`,
    createTime: 1796126400000,
    mentions: [
      {
        key: "@_user_1",
        name: "Bot",
        openId: "ou_bot",
        userId: null,
        appId: null,
        idType: "open_id",
      },
    ],
  });
  await store.recordThreadConversation(bot.id, {
    chatId: "oc_chat",
    threadId: "omt_shared",
    rootMessageId: "om_root_shared",
    agentId: "agent-shared",
    userId: user.id,
    title: "Question a",
    now: new Date().toISOString(),
  });

  let busy = false;
  const agent = {
    id: "agent-shared",
    lifecycle: "idle",
    provider: "claude",
    cwd: home,
    config: { provider: "claude", cwd: home },
    activeForegroundTurnId: null,
    waitState: null,
    pendingPermissions: new Set(),
  } as unknown as ManagedAgent;

  const streamAgent = vi.fn(
    (id: string, prompt: string, _options?: unknown, start?: ForegroundPromptStart) => {
      busy = true;
      agent.lifecycle = "running";
      dispatched.push(prompt);
      if (start) {
        const runs = new AgentRunState();
        const run = runs.createPendingRun(id);
        start.bind(run);
        runs.settleForegroundStart(run, { status: "started", turnId: "fixture-turn" });
      }
      return (async function* () {
        yield { type: "turn_started", provider: "claude", turnId: "fixture-turn" } as const;
      })();
    },
  );

  const dispatched: string[] = [];
  let emitAgentState!: (lifecycle: string) => Promise<void>;
  const subscriptions: Array<(event: unknown) => void> = [];

  const adapter = {
    testConnection: vi.fn(async () => ({ appId: "cli_source", openId: "ou_bot" })),
    listChatBots: vi.fn(async () => []),
    listThreadMessages: vi.fn(async () => []),
    getMessage: vi.fn(async (_config: unknown, id: string) => ({
      message_id: id,
      chat_id: "oc_chat",
      create_time: "1796126399000",
      sender_name: "Author",
      body: { content: JSON.stringify({ text: `Message ${id}` }) },
    })),
    sendMessage: vi.fn(async (_config: unknown, input: LarkSendMessageInput) => ({
      messageId: `${input.replyMessageId}_delivered`,
      threadId: input.replyMessageId,
    })),
  } as unknown as LarkChannelClientAdapter;

  const emitStatusChanged = vi.fn();
  const service = await LarkChannelService.open({
    agentMessages: createAgentMessageDeliveryStub(),
    store,
    adapter,
    logger,
    host: { emitStatusChanged },
    agentManager: {
      subscribe: (callback: (event: unknown) => void) => {
        subscriptions.push(callback);
        return () => undefined;
      },
      getAgent: () => agent,
      getLastAssistantMessage: async () => "Answer a",
      getPendingPermissions: () => [],
      hasInFlightRun: () => busy,
      tryRunOutOfBand: async () => false,
      reloadAgentSession: async () => undefined,
      reloadStalePluginSession: async () => undefined,
      streamAgent,
    } as unknown as AgentManager,
    agentStorage: {
      get: async (id: string) =>
        id === "agent-shared"
          ? {
              id,
              provider: "claude",
              cwd: home,
              workspaceId: null,
              config: { provider: "claude", cwd: home },
              labels: {
                "lark.botId": bot.id,
                "paseo.lark.botId": bot.id,
                "paseo.lark.appId": "cli_source",
              },
            }
          : null,
    } as unknown as AgentStorage,
    createAgent: vi.fn() as unknown as BoundCreateAgentCommand,
    assistantStore: { initialize: async () => {}, get: () => null } as unknown as AssistantStore,
    teamStore: { initialize: async () => {}, get: () => null } as unknown as TeamStore,
  });

  // Resolve the subscription through the captured callback so the relay
  // completion path can be driven deterministically.
  emitAgentState = async (lifecycle: string) => {
    agent.lifecycle = lifecycle;
    if (lifecycle === "idle") busy = false;
    for (const callback of subscriptions) {
      await callback({ type: "agent_state", agent: { ...agent, lifecycle } });
    }
  };

  // Question A starts and is in-flight.
  await service.handleIncomingEvent(bot.id, event("a"));
  expect(streamAgent).toHaveBeenCalledTimes(1);

  // Question B arrives while A is still answering: it must queue, not interrupt.
  await service.handleIncomingEvent(bot.id, event("b"));
  expect(streamAgent).toHaveBeenCalledTimes(1);
  const queuedMessage = {
    agentId: "agent-shared",
    botId: bot.id,
    messageId: "om_b",
    text: "Question b",
    createdAt: new Date(event("b").createTime!).toISOString(),
  };
  expect((await service.getStatus()).queuedMessages).toEqual([queuedMessage]);
  expect(emitStatusChanged).toHaveBeenLastCalledWith(
    expect.objectContaining({ queuedMessages: [queuedMessage] }),
  );
  expect(JSON.stringify((await service.getStatus()).queuedMessages)).not.toContain("source-secret");
  expect((await service.getStatus()).queuedMessages?.[0]).not.toHaveProperty("config");

  // A finishes: its idle transition must drain B and dispatch it.
  await emitAgentState("running");
  await emitAgentState("idle");
  await vi.waitFor(async () => {
    expect(streamAgent).toHaveBeenCalledTimes(2);
    expect((await service.getStatus()).queuedMessages).toEqual([]);
  });
  expect(dispatched.map((prompt) => prompt.includes("Question b"))).toEqual([false, true]);
  expect((await service.getStatus()).queuedMessages).toEqual([]);
  expect(emitStatusChanged).toHaveBeenLastCalledWith(
    expect.objectContaining({ queuedMessages: [] }),
  );
  await emitAgentState("running");
  await emitAgentState("idle");
  await vi.waitFor(() => expect(service["pendingRelays"].size).toBe(0));
  expect(streamAgent).toHaveBeenCalledTimes(2);
});
