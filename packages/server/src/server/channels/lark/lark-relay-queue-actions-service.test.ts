import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, test, vi } from "vitest";
import {
  AgentManager,
  type AgentManagerEvent,
  type ManagedAgent,
} from "../../agent/agent-manager.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import { AgentRunState, type ForegroundPromptStart } from "../../agent/agent-run-state.js";
import { createAgentMessageDeliveryStub } from "../../test-utils/session-stubs.js";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import type { AssistantStore } from "../../assistants/assistant-store.js";
import type { TeamStore } from "../../team/team-store.js";
import type {
  AgentClient,
  AgentSession,
  AgentStreamEvent,
  AgentPermissionRequest,
  AgentRunOptions,
} from "../../agent/agent-sdk-types.js";
import { defaultTurnGitChangeCapture } from "../../agent/turn-git-change-snapshot.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { LarkMessageDeletedEvent, LarkSendMessageInput } from "./lark-transport-types.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import { LarkChannelSession } from "./lark-channel-session.js";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import {
  LarkInvocationContextStore,
  type LarkInvocationContext,
} from "./lark-invocation-context.js";
import type { LarkChannelTransport } from "./lark-channel-transport.js";
import * as privateFiles from "../../private-files.js";
import type { SessionOutboundMessage, LarkRelayQueueAction } from "@getpaseo/protocol/messages";

