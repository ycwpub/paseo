import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS } from "@getpaseo/protocol/messages";
import type { AgentManager, AgentManagerEvent, ManagedAgent } from "../../agent/agent-manager.js";
import { AgentRunState, type ForegroundPromptStart } from "../../agent/agent-run-state.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import { createAgentMessageDeliveryStub } from "../../test-utils/session-stubs.js";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import type { AssistantStore } from "../../assistants/assistant-store.js";
import type { TeamStore } from "../../team/team-store.js";
import type { LarkUserOAuthService } from "./lark-user-oauth-service.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import type { LarkSendMessageInput } from "./lark-transport-types.js";

let home: string;
const realSetTimeout = setTimeout;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "lark-local-relay-context-"));
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(home, { recursive: true, force: true });
});

test("actual channel relay preserves the original quoted-question anchor separately from delivery", async () => {
  await exerciseLocalRelay(false);
});

test("actual channel relay retains turn A history when turn B rebinds during deferred A delivery", async () => {
  await exerciseLocalRelay(true);
});

async function exerciseLocalRelay(deferredDelivery: boolean): Promise<void> {
  const logger = pino({ level: "silent" });
  const store = await LarkChannelStore.open({ paseoHome: home, logger });
  const target = {
    kind: "workspace" as const,
    provider: "claude" as const,
    model: null,
    cwd: home,
    modeId: null,
    thinkingOptionId: null,
    workspaceId: null,
  };
  const source = await store.configure({ appId: "cli_source", appSecret: "source-secret", target });
  const substitute = await store.configure({
    createNew: true,
    appId: "cli_substitute",
    appSecret: "substitute-secret",
    target,
    substitute: { enabled: true, openId: "ou_target_substitute", name: "Target" },
  });
  for (const [bot, openId, unionId] of [
    [source, "ou_requester", null],
    [source, "ou_target_source", "on_target"],
    [substitute, "ou_target_substitute", "on_target"],
  ] as const) {
    await store.setEnabled(bot.id, true);
    const pairing = await store.upsertPendingPairing(bot.id, {
      openId,
      unionId,
      chatId: "oc_chat",
      displayName: "User",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await store.approvePairing(bot.id, pairing.code, new Date().toISOString());
  }
  await store.recordThreadConversation(source.id, {
    chatId: "oc_chat",
    threadId: "omt_original",
    rootMessageId: "om_root",
    agentId: "agent-source",
    userId: "user-source",
    title: "Quoted question",
    now: new Date().toISOString(),
  });
  async function* acceptedStream() {}
  const streamAgent = vi.fn(
    (id: string, _prompt: string, _options?: unknown, start?: ForegroundPromptStart) => {
      if (start) {
        const runs = new AgentRunState();
        const run = runs.createPendingRun(id);
        start.bind(run);
        runs.settleForegroundStart(run, { status: "started", turnId: "fixture-turn" });
      }
      return acceptedStream();
    },
  );
  const answers = new Map<string, string>();
  const agent = (id: string, lifecycle: ManagedAgent["lifecycle"] = "idle") =>
    ({
      id,
      lifecycle,
      provider: "claude",
      cwd: home,
      config: { provider: "claude", cwd: home },
      activeForegroundTurnId: null,
      persistence: null,
    }) as ManagedAgent;
  let resolveDelivery!: () => void;
  let markDeliveryStarted!: () => void;
  const delivery = new Promise<void>((resolve) => {
    resolveDelivery = resolve;
  });
  const deliveryStarted = new Promise<void>((resolve) => {
    markDeliveryStarted = resolve;
  });
  const sendMessage = vi.fn(async (_config: unknown, input: LarkSendMessageInput) => {
    if (input.replyMessageId === "om_root") {
      markDeliveryStarted();
      await delivery;
    }
    return {
      messageId: input.replyMessageId === "om_root" ? "om_generated_reply" : "om_turn_b_reply",
      threadId: "omt_observed",
    };
  });
  const adapter = {
    testConnection: vi.fn(async () => ({ openId: "ou_source_bot", appId: "cli_source" })),
    listChatBots: vi.fn(async () => []),
    addBotToChat: vi.fn(async () => undefined),
    getMessage: vi.fn(async (_config: unknown, id: string) =>
      id === "om_quote" || id === "om_turn_b_quote"
        ? {
            message_id: id,
            chat_id: "oc_chat",
            root_id: id === "om_quote" ? "om_root" : "om_turn_b_root",
            create_time: "1000",
            sender_name: "Earlier author",
            msg_type: "text",
            body: {
              content: JSON.stringify({
                text: id === "om_quote" ? "Original quoted evidence" : "Later quoted evidence",
              }),
            },
          }
        : null,
    ),
    listThreadMessages: vi.fn(async () => []),
    replyInThread: vi.fn(async () => ({
      messageId: "om_generated_reply",
      threadId: "omt_observed",
    })),
    ...(deferredDelivery ? { sendMessage } : {}),
  } as unknown as LarkChannelClientAdapter;
  const service = await LarkChannelService.open({
    agentMessages: createAgentMessageDeliveryStub(),
    store,
    adapter,
    logger,
    host: { emitStatusChanged() {} },
    agentManager: {
      subscribe: () => () => undefined,
      getPendingPermissions: () => [],
      getAgent: (id: string) => agent(id),
      getLastAssistantMessage: async (id: string) => answers.get(id) ?? null,
      hasInFlightRun: () => false,
      tryRunOutOfBand: async () => false,
      reloadAgentSession: async () => undefined,
      reloadStalePluginSession: async () => undefined,
      clearAgentAttention: async () => undefined,
      streamAgent,
    } as unknown as AgentManager,
    agentStorage: {
      get: async (id: string) =>
        id === "agent-source"
          ? {
              id,
              provider: "claude",
              cwd: home,
              workspaceId: null,
              config: { provider: "claude", cwd: home },
              labels: {
                "lark.botId": source.id,
                "paseo.lark.botId": source.id,
                "paseo.lark.appId": "cli_source",
              },
            }
          : null,
    } as unknown as AgentStorage,
    createAgent: vi.fn(async () => ({
      snapshot: agent("agent-substitute"),
    })) as unknown as BoundCreateAgentCommand,
    assistantStore: { initialize: async () => {}, get: () => null } as unknown as AssistantStore,
    teamStore: { initialize: async () => {}, get: () => null } as unknown as TeamStore,
    userOAuthService: {
      getStatus: (appId: string) => ({
        authorized: true,
        appId,
        openId: appId === "cli_substitute" ? "ou_target_substitute" : "ou_source_user",
        displayName: "Target",
      }),
      getValidUserAccessToken: async () => "user-token",
    } as unknown as LarkUserOAuthService,
  });
  await service.handleIncomingEvent(source.id, {
    eventId: "evt_original",
    messageId: "om_original_question",
    chatId: "oc_chat",
    chatType: "group",
    threadId: "omt_original",
    rootMessageId: "om_root",
    parentMessageId: "om_quote",
    quotedMessageId: "om_quote",
    openId: "ou_requester",
    unionId: null,
    displayName: "Requester",
    topicName: "Quoted question",
    text: "Ask Target to explain this quoted evidence",
    createTime: 2000,
    mentions: [
      {
        key: "@_user_1",
        name: "Source bot",
        openId: "ou_source_bot",
        userId: null,
        appId: null,
        idType: "open_id",
      },
    ],
  });
  const original = service.getCurrentLarkInvocationContext("agent-source")!;
  expect(original).toMatchObject({
    messageId: "om_original_question",
    quotedMessageId: "om_quote",
  });
  answers.set(
    "agent-source",
    '<!-- paseo:lark-route=none -->\n<at user_id="ou_target_source"></at> Explain the quoted evidence.',
  );
  const emit = async (id: string, lifecycle: ManagedAgent["lifecycle"]) =>
    (
      service as unknown as {
        handleAgentManagerEvent(event: AgentManagerEvent): Promise<void>;
      }
    ).handleAgentManagerEvent({ type: "agent_state", agent: agent(id, lifecycle) });
  await emit("agent-source", "running");
  let completed = false;
  const completion = emit("agent-source", "idle").then(() => {
    completed = true;
    return true;
  });
  if (deferredDelivery) {
    await deliveryStarted;
    expect(completed).toBe(false);
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_source" }),
      expect.objectContaining({
        chatId: "oc_chat",
        replyMessageId: "om_root",
        msgType: "text",
        uuid: expect.any(String),
      }),
    );
    await vi.advanceTimersByTimeAsync(1000);
    await store.recordThreadConversation(source.id, {
      chatId: "oc_chat",
      threadId: "omt_turn_b",
      rootMessageId: "om_turn_b_root",
      agentId: "agent-source",
      userId: "user-source",
      title: "Later question",
      now: new Date().toISOString(),
    });
    await service.handleIncomingEvent(source.id, {
      eventId: "evt_turn_b",
      messageId: "om_turn_b_question",
      chatId: "oc_chat",
      chatType: "group",
      threadId: "omt_turn_b",
      rootMessageId: "om_turn_b_root",
      parentMessageId: "om_turn_b_parent",
      quotedMessageId: "om_turn_b_quote",
      openId: "ou_requester",
      unionId: null,
      displayName: "Requester",
      topicName: "Later question",
      text: "A separate later question",
      createTime: 4000,
      mentions: [
        {
          key: "@_user_1",
          name: "Source bot",
          openId: "ou_source_bot",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    });
    const later = service.getCurrentLarkInvocationContext("agent-source")!;
    expect(later.invocationId).not.toBe(original.invocationId);
    expect(later).toMatchObject({
      agentId: original.agentId,
      messageId: "om_turn_b_question",
      beforeTime: 4000,
      threadId: "omt_turn_b",
      rootMessageId: "om_turn_b_root",
      parentMessageId: "om_turn_b_parent",
      quotedMessageId: "om_turn_b_quote",
    });
    expect(streamAgent).toHaveBeenCalledTimes(2);
    expect(Object.isFrozen(original)).toBe(true);
    expect(completed).toBe(false);
    resolveDelivery();
    await completion;
    expect(service.getCurrentLarkInvocationContext("agent-source")).toBe(later);
  } else {
    await completion;
  }
  await vi.advanceTimersByTimeAsync(DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS * 1000);
  for (let i = 0; i < 100; i++) {
    const prompt = streamAgent.mock.calls.at(-1)?.[1] ?? "";
    if (
      service.getCurrentLarkInvocationContext("agent-substitute") &&
      prompt.includes("<local_substitute_relay>")
    )
      break;
    await new Promise<void>((resolve) => realSetTimeout(resolve, 10));
  }

  const relayed = service.getCurrentLarkInvocationContext("agent-substitute")!;
  expect(relayed).toMatchObject({
    receivingBotId: substitute.id,
    historyBotId: source.id,
    receivingAppId: "cli_substitute",
    historyAppId: "cli_source",
    messageId: "om_generated_reply",
    beforeTime: original.beforeTime,
    threadId: original.threadId,
    rootMessageId: original.rootMessageId,
    parentMessageId: original.parentMessageId,
    quotedMessageId: original.quotedMessageId,
    historyAnchor: {
      messageId: original.messageId,
      beforeTime: original.beforeTime,
      threadId: original.threadId,
      rootMessageId: original.rootMessageId,
      parentMessageId: original.parentMessageId,
      quotedMessageId: original.quotedMessageId,
    },
  });
  const prompt = streamAgent.mock.calls.at(-1)?.[1] ?? "";
  expect(prompt).toContain("Original quoted evidence");
  expect(prompt).toContain('<lark_quoted_message message_id="om_quote"');
  expect(prompt).toContain("Explain the quoted evidence.");
  expect(prompt).toContain("<local_substitute_relay>");
  expect(prompt).not.toContain("Later quoted evidence");
  expect(prompt).not.toContain("om_turn_b_question");
  expect(adapter.getMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ appId: "cli_source" }),
    "om_quote",
    { userCardContent: true },
  );
  if (deferredDelivery) {
    answers.set("agent-source", "Turn B finished.");
    await emit("agent-source", "running");
    await emit("agent-source", "idle");
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ appId: "cli_source" }),
      expect.objectContaining({
        replyMessageId: "om_turn_b_root",
        content: expect.stringContaining("Turn B finished."),
      }),
    );
    expect(adapter.replyInThread).not.toHaveBeenCalled();
  }
  answers.set("agent-substitute", "The evidence supports the answer.");
  await emit("agent-substitute", "running");
  await emit("agent-substitute", "idle");
  if (deferredDelivery) {
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ appId: "cli_substitute" }),
      expect.objectContaining({
        replyMessageId: "om_root",
        content: expect.stringContaining("The evidence supports the answer."),
      }),
    );
  } else {
    expect(adapter.replyInThread).toHaveBeenLastCalledWith(
      expect.objectContaining({ appId: "cli_substitute" }),
      "om_root",
      expect.stringContaining("The evidence supports the answer."),
    );
  }
}
