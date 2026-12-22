import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS } from "@getpaseo/protocol/messages";
import type { AgentManager } from "../../agent/agent-manager.js";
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
import { readLarkInvocationContext } from "./lark-invocation-context.js";
import { issueAgentLocalIdentityCredential } from "../../agent/agent-local-identity.js";
import { buildLarkEventHistoryPrompt } from "./lark-event-history-prompt.js";
import {
  filterLarkTopicHistoryMessages,
  type NormalizedLarkMessageEvent,
} from "./lark-message-format.js";

let home: string;
const realSetTimeout = setTimeout;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "lark-context-regression-"));
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(home, { recursive: true, force: true });
});

const event: NormalizedLarkMessageEvent = {
  eventId: "evt_current",
  messageId: "om_current",
  chatId: "oc_chat",
  chatType: "group",
  threadId: "omt_topic",
  rootMessageId: "om_root",
  quotedMessageId: "om_quote",
  openId: "ou_user",
  unionId: null,
  displayName: "User",
  topicName: "Question",
  text: "Explain the previous answer",
  createTime: 2000,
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
};

test("same-topic bot answers remain context, while other topics and future messages do not", () => {
  const message = (id: string, root: string, time: number) => ({
    message_id: id,
    root_id: root,
    create_time: String(time),
    sender: { sender_type: "app" },
    body: { content: JSON.stringify({ text: "Earlier answer" }) },
  });
  expect(
    filterLarkTopicHistoryMessages({
      event,
      previousMentionAt: null,
      messages: [
        message("om_answer", "om_root", 1000),
        message("om_other", "om_other_root", 1000),
        message("om_future", "om_root", 3000),
      ],
    }).map((item) => item.message_id),
  ).toEqual(["om_answer"]);
});

test("root-only automatic history reads a bounded recent page without leaking other topics", async () => {
  const message = (id: string, root: string | null, chatId = event.chatId) => ({
    message_id: id,
    chat_id: chatId,
    ...(root ? { root_id: root } : {}),
    create_time: "1000",
    sender_name: "Earlier speaker",
    body: { content: JSON.stringify({ text: id }) },
  });
  const listChatMessages = vi.fn(async () => [
    message("om_same_topic", "om_root"),
    message("om_root", null),
    message("om_other_topic", "om_other_root"),
    message("om_no_membership", null),
    message("om_wrong_chat", "om_root", "oc_other"),
  ]);
  const listThreadMessages = vi.fn();
  const prompt = await buildLarkEventHistoryPrompt({
    adapter: { listChatMessages, listThreadMessages } as unknown as LarkChannelClientAdapter,
    config: { appId: "cli_source" } as never,
    event: { ...event, threadId: null, quotedMessageId: null },
    threadId: "",
    previousMentionAt: null,
    logger: pino({ level: "silent" }),
  });
  expect(listChatMessages).toHaveBeenCalledWith(
    expect.objectContaining({ appId: "cli_source" }),
    event.chatId,
    { pageSize: 100, sortType: "ByCreateTimeDesc", endTime: 2 },
  );
  expect(listThreadMessages).not.toHaveBeenCalled();
  expect(prompt).toContain("om_same_topic");
  expect(prompt).toContain("om_root");
  expect(prompt).not.toContain("om_other_topic");
  expect(prompt).not.toContain("om_no_membership");
  expect(prompt).not.toContain("om_wrong_chat");
});

test.each(["missing adapter", "failed read", "missing source"] as const)(
  "root-only automatic history visibly reports unavailable history: %s",
  async (failure) => {
    const listChatMessages = vi.fn(async () => {
      throw new Error("sensitive transport detail");
    });
    const prompt = await buildLarkEventHistoryPrompt({
      adapter: (failure === "missing adapter"
        ? {}
        : { listChatMessages }) as unknown as LarkChannelClientAdapter,
      config: failure === "missing source" ? null : ({ appId: "cli_source" } as never),
      event: { ...event, threadId: null, quotedMessageId: null },
      threadId: "",
      previousMentionAt: null,
      logger: pino({ level: "silent" }),
    });
    expect(prompt).toContain("<lark_history_status>topic_history_unavailable");
    expect(prompt).not.toContain("sensitive transport detail");
    expect(listChatMessages).toHaveBeenCalledTimes(failure === "failed read" ? 1 : 0);
  },
);