const cleanups: Array<() => Promise<void>> = [];
const AGENT_ID = "00000000-0000-4000-8000-000000000001";
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function harness(
  harnessOptions: { withSubstituteTask?: boolean; realManager?: boolean } = {},
) {
  const home = await mkdtemp(path.join(tmpdir(), "lark-queue-actions-"));
  const logger = pino({ level: "silent" });
  const store = await LarkChannelStore.open({ paseoHome: home, logger });
  const bot = await store.configure({
    appId: "cli_test",
    appSecret: "never-expose",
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
  await store.recordThreadConversation(bot.id, {
    agentId: AGENT_ID,
    chatId: "oc_chat",
    threadId: "omt_thread",
    rootMessageId: "om_root",
    userId: user.id,
    title: "Original",
    now: new Date().toISOString(),
  });
  await store.recordThreadConversation(bot.id, {
    agentId: AGENT_ID,
    chatId: "oc_other",
    threadId: "omt_other",
    rootMessageId: "om_other_root",
    userId: user.id,
    title: "Other",
    now: new Date().toISOString(),
  });
  const agent = {
    id: AGENT_ID,
    provider: "claude",
    cwd: home,
    lifecycle: "idle",
    config: { provider: "claude", cwd: home },
    activeForegroundTurnId: null,
    waitState: null,
    pendingPermissions: new Set(),
  } as ManagedAgent;
  let busy = false;
  let answer = "answer";
  const subscriptions: Array<(event: AgentManagerEvent) => void> = [];
  const prompts: Array<{ prompt: string; options: AgentRunOptions | undefined }> = [];
  const emit = async (event: AgentManagerEvent) => {
    for (const callback of subscriptions) await callback(event);
  };
  let turn = 0;
  let started = Promise.resolve();
  const permissions: AgentPermissionRequest[] = [];
  const streamAgent = vi.fn(
    (id: string, prompt: string, options?: AgentRunOptions, start?: ForegroundPromptStart) => {
      prompts.push({ prompt, options });
      busy = true;
      agent.lifecycle = "running";
      agent.activeForegroundTurnId = `turn-${++turn}`;
      if (start) {
        const runs = new AgentRunState();
        const run = runs.createPendingRun(id);
        start.bind(run);
        runs.settleForegroundStart(run, {
          status: "started",
          turnId: agent.activeForegroundTurnId,
        });
      }
      const running = { ...agent };
      started = emit({
        type: "agent_stream",
        agentId: id,
        event: {
          type: "turn_started",
          provider: "claude",
          turnId: agent.activeForegroundTurnId,
        },
      }).then(async () => emit({ type: "agent_state", agent: running }));
      return (async function* () {
        await started;
        yield {
          type: "turn_started" as const,
          provider: "claude" as const,
          turnId: running.activeForegroundTurnId!,
        };
      })();
    },
  );
  const steer = vi.fn(
    async (
      _id: string,
      prompt: string,
      options?: AgentRunOptions,
    ): ReturnType<AgentManager["steerOrReplaceActiveTurn"]> => {
      prompts.push({ prompt, options });
      return { status: "steered" as const };
    },
  );
  let manager = {
    getAgent: () => agent,
    getLastAssistantMessage: async () => answer,
    getPendingPermissions: () => permissions,
    hasInFlightRun: () => busy,
    tryRunOutOfBand: async () => false,
    reloadAgentSession: async () => undefined,
    reloadStalePluginSession: async () => undefined,
    streamAgent,
    steerOrReplaceActiveTurn: steer,
    subscribe: (callback: (event: AgentManagerEvent) => void) => {
      subscriptions.push(callback);
      return () => {};
    },
  } as unknown as AgentManager;
  const providerSubscribers = new Set<(event: AgentStreamEvent) => void>();
  const capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: false,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  };
  const providerSession: AgentSession = {
    provider: "claude",
    id: "provider-session",
    capabilities,
    run: async () => ({ sessionId: "provider-session", finalText: "", timeline: [] }),
    startTurn: vi.fn(async () => ({ turnId: `turn-${++turn}` })),
    steerActiveTurn: vi.fn(async () => ({ status: "unavailable" as const })),
    subscribe: (callback) => {
      providerSubscribers.add(callback);
      return () => {
        providerSubscribers.delete(callback);
      };
    },
    streamHistory: async function* () {},
    getRuntimeInfo: async () => ({ provider: "claude", sessionId: "provider-session" }),
    getAvailableModes: async () => [],
    getCurrentMode: async () => null,
    setMode: async () => {},
    getPendingPermissions: () => [],
    respondToPermission: async () => {},
    describePersistence: () => null,
    interrupt: vi.fn(async () => {
      const turnId = manager.getAgent(AGENT_ID)?.activeForegroundTurnId;
      if (turnId)
        for (const callback of providerSubscribers)
          callback({ type: "turn_canceled", provider: "claude", turnId });
    }),
    close: vi.fn(async () => {}),
  };
  const providerClient: AgentClient = {
    provider: "claude",
    capabilities,
    isAvailable: async () => true,
    createSession: vi.fn(async () => ({ ...providerSession })),
    resumeSession: vi.fn(async () => ({ ...providerSession })),
    fetchCatalog: async () => ({ models: [], modes: [] }),
  };
  if (harnessOptions.realManager) {
    manager = new AgentManager({
      clients: { claude: providerClient },
      logger,
      turnGitChangeCapture: {
        ...defaultTurnGitChangeCapture,
        captureBaseline: async () => ({ repositories: [] }),
      },
    });
    await manager.createAgent({ provider: "claude", cwd: home }, AGENT_ID, {});
  }
  const sent: LarkSendMessageInput[] = [];
  const finalized: string[] = [];
  const streamed: string[] = [];
  let recall: ((event: LarkMessageDeletedEvent) => Promise<void>) | undefined;
  const adapter = {
    startEvents: async (
      _config: unknown,
      _handler: unknown,
      handlers: Parameters<LarkChannelClientAdapter["startEvents"]>[2],
    ) => {
      recall = handlers?.onMessageDeleted;
      return { close: () => {} };
    },
    testConnection: async () => ({ appId: "cli_test", openId: "ou_bot" }),
    listChatBots: async () => [],
    listThreadMessages: async () => [],
    getMessage: async (_config: unknown, id: string) => ({
      message_id: id,
      chat_id: "oc_chat",
      create_time: String(Date.now()),
      sender_name: "User",
      body: { content: JSON.stringify({ text: id }) },
    }),
    sendMessage: async (_config: unknown, input: LarkSendMessageInput) => {
      sent.push(input);
      return { messageId: `delivered-${sent.length}`, threadId: "omt_thread" };
    },
    createCard: async () => `card-${sent.length}`,
    patchCard: async () => {},
    streamCardContent: async (_config: unknown, _id: string, text: string) => {
      streamed.push(text);
    },
    finalizeCard: async (
      _config: unknown,
      _id: string,
      _sequence: number,
      _uuid: string,
      text: string,
    ) => {
      finalized.push(text);
    },
    deleteMessage: async () => {},
  } as unknown as LarkChannelClientAdapter;
  const statuses = vi.fn();
  const service = await LarkChannelService.open({
    agentMessages: createAgentMessageDeliveryStub(),
    store,
    adapter,
    logger,
    host: { emitStatusChanged: statuses },
    agentManager: manager,
    agentStorage: {
      get: async (id: string) =>
        id === AGENT_ID
          ? {
              id,
              provider: "claude",
              cwd: home,
              workspaceId: null,
              config: { provider: "claude", cwd: home },
              labels: {
                "lark.botId": bot.id,
                "paseo.lark.botId": bot.id,
                "paseo.lark.appId": "cli_test",
              },
            }
          : null,
    } as unknown as AgentStorage,
    createAgent: (() => {
      throw new Error("unexpected create");
    }) as unknown as BoundCreateAgentCommand,
    assistantStore: { initialize: async () => {}, get: () => null } as unknown as AssistantStore,
    teamStore: { initialize: async () => {}, get: () => null } as unknown as TeamStore,
    userOAuthService: {
      getStatus: (appId: string) =>
        appId === "cli_test"
          ? { authorized: true, openId: "ou_user", displayName: "User", email: null }
          : null,
    } as unknown as Parameters<typeof LarkChannelService.open>[0]["userOAuthService"],
  });
  let task: Awaited<ReturnType<LarkSubstituteTaskStore["enqueue"]>> | null = null;
  if (harnessOptions.withSubstituteTask) {
    const scan = {
      enabled: false,
      intervalMinutes: 30,
      lookbackMinutes: 60,
      excludeRecentMinutes: 10,
    };
    const mode = await service.createSubstituteMode({
      name: "Mode",
      botId: bot.id,
      enabled: true,
      target: {
        kind: "workspace",
        provider: "claude",
        cwd: home,
        model: null,
        modeId: null,
        thinkingOptionId: null,
        workspaceId: null,
      },
      disclosure: { enabled: true, prompt: "" },
      customPrompt: "",
      delaySeconds: 0,
      privateScan: scan,
      groupScan: scan,
      activeTimeRanges: [],
      audienceAllowRuleGroups: [
        {
          id: "allow",
          conversationRules: [
            { id: "chat", type: "group", chatId: "oc_chat", groupId: null, name: null },
          ],
          userRules: [
            { id: "user", type: "user_open_id", openId: "ou_user", name: null, email: null },
          ],
        },
      ],
    });
    task = await (
      service as unknown as { substituteTaskStore: LarkSubstituteTaskStore }
    ).substituteTaskStore.enqueue(
      {
        modeId: mode.id,
        modeName: mode.name,
        botId: bot.id,
        source: "group_listener",
        chatId: "oc_chat",
        chatName: "Chat",
        messageId: "om_b",
        senderOpenId: "ou_user",
        senderName: "User",
        content: "Question b",
        scheduledAt: null,
      },
      new Date().toISOString(),
    );
  }
  const responses: SessionOutboundMessage[] = [];
  const session = new LarkChannelSession({
    service,
    logger,
    host: {
      emit: (message: SessionOutboundMessage) => {
        responses.push(message);
      },
    },
  });
  const event = (id: string): NormalizedLarkMessageEvent => ({
    eventId: `evt_${id}`,
    messageId: `om_${id}`,
    chatId: "oc_chat",
    chatType: "group",
    threadId: "omt_thread",
    rootMessageId: "om_root",
    parentMessageId: null,
    quotedMessageId: null,
    openId: "ou_user",
    unionId: null,
    displayName: "User",
    topicName: `Question ${id}`,
    text: `Question ${id}`,
    createTime: Date.now(),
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
  const mutate = async (action: LarkRelayQueueAction) => {
    await session.handleRequest({
      type: "channel.lark.queue.mutate.request",
      requestId: "request",
      agentId: AGENT_ID,
      action,
    });
    const response = responses.pop();
    if (response?.type !== "channel.lark.queue.mutate.response")
      throw new Error("Missing queue response");
    return response.payload;
  };
  const finish = async (text: string) => {
    await started;
    answer = text;
    busy = false;
    agent.lifecycle = "idle";
    agent.activeForegroundTurnId = null;
    await emit({ type: "agent_state", agent: { ...agent } });
  };
  cleanups.push(async () => {
    await service.stop();
    if (harnessOptions.realManager) await manager.closeAgent(AGENT_ID);
    await rm(home, { recursive: true, force: true });
  });
  return {
    home,
    service,
    mutate,
    bot,
    prompts,
    steer,
    sent,
    answers: () =>
      sent
        .filter((message) => message.msgType === "text")
        .map((message) => {
          const payload = JSON.parse(message.content) as { text?: string };
          return (payload.text ?? "").replace(/^(?:<at\b[^>]*><\/at>\s*)+/u, "");
        }),
    finalized,
    streamed,
    emit,
    statuses,
    finish,
    streamAgent,
    manager,
    providerSession,
    providerClient,
    adapter,
    providerEmit: (streamEvent: AgentStreamEvent) => {
      for (const callback of providerSubscribers) callback(streamEvent);
    },
    requestPermission: async () => {
      permissions.push({
        id: "permission-1",
        provider: "claude",
        kind: "tool",
        name: "Run command",
      });
      await emit({ type: "agent_state", agent: { ...agent } });
    },
    recall: async (id: string) => {
      if (!recall) throw new Error("Missing recall subscription");
      await recall({ appId: "cli_test", chatId: "oc_chat", messageId: `om_${id}` });
    },
    snapshot: () => ({ ...agent }),
    persistedTasks: () =>
      JSON.parse(readFileSync(path.join(home, "channels", "lark-substitute-tasks.json"), "utf8"))
        .tasks as ReturnType<LarkSubstituteTaskStore["list"]>,
    receive: async (id: string) => {
      const base = event(id);
      const incoming =
        id === "b" && task
          ? {
              ...base,
              mentions: [
                ...base.mentions,
                {
                  key: "@_user_2",
                  name: "User",
                  openId: "ou_user",
                  userId: null,
                  appId: null,
                  idType: "open_id" as const,
                },
              ],
            }
          : base;
      return await service.handleIncomingEvent(
        bot.id,
        incoming,
        id === "b" && task ? { substituteTaskId: task.id } : {},
      );
    },
    receiveOther: async (id: string) =>
      service.handleIncomingEvent(bot.id, {
        ...event(id),
        chatId: "oc_other",
        threadId: "omt_other",
        rootMessageId: "om_other_root",
      }),
    target: (id: string) => ({ botId: bot.id, messageId: `om_${id}` }),
    timeline: async (text: string, turnId = agent.activeForegroundTurnId!) =>
      emit({
        type: "agent_stream",
        agentId: AGENT_ID,
        event: {
          type: "timeline",
          provider: "claude",
          turnId,
          item: { type: "assistant_message", text },
        },
      }),
  };
}

test.each([
  ["bound-context-write", "b"],
  ["bound-context-write", "c"],
  ["generated-skill-write", "b"],
  ["generated-skill-write", "c"],
  ["transport-stage-throw", "b"],
  ["transport-stage-null", "b"],
] as const)(
  "real manager preserves A after %s during selected %s setup and resumes FIFO once",
  async (failure, selected) => {
    const h = await harness({ realManager: true });
    await h.receive("a");
    h.providerEmit({
      type: "timeline",
      provider: "claude",
      turnId: "turn-1",
      item: { type: "assistant_message", text: "Final answer A" },
    });
    await vi.waitFor(async () =>
      expect(await h.manager.getLastAssistantMessage(AGENT_ID)).toBe("Final answer A"),
    );
    await h.receive("b");
    await h.receive("c");
    const previous = h.service.getCurrentLarkInvocationContext(AGENT_ID)!;
    const previousFile = path.join(
      h.home,
      "channels",
      "lark-invocations",
      `${previous.invocationId}.json`,
    );
    const previousBytes = readFileSync(previousFile);
    const queued = (await h.service.getStatus()).queuedMessages;
    const internals = h.service as unknown as {
      pendingRelays: Map<string, unknown>;
      transport: {
        stage: LarkChannelTransport["stage"];
        invocations: Map<string, unknown>;
      };
    };
    const previousRelay = internals.pendingRelays.get(AGENT_ID);
    const previousTransport = internals.transport.invocations.get(AGENT_ID);
    const bind = vi.spyOn(LarkInvocationContextStore.prototype, "bind");
    const stage = vi.spyOn(internals.transport, "stage");
    const writeAtomic = privateFiles.writePrivateFileAtomic;
    let failed = false;
    let contextAtFailure: LarkInvocationContext | null = null;
    let recordAtFailure: LarkInvocationContext | null = null;
    const write = vi
      .spyOn(privateFiles, "writePrivateFileAtomic")
      .mockImplementation(async (file, data) => {
        const boundWrite =
          file.startsWith(path.join(h.home, "channels", "lark-invocations")) &&
          typeof data === "string" &&
          JSON.parse(data).agentId === AGENT_ID;
        const skillWrite =
          file ===
          path.join(
            h.home,
            "channels",
            "generated-skills",
            "lark-conversation-history",
            "SKILL.md",
          );
        if (
          !failed &&
          ((failure === "bound-context-write" && boundWrite) ||
            (failure === "generated-skill-write" && skillWrite))
        ) {
          failed = true;
          contextAtFailure = h.service.getCurrentLarkInvocationContext(AGENT_ID);
          const candidate = bind.mock.calls[0][0];
          recordAtFailure = JSON.parse(
            readFileSync(
              path.join(h.home, "channels", "lark-invocations", `${candidate.invocationId}.json`),
              "utf8",
            ),
          );
          throw new Error("Injected binding write failure");
        }
        return await writeAtomic(file, data);
      });
    if (failure === "transport-stage-throw")
      stage.mockImplementationOnce(() => {
        throw new Error("Lark active invocation limit reached");
      });
    if (failure === "transport-stage-null") stage.mockReturnValueOnce(null);
    try {
      expect((await h.mutate({ type: "steer", ...h.target(selected) })).error).toBe(
        failure === "transport-stage-null"
          ? "Lark source is no longer available"
          : "Unable to dispatch queued Lark message",
      );
      expect(bind).toHaveBeenCalledTimes(1);
      const candidate = bind.mock.calls[0][0];
      expect(candidate).toMatchObject({ messageId: `om_${selected}`, agentId: null });
      if (failure === "bound-context-write" || failure === "generated-skill-write") {
        expect(failed).toBe(true);
        expect(stage).not.toHaveBeenCalled();
        expect(recordAtFailure).toMatchObject({
          invocationId: candidate.invocationId,
          agentId: null,
        });
        expect(contextAtFailure).toBe(previous);
      } else expect(stage).toHaveBeenCalledTimes(1);
      expect(h.providerSession.steerActiveTurn).not.toHaveBeenCalled();
      expect(h.providerSession.startTurn).toHaveBeenCalledTimes(1);
      expect(h.providerSession.interrupt).not.toHaveBeenCalled();
      expect(h.providerSession.close).not.toHaveBeenCalled();
      expect((await h.service.getStatus()).queuedMessages).toEqual(queued);
      expect(h.service.getCurrentLarkInvocationContext(AGENT_ID)).toBe(previous);
      expect(readFileSync(previousFile)).toEqual(previousBytes);
      expect(internals.pendingRelays.get(AGENT_ID)).toBe(previousRelay);
      expect(internals.transport.invocations.get(AGENT_ID)).toBe(previousTransport);
      expect(h.manager.getAgent(AGENT_ID)?.activeForegroundTurnId).toBe("turn-1");
      expect(h.answers()).toEqual([]);
    } finally {
      write.mockRestore();
      stage.mockRestore();
      bind.mockRestore();
    }
    h.providerEmit({ type: "turn_completed", provider: "claude", turnId: "turn-1" });
    await vi.waitFor(() => expect(h.answers()).toEqual(["Final answer A"]));
    await vi.waitFor(() => expect(h.providerSession.startTurn).toHaveBeenCalledTimes(2));
    await vi.waitFor(async () =>
      expect((await h.service.getStatus()).queuedMessages?.map((row) => row.messageId)).toEqual([
        "om_c",
      ]),
    );
    expect(
      vi.mocked(h.providerSession.startTurn).mock.calls[1][1]?.invocationAttribution,
    ).toMatchObject({ messageId: "om_b" });
    h.providerEmit({ type: "turn_completed", provider: "claude", turnId: "turn-1" });
    await h.manager.setTitle(AGENT_ID, "No duplicate A delivery");
    expect(h.answers()).toEqual(["Final answer A"]);
    expect(h.providerSession.startTurn).toHaveBeenCalledTimes(2);
    h.providerEmit({ type: "turn_completed", provider: "claude", turnId: "turn-2" });
    await vi.waitFor(() => expect(h.providerSession.startTurn).toHaveBeenCalledTimes(3));
    await vi.waitFor(async () => expect((await h.service.getStatus()).queuedMessages).toEqual([]));
    expect(
      vi.mocked(h.providerSession.startTurn).mock.calls[2][1]?.invocationAttribution,
    ).toMatchObject({ messageId: "om_c" });
    expect(h.answers()).toEqual(["Final answer A"]);
  },
);

test("real manager failure state cannot finalize staged B or automatically retry its retained row", async () => {
  const h = await harness({ realManager: true, withSubstituteTask: true });
  await h.receive("a");
  await h.receive("b");
  const previous = h.service.getCurrentLarkInvocationContext(AGENT_ID);
  const taskBeforeAdmission = h.persistedTasks()[0];
  vi.mocked(h.providerSession.startTurn)
    .mockRejectedValueOnce(new Error("B admission failed"))
    .mockImplementation(() => new Promise(() => {}));
  const response = await h.mutate({ type: "steer", ...h.target("b") });
  expect(response.error).toBe("Unable to dispatch queued Lark message");
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect((await h.service.getStatus()).queuedMessages?.map((row) => row.messageId)).toEqual([
    "om_b",
  ]);
  expect(h.service.getCurrentLarkInvocationContext(AGENT_ID)).toEqual(previous);
  expect(h.providerSession.startTurn).toHaveBeenCalledTimes(2);
  expect(h.sent).toEqual([]);
  expect(h.persistedTasks()[0]).toEqual(taskBeforeAdmission);
});

test("real manager slow preiterator steer fits the dispatch budget and fences an acknowledgement after expiry", async () => {
  const h = await harness({ realManager: true });
  await h.receive("a");
  await h.receive("b");
  let acknowledge!: () => void;
  vi.mocked(h.providerSession.steerActiveTurn!).mockImplementation(
    () =>
      new Promise((resolve) => {
        acknowledge = () => resolve({ status: "accepted" });
      }),
  );
  vi.useFakeTimers();
  const mutation = h.mutate({ type: "steer", ...h.target("b") });
  let settled = false;
  void mutation.then(() => {
    settled = true;
    return undefined;
  });
  await vi.waitFor(() => expect(acknowledge).toBeTypeOf("function"));
  await vi.advanceTimersByTimeAsync(70_000);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(90_000);
  expect(settled).toBe(true);
  expect((await mutation).error).toBe("Unable to dispatch queued Lark message");
  acknowledge();
  await vi.advanceTimersByTimeAsync(5_000);
  expect((await h.service.getStatus()).queuedMessages?.map((row) => row.messageId)).toEqual([
    "om_b",
  ]);
  expect(h.providerSession.interrupt).toHaveBeenCalled();
  expect(h.providerSession.close).toHaveBeenCalled();
});

test("real manager serialized mutations share receipt-based deadlines instead of refreshing them after waiting", async () => {
  const h = await harness({ realManager: true });
  await h.receive("a");
  await h.receive("b");
  await h.receive("c");
  const acknowledgements: Array<() => void> = [];
  vi.mocked(h.providerSession.steerActiveTurn!).mockImplementation(
    () =>
      new Promise((resolve) => {
        acknowledgements.push(() => resolve({ status: "accepted" }));
      }),
  );
  vi.useFakeTimers();
  const first = h.mutate({ type: "steer", ...h.target("b") });
  await vi.waitFor(() => expect(acknowledgements).toHaveLength(1));
  const second = h.mutate({ type: "steer", ...h.target("c") });
  let secondSettled = false;
  void second.then(() => {
    secondSettled = true;
    return undefined;
  });
  await vi.advanceTimersByTimeAsync(120_000);
  acknowledgements[0]();
  await vi.waitFor(() => expect(acknowledgements).toHaveLength(2));
  expect((await first).error).toBeNull();
  await vi.advanceTimersByTimeAsync(40_000);
  expect(secondSettled).toBe(true);
  expect((await second).error).toBe("Unable to dispatch queued Lark message");
  acknowledgements[1]();
  await vi.advanceTimersByTimeAsync(5_000);
  expect((await h.service.getStatus()).queuedMessages?.map((row) => row.messageId)).toEqual([
    "om_c",
  ]);
});

test("real manager expires a queued mutation before its serialized body can remove a row", async () => {
  const h = await harness({ realManager: true });
  await h.receive("a");
  await h.receive("b");
  await h.receive("c");
  vi.mocked(h.providerSession.steerActiveTurn!).mockImplementation(() => new Promise(() => {}));
  vi.useFakeTimers();
  const first = h.mutate({ type: "steer", ...h.target("b") });
  const queued = h.mutate({ type: "remove", ...h.target("c") });
  await vi.waitFor(() => expect(h.providerSession.steerActiveTurn).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(160_000);
  expect((await first).error).toBe("Unable to dispatch queued Lark message");
  expect((await queued).error).toBe("Unable to dispatch queued Lark message");
  expect((await h.service.getStatus()).queuedMessages?.map((row) => row.messageId)).toEqual([
    "om_b",
    "om_c",
  ]);
  expect(h.providerSession.steerActiveTurn).toHaveBeenCalledTimes(1);
});

test("real manager accepts a 70 second same-turn steer within the total budget", async () => {
  const h = await harness({ realManager: true });
  await h.receive("a");
  await h.receive("b");
  let accept!: () => void;
  vi.mocked(h.providerSession.steerActiveTurn!).mockImplementation(
    () =>
      new Promise((resolve) => {
        accept = () => resolve({ status: "accepted" });
      }),
  );
  vi.useFakeTimers();
  const mutation = h.mutate({ type: "steer", ...h.target("b") });
  await vi.waitFor(() => expect(accept).toBeTypeOf("function"));
  await vi.advanceTimersByTimeAsync(70_000);
  accept();
  await vi.advanceTimersByTimeAsync(0);
  expect((await mutation).error).toBeNull();
  expect((await h.service.getStatus()).queuedMessages).toEqual([]);
  expect(h.manager.getAgent(AGENT_ID)?.activeForegroundTurnId).toBe("turn-1");
  await vi.advanceTimersByTimeAsync(160_000);
  expect(h.providerSession.interrupt).not.toHaveBeenCalled();
});

test("real manager genuine A completion resumes B after rejected same-turn steer", async () => {
  const h = await harness({ realManager: true });
  await h.receive("a");
  await h.receive("b");
  vi.mocked(h.providerSession.steerActiveTurn!).mockRejectedValueOnce(new Error("steer rejected"));
  expect((await h.mutate({ type: "steer", ...h.target("b") })).error).toBe(
    "Unable to dispatch queued Lark message",
  );
  expect(h.providerSession.startTurn).toHaveBeenCalledTimes(1);
  h.providerEmit({ type: "turn_completed", provider: "claude", turnId: "turn-1" });
  await vi.waitFor(() => expect(h.providerSession.startTurn).toHaveBeenCalledTimes(2));
  await vi.waitFor(async () => expect((await h.service.getStatus()).queuedMessages).toEqual([]));
});

test.each(["b", "c"])(
  "real manager completes A during deferred unavailable steer of %s and resumes FIFO once",
  async (selected) => {
    const h = await harness({ realManager: true });
    await h.receive("a");
    h.providerEmit({
      type: "timeline",
      provider: "claude",
      turnId: "turn-1",
      item: { type: "assistant_message", text: "Final answer A" },
    });
    await vi.waitFor(async () =>
      expect(await h.manager.getLastAssistantMessage(AGENT_ID)).toBe("Final answer A"),
    );
    await h.receive("b");
    await h.receive("c");
    let unavailable!: () => void;
    vi.mocked(h.providerSession.steerActiveTurn!).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          unavailable = () => resolve({ status: "unavailable" });
        }),
    );
    const mutation = h.mutate({ type: "steer", ...h.target(selected) });
    await vi.waitFor(() => expect(unavailable).toBeTypeOf("function"));
    h.providerEmit({ type: "turn_completed", provider: "claude", turnId: "turn-1" });
    expect(h.answers()).toEqual([]);
    expect(h.providerSession.startTurn).toHaveBeenCalledTimes(1);
    unavailable();
    expect((await mutation).error).toBe("Unable to dispatch queued Lark message");
    await vi.waitFor(() => expect(h.answers()).toEqual(["Final answer A"]));
    await vi.waitFor(() => expect(h.providerSession.startTurn).toHaveBeenCalledTimes(2));
    await vi.waitFor(async () =>
      expect((await h.service.getStatus()).queuedMessages?.map((row) => row.messageId)).toEqual([
        "om_c",
      ]),
    );
    expect(
      vi.mocked(h.providerSession.startTurn).mock.calls[1][1]?.invocationAttribution,
    ).toMatchObject({ messageId: "om_b" });
    expect(h.manager.getAgent(AGENT_ID)?.activeForegroundTurnId).toBe("turn-2");
    h.providerEmit({ type: "turn_completed", provider: "claude", turnId: "turn-1" });
    await h.manager.setTitle(AGENT_ID, "No duplicate completion");
    expect(h.answers()).toEqual(["Final answer A"]);
    expect(h.providerSession.startTurn).toHaveBeenCalledTimes(2);
    h.providerEmit({ type: "turn_completed", provider: "claude", turnId: "turn-2" });
    await vi.waitFor(() => expect(h.providerSession.startTurn).toHaveBeenCalledTimes(3));
    expect(
      vi.mocked(h.providerSession.startTurn).mock.calls[2][1]?.invocationAttribution,
    ).toMatchObject({ messageId: "om_c" });
  },
);

test.each([
  ["b", "turn_canceled"],
  ["c", "turn_canceled"],
  ["b", "turn_completed"],
  ["c", "turn_completed"],
  ["b", "active"],
  ["c", "active"],
] as const)(
  "real manager replays deferred activity then %s steer rejection with %s without confusing cancellation and completion",
  async (selected, terminal) => {
    const h = await harness({ realManager: true });
    await h.receive("a");
    await h.receive("b");
    await h.receive("c");
    const previous = h.service.getCurrentLarkInvocationContext(AGENT_ID);
    const queued = (await h.service.getStatus()).queuedMessages;
    let unavailable!: () => void;
    vi.mocked(h.providerSession.steerActiveTurn!).mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          unavailable =
            terminal === "active"
              ? () => reject(new Error("Active predecessor steer rejected"))
              : () => resolve({ status: "unavailable" });
        }),
    );
    const mutation = h.mutate({ type: "steer", ...h.target(selected) });
    await vi.waitFor(() => expect(unavailable).toBeTypeOf("function"));
    h.providerEmit({
      type: "timeline",
      provider: "claude",
      turnId: "turn-1",
      item: { type: "assistant_message", text: "Answer A during admission" },
    });
    h.providerEmit({
      type: "usage_updated",
      provider: "claude",
      turnId: "turn-1",
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    if (terminal !== "active")
      h.providerEmit({ type: terminal, provider: "claude", turnId: "turn-1" });
    expect(h.answers()).toEqual([]);
    unavailable();
    expect((await mutation).error).toBe("Unable to dispatch queued Lark message");
    if (terminal !== "turn_canceled") {
      if (terminal === "active") {
        expect(h.answers()).toEqual([]);
        expect(h.providerSession.startTurn).toHaveBeenCalledTimes(1);
        expect(h.service.getCurrentLarkInvocationContext(AGENT_ID)).toEqual(previous);
        expect((await h.service.getStatus()).queuedMessages).toEqual(queued);
        h.providerEmit({ type: "turn_completed", provider: "claude", turnId: "turn-1" });
      }
      await vi.waitFor(() => expect(h.answers()).toEqual(["Answer A during admission"]));
      await vi.waitFor(() => expect(h.providerSession.startTurn).toHaveBeenCalledTimes(2));
      expect(
        vi.mocked(h.providerSession.startTurn).mock.calls[1][1]?.invocationAttribution,
      ).toMatchObject({ messageId: "om_b" });
      h.providerEmit({ type: "turn_completed", provider: "claude", turnId: "turn-1" });
      await h.manager.setTitle(AGENT_ID, "Refresh after duplicate completion");
      expect(h.answers()).toEqual(["Answer A during admission"]);
      expect(h.providerSession.startTurn).toHaveBeenCalledTimes(2);
      h.providerEmit({ type: "turn_completed", provider: "claude", turnId: "turn-2" });
      await vi.waitFor(() => expect(h.providerSession.startTurn).toHaveBeenCalledTimes(3));
      expect(
        vi.mocked(h.providerSession.startTurn).mock.calls[2][1]?.invocationAttribution,
      ).toMatchObject({ messageId: "om_c" });
    } else {
      await h.manager.setTitle(AGENT_ID, "Unrelated idle refresh after cancellation");
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(h.answers()).toEqual([]);
      expect(h.providerSession.startTurn).toHaveBeenCalledTimes(1);
      expect(h.providerSession.steerActiveTurn).toHaveBeenCalledTimes(1);
      expect(h.service.getCurrentLarkInvocationContext(AGENT_ID)).toEqual(previous);
      expect((await h.service.getStatus()).queuedMessages).toEqual(queued);
    }
  },
);

test.each(["completed-start-rejected", "canceled"] as const)(
  "real manager deferred unavailable steer does not error-retry B after A is %s",
  async (outcome) => {
    const h = await harness({ realManager: true });
    await h.receive("a");
    h.providerEmit({
      type: "timeline",
      provider: "claude",
      turnId: "turn-1",
      item: { type: "assistant_message", text: "Final answer A" },
    });
    await vi.waitFor(async () =>
      expect(await h.manager.getLastAssistantMessage(AGENT_ID)).toBe("Final answer A"),
    );
    await h.receive("b");
    const previous = h.service.getCurrentLarkInvocationContext(AGENT_ID);
    let unavailable!: () => void;
    vi.mocked(h.providerSession.steerActiveTurn!).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          unavailable = () => resolve({ status: "unavailable" });
        }),
    );
    vi.mocked(h.providerSession.startTurn).mockRejectedValue(new Error("B startup rejected"));
    const mutation = h.mutate({ type: "steer", ...h.target("b") });
    await vi.waitFor(() => expect(unavailable).toBeTypeOf("function"));
    h.providerEmit({
      type: outcome === "canceled" ? "turn_canceled" : "turn_completed",
      provider: "claude",
      turnId: "turn-1",
    });
    unavailable();
    expect((await mutation).error).toBe("Unable to dispatch queued Lark message");
    if (outcome === "completed-start-rejected") {
      await vi.waitFor(() => expect(h.answers()).toEqual(["Final answer A"]));
      await vi.waitFor(() => expect(h.providerSession.startTurn).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(h.manager.hasInFlightRun(AGENT_ID)).toBe(false));
    }
    await h.manager.setTitle(AGENT_ID, "Unchanged idle does not retry");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.providerSession.startTurn).toHaveBeenCalledTimes(outcome === "canceled" ? 1 : 2);
    expect(h.answers()).toEqual(outcome === "canceled" ? [] : ["Final answer A"]);
    expect(h.service.getCurrentLarkInvocationContext(AGENT_ID)).toEqual(previous);
    expect((await h.service.getStatus()).queuedMessages?.map((row) => row.messageId)).toEqual([
      "om_b",
    ]);
  },
);