test.each(["available", "failed"] as const)(
  "deferred substitute entry automatically reads a root-only topic: %s",
  async (availability) => {
    vi.useFakeTimers();
    const logger = pino({ level: "silent" });
    const store = await LarkChannelStore.open({ paseoHome: home, logger });
    const bot = await store.configure({
      appId: "cli_receiving",
      appSecret: "never-in-prompt",
      target: {
        kind: "workspace",
        provider: "claude",
        model: null,
        cwd: home,
        modeId: null,
        thinkingOptionId: null,
        workspaceId: null,
      },
      substitute: { enabled: true, openId: "ou_target", name: "Target" },
    });
    await store.setEnabled(bot.id, true);
    const pairing = await store.upsertPendingPairing(bot.id, {
      openId: "ou_user",
      unionId: null,
      chatId: event.chatId,
      displayName: "User",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await store.approvePairing(bot.id, pairing.code, new Date().toISOString());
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
    const listChatMessages = vi.fn(async () => {
      if (availability === "failed") throw new Error("sensitive failure");
      return ["om_root", "om_other_root"].map((root) => ({
        chat_id: event.chatId,
        message_id: `${root}_answer`,
        root_id: root,
        create_time: "1000",
        sender_name: "Earlier speaker",
        body: { content: JSON.stringify({ text: `${root} evidence` }) },
      }));
    });
    const adapter = {
      testConnection: vi.fn(async () => ({ appId: "cli_receiving", openId: "ou_bot" })),
      listChatBots: vi.fn(async () => []),
      addBotToChat: vi.fn(async () => undefined),
      getMessage: vi.fn(async () => null),
      listThreadMessages: vi.fn(),
      listChatMessages,
      replyToMessageInThread: vi.fn(),
      replyInThread: vi.fn(),
    } as unknown as LarkChannelClientAdapter;
    const service = await LarkChannelService.open({
      agentMessages: createAgentMessageDeliveryStub(),
      store,
      adapter,
      logger,
      host: { emitStatusChanged() {} },
      agentManager: {
        subscribe: () => () => undefined,
        getAgent: () => ({ lifecycle: "idle" }),
        getLastAssistantMessage: async () => null,
        hasInFlightRun: () => false,
        tryRunOutOfBand: async () => false,
        reloadAgentSession: async () => undefined,
        reloadStalePluginSession: async () => undefined,
        clearAgentAttention: async () => undefined,
        streamAgent,
      } as unknown as AgentManager,
      agentStorage: { get: async () => null } as unknown as AgentStorage,
      createAgent: vi.fn(async () => ({
        snapshot: { id: "agent-root-only" },
      })) as unknown as BoundCreateAgentCommand,
      assistantStore: { initialize: async () => {}, get: () => null } as unknown as AssistantStore,
      teamStore: { initialize: async () => {}, get: () => null } as unknown as TeamStore,
      userOAuthService: {
        getStatus: () => ({ authorized: true, appId: "cli_receiving", openId: "ou_target" }),
        getValidUserAccessToken: async () => "user-token",
      } as unknown as LarkUserOAuthService,
    });
    await service.handleIncomingEvent(bot.id, {
      ...event,
      threadId: null,
      parentMessageId: null,
      quotedMessageId: null,
      mentions: [
        {
          key: "@_user_1",
          name: "Target",
          openId: "ou_target",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS * 1000);
    for (let i = 0; i < 100; i++) {
      if (service.getCurrentLarkInvocationContext("agent-root-only")) break;
      await new Promise<void>((resolve) => realSetTimeout(resolve, 10));
    }
    const context = service.getCurrentLarkInvocationContext("agent-root-only");
    expect(context).toMatchObject({
      historyScope: "topic",
      threadId: null,
      rootMessageId: "om_root",
    });
    expect(listChatMessages).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_receiving" }),
      event.chatId,
      { pageSize: 100, sortType: "ByCreateTimeDesc", endTime: 2 },
    );
    expect(adapter.listThreadMessages).not.toHaveBeenCalled();
    expect(adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(adapter.replyInThread).not.toHaveBeenCalled();
    const prompt = streamAgent.mock.calls[0]?.[1] ?? "";
    expect(prompt).toContain(
      availability === "available" ? "om_root evidence" : "topic_history_unavailable",
    );
    expect(prompt).not.toContain("om_other_root evidence");
    expect(prompt).not.toContain("sensitive failure");
  },
);

test("public incoming-message entry injects invocation identity and reports history/quote failures", async () => {
  const logger = pino({ level: "silent" });
  const store = await LarkChannelStore.open({ paseoHome: home, logger });
  const bot = await store.configure({
    appId: "cli_receiving",
    appSecret: "never-in-prompt",
    target: {
      kind: "workspace",
      provider: "claude",
      model: null,
      cwd: home,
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
  await store.approvePairing(bot.id, pairing.code, new Date().toISOString());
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
  const adapter = {
    testConnection: vi.fn(async () => ({ appId: "cli_receiving", openId: "ou_bot" })),
    listChatBots: vi.fn(async () => []),
    getMessage: vi.fn(async () => {
      throw new Error("secret-containing transport failure");
    }),
    listThreadMessages: vi.fn(async () => {
      throw new Error("history unavailable");
    }),
    replyInThread: vi.fn(async () => ({ threadId: "omt_topic", messageId: "om_ack" })),
  } as unknown as LarkChannelClientAdapter;
  const service = await LarkChannelService.open({
    agentMessages: createAgentMessageDeliveryStub(),
    store,
    adapter,
    logger,
    host: { emitStatusChanged() {} },
    agentManager: {
      subscribe: () => () => undefined,
      getAgent: () => ({ lifecycle: "idle" }),
      getLastAssistantMessage: async () => null,
      hasInFlightRun: () => false,
      tryRunOutOfBand: async () => false,
      reloadAgentSession: async () => undefined,
      reloadStalePluginSession: async () => undefined,
      clearAgentAttention: async () => undefined,
      streamAgent,
    } as unknown as AgentManager,
    agentStorage: { get: async () => null } as unknown as AgentStorage,
    createAgent: vi.fn(async () => ({
      snapshot: { id: "agent-one" },
    })) as unknown as BoundCreateAgentCommand,
    assistantStore: { initialize: async () => {}, get: () => null } as unknown as AssistantStore,
    teamStore: { initialize: async () => {}, get: () => null } as unknown as TeamStore,
  });
  await service.handleIncomingEvent(bot.id, event);
  const prompt = streamAgent.mock.calls[0]?.[1] as string | undefined;
  expect(prompt).toContain("<lark_invocation_context>");
  expect(prompt).toContain(bot.id);
  expect(prompt).toContain("cli_receiving");
  expect(prompt).toContain("paseo lark history");
  expect(prompt).toContain("thread_history_unavailable");
  expect(prompt).toContain("quoted_message_unavailable");
  expect(prompt).not.toContain("never-in-prompt");
  expect(prompt).not.toContain("secret-containing");
  expect(adapter.listThreadMessages).toHaveBeenCalledWith(
    expect.objectContaining({ appId: "cli_receiving" }),
    "omt_topic",
    { pageSize: 100, sortType: "ByCreateTimeDesc" },
  );
  const firstContext = service.getCurrentLarkInvocationContext("agent-one")!;
  expect(streamAgent.mock.calls[0]?.[2]).toMatchObject({
    invocationAttribution: {
      source: "lark",
      invocationId: firstContext.invocationId,
      botId: bot.id,
      chatId: event.chatId,
      threadId: event.threadId,
      messageId: event.messageId,
    },
  });
  await service.handleIncomingEvent(bot.id, {
    ...event,
    eventId: "evt_next",
    messageId: "om_next",
    createTime: 3000,
  });
  const nextContext = service.getCurrentLarkInvocationContext("agent-one")!;
  expect(nextContext.invocationId).not.toBe(firstContext.invocationId);
  expect(streamAgent.mock.calls[0]?.[2]).toMatchObject({
    invocationAttribution: { invocationId: firstContext.invocationId, messageId: "om_current" },
  });
  expect(streamAgent.mock.calls[1]?.[2]).toMatchObject({
    invocationAttribution: { invocationId: nextContext.invocationId, messageId: "om_next" },
  });
  expect(
    (
      await readLarkInvocationContext({
        paseoHome: home,
        invocationId: firstContext.invocationId,
        agentId: "agent-one",
        agentIdentityCredential: await issueAgentLocalIdentityCredential(home, "agent-one"),
      })
    ).messageId,
  ).toBe("om_current");
});