test("accepted real manager admission returns without waiting for staged permission delivery", async () => {
  const h = await harness({ realManager: true });
  await h.receive("a");
  await h.receive("b");
  let deliver!: () => void;
  h.adapter.sendMessage = vi.fn(
    () =>
      new Promise((resolve) => {
        deliver = () => resolve({ messageId: "permission-card", threadId: "omt_thread" });
      }),
  );
  vi.mocked(h.providerSession.steerActiveTurn!).mockImplementation(async () => {
    h.providerEmit({
      type: "permission_requested",
      provider: "claude",
      request: { id: "approval", provider: "claude", kind: "tool", name: "Run command" },
    });
    return { status: "accepted" };
  });
  try {
    expect((await h.mutate({ type: "steer", ...h.target("b") })).error).toBeNull();
    expect((await h.service.getStatus()).queuedMessages).toEqual([]);
    await vi.waitFor(() => expect(deliver).toBeTypeOf("function"));
  } finally {
    deliver?.();
  }
});

test("asynchronous replacement startup rejection retains the selected row and preceding live stream", async () => {
  const h = await harness();
  await h.receive("a");
  const previous = h.service.getCurrentLarkInvocationContext(AGENT_ID);
  await h.receive("b");
  let rejectStart!: (error: Error) => void;
  const startup = new Promise<void>((_resolve, reject) => {
    rejectStart = reject;
  });
  h.steer.mockResolvedValueOnce({
    status: "replaced",
    iterator: (async function* () {
      await startup;
      yield { type: "turn_started", provider: "claude", turnId: "turn-2" } as const;
    })(),
  });
  const mutation = h.mutate({ type: "steer", ...h.target("b") });
  await vi.waitFor(() => expect(h.steer).toHaveBeenCalledTimes(1));
  rejectStart(new Error("async startTurn rejected"));
  const response = await mutation;
  expect(response.error).toBe("Unable to dispatch queued Lark message");
  expect((await h.service.getStatus()).queuedMessages?.map((row) => row.messageId)).toEqual([
    "om_b",
  ]);
  expect(h.service.getCurrentLarkInvocationContext(AGENT_ID)).toEqual(previous);
  await h.finish("Original final");
  await vi.waitFor(() => expect(h.answers()).toEqual(["Original final"]));
});

test("replacement startup timeout is bounded by the dispatch budget and retains the selected row and old live binding", async () => {
  const h = await harness();
  await h.receive("a");
  const previous = h.service.getCurrentLarkInvocationContext(AGENT_ID);
  await h.receive("b");
  let release!: () => void;
  let startupAt: number | undefined;
  const startup = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.steer.mockResolvedValueOnce({
    status: "replaced",
    iterator: (async function* () {
      startupAt = Date.now();
      await startup;
      yield { type: "turn_started", provider: "claude", turnId: "turn-2" } as const;
    })(),
  });
  vi.useFakeTimers();
  const mutationStartedAt = Date.now();
  const mutation = h.mutate({ type: "steer", ...h.target("b") });
  await vi.waitFor(() => expect(startupAt).toBeTypeOf("number"));
  // The startup timer is created after steer resolves; let that continuation run.
  await vi.advanceTimersByTimeAsync(0);
  let settled = false;
  void mutation.then(() => {
    settled = true;
    return undefined;
  });
  await vi.advanceTimersByTimeAsync(159_999 - (Date.now() - mutationStartedAt));
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  const response = await mutation;
  expect(response.error).toBe("Unable to dispatch queued Lark message");
  expect((await h.service.getStatus()).queuedMessages?.map((row) => row.messageId)).toEqual([
    "om_b",
  ]);
  expect(h.service.getCurrentLarkInvocationContext(AGENT_ID)).toEqual(previous);
  release();
  vi.useRealTimers();
  await h.emit({
    type: "agent_state",
    agent: { ...h.snapshot(), lifecycle: "running" },
  });
  await h.finish("Original final");
  await vi.waitFor(() => expect(h.answers()).toEqual(["Original final"]));
});

test("actual source recall skips queued B and drains C after A finishes without blocking new arrivals", async () => {
  const h = await harness({ withSubstituteTask: true });
  await h.service.start();
  await h.receive("a");
  await h.receive("b");
  await h.receive("c");
  await h.recall("b");
  await h.finish("Answer a");
  await vi.waitFor(() => expect(h.prompts).toHaveLength(2));
  expect(h.prompts[1].prompt).toContain("Question c");
  expect((await h.service.getStatus()).queuedMessages).toEqual([]);
  expect(h.persistedTasks()).toMatchObject([{ messageId: "om_b", status: "skipped" }]);
  await h.receive("d");
  await h.finish("Answer c");
  await vi.waitFor(() => expect(h.prompts).toHaveLength(3));
  expect(h.prompts[2].prompt).toContain("Question d");
});

test("permission state during deferred rejected steer is replayed only on A's restored conversation", async () => {
  const h = await harness();
  await h.receive("a");
  await h.receiveOther("b");
  let rejectSteer!: (error: Error) => void;
  h.steer.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectSteer = reject;
      }),
  );
  const mutation = h.mutate({ type: "steer", ...h.target("b") });
  await vi.waitFor(() => expect(rejectSteer).toBeTypeOf("function"));
  await h.requestPermission();
  expect(h.sent).toEqual([]);
  rejectSteer(new Error("steer denied"));
  expect((await mutation).error).toBe("Unable to dispatch queued Lark message");
  await vi.waitFor(() => expect(h.sent).toHaveLength(1));
  expect(h.sent[0]).toMatchObject({
    chatId: "oc_chat",
    replyMessageId: "om_root",
    msgType: "interactive",
  });
  expect(h.sent.some((message) => message.chatId === "oc_other")).toBe(false);
});

test("idle save acknowledges persisted revision when asynchronous provider startup rejects", async () => {
  const h = await harness();
  await h.receive("a");
  await h.receive("b");
  const edit = await h.mutate({ type: "edit", ...h.target("b") });
  await h.finish("Answer a");
  await vi.waitFor(() => expect(h.sent).toHaveLength(1));
  h.streamAgent.mockImplementationOnce(() =>
    (async function* () {
      await Promise.resolve();
      await Promise.reject(new Error("saved prompt startup rejected"));
      yield { type: "turn_started", provider: "claude", turnId: "turn-2" } as const;
    })(),
  );
  const response = await h.mutate({
    type: "save",
    ...h.target("b"),
    token: edit.editToken!,
    text: "Saved revision",
  });
  expect(response.error).toBeNull();
  expect(response.status?.queuedMessages).toMatchObject([
    { messageId: "om_b", text: "Saved revision" },
  ]);
  expect(response.status?.queuedMessages?.[0].editing).not.toBe(true);
});

test("session edit pauses idle drain and new arrivals stay behind a leased head", async () => {
  const h = await harness();
  await h.receive("a");
  await h.receive("b");
  const edit = await h.mutate({ type: "edit", ...h.target("b") });
  expect(edit.error).toBeNull();
  expect(edit.status?.queuedMessages?.[0]).toMatchObject({ messageId: "om_b", editing: true });
  await h.finish("Answer a");
  await h.receive("c");
  expect(h.prompts).toHaveLength(1);
  expect((await h.service.getStatus()).queuedMessages?.map((message) => message.messageId)).toEqual(
    ["om_b", "om_c"],
  );
  expect(JSON.stringify(edit.status)).not.toContain("never-expose");
  const saved = await h.mutate({
    type: "save",
    ...h.target("b"),
    token: edit.editToken!,
    text: "Revised b",
  });
  expect(saved.error).toBeNull();
  expect(h.prompts).toHaveLength(2);
  expect(h.prompts[1].prompt).toContain("Revised b");
  expect(h.prompts[1].options?.invocationAttribution).toMatchObject({
    messageId: "om_b",
    botId: h.bot.id,
  });
  await h.finish("Answer b");
  await vi.waitFor(() => expect(h.prompts).toHaveLength(3));
  expect(h.prompts[2].prompt).toContain("Question c");
});

test("accepted same-turn nonhead steer streams and completes with its original source then drains FIFO", async () => {
  const h = await harness();
  await h.receive("a");
  await h.receive("c");
  await h.receive("e");
  await h.receive("f");
  await h.mutate({ type: "reorder", order: [h.target("f"), h.target("c"), h.target("e")] });
  const results = await Promise.all([
    h.mutate({ type: "steer", ...h.target("e") }),
    h.mutate({ type: "steer", ...h.target("e") }),
  ]);
  expect(results.filter((result) => result.error === null)).toHaveLength(1);
  expect(h.steer).toHaveBeenCalledTimes(1);
  expect(h.service.getCurrentLarkInvocationContext(AGENT_ID)?.messageId).toBe("om_e");
  expect(h.prompts[1].prompt).toContain("Question e");
  expect(h.prompts[1].options?.invocationAttribution).toMatchObject({
    messageId: "om_e",
    botId: h.bot.id,
    chatId: "oc_chat",
    threadId: "omt_thread",
  });
  await h.finish("Steered final");
  await vi.waitFor(() => expect(h.prompts).toHaveLength(3));
  expect(h.answers()).toEqual(["Steered final"]);
  expect(h.prompts[2].prompt).toContain("Question f");
  await h.finish("Answer f");
  await vi.waitFor(() => expect(h.prompts).toHaveLength(4));
  expect(h.prompts[3].prompt).toContain("Question c");
});

test("rejected steer retains the queue, previous context and live in-flight stream", async () => {
  const h = await harness();
  await h.receive("a");
  const previous = h.service.getCurrentLarkInvocationContext(AGENT_ID);
  await h.receive("b");
  h.steer.mockRejectedValueOnce(new Error("provider rejection"));
  const response = await h.mutate({ type: "steer", ...h.target("b") });
  expect(response.error).toBe("Unable to dispatch queued Lark message");
  expect((await h.service.getStatus()).queuedMessages?.map((message) => message.messageId)).toEqual(
    ["om_b"],
  );
  expect(h.service.getCurrentLarkInvocationContext(AGENT_ID)).toEqual(previous);
  await h.finish("Original final");
  await vi.waitFor(() => expect(h.prompts).toHaveLength(2));
  expect(h.answers()).toEqual(["Original final"]);
  expect(h.prompts[1].options?.invocationAttribution).toMatchObject({ messageId: "om_b" });
});

test("replacement fallback ignores old cancellation and idle events while the replacement is running", async () => {
  const h = await harness();
  await h.receive("a");
  await h.receive("b");
  await h.receive("c");
  h.steer.mockImplementationOnce(async (id, prompt, options, start) => ({
    status: "replaced",
    iterator: h.streamAgent(id, prompt, options, start),
  }));
  const response = await h.mutate({ type: "steer", ...h.target("b") });
  expect(response.error).toBeNull();
  await h.emit({
    type: "agent_stream",
    agentId: AGENT_ID,
    event: { type: "turn_canceled", provider: "claude", turnId: "turn-1", reason: "user" },
  });
  await h.emit({
    type: "agent_state",
    agent: { ...h.snapshot(), lifecycle: "idle", activeForegroundTurnId: null },
  });
  expect(h.prompts).toHaveLength(2);
  expect(h.answers()).toEqual([]);
  await h.finish("Replacement final");
  await vi.waitFor(() => expect(h.prompts).toHaveLength(3));
  expect(h.answers()).toEqual(["Replacement final"]);
  expect(h.prompts[2].prompt).toContain("Question c");
});

test("explicit queue removal marks the associated substitute task skipped on disk only once", async () => {
  const h = await harness({ withSubstituteTask: true });
  await h.receive("a");
  await h.receive("b");
  expect(h.service.listSubstituteTasks()).toMatchObject([{ status: "running", messageId: "om_b" }]);
  const response = await h.mutate({ type: "remove", ...h.target("b") });
  expect(response.error).toBeNull();
  expect(response.status?.queuedMessages).toEqual([]);
  expect(h.service.listSubstituteTasks()).toMatchObject([
    {
      status: "skipped",
      messageId: "om_b",
      error: null,
      failureStage: null,
      completedAt: expect.any(String),
    },
  ]);
  const persisted = h.persistedTasks();
  expect(persisted).toEqual(h.service.listSubstituteTasks());
  expect((await h.mutate({ type: "remove", ...h.target("b") })).error).toBeNull();
  expect(h.persistedTasks()).toEqual(persisted);
  expect(h.prompts).toHaveLength(1);
});
