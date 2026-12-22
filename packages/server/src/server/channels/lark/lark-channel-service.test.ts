import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentManager, AgentManagerEvent, ManagedAgent } from "../../agent/agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../../agent/agent-storage.js";
import type { LarkTaskWorkspaceArchiveHost } from "./lark-task-workspace-archive.js";
import { AgentRunState, type ForegroundPromptStart } from "../../agent/agent-run-state.js";
import { createAgentMessageDeliveryStub } from "../../test-utils/session-stubs.js";
import { asInternals } from "../../test-utils/class-mocks.js";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import type { AssistantStore } from "../../assistants/assistant-store.js";
import type { TeamStore } from "../../team/team-store.js";
import type { LarkChannelClientAdapter, LarkMessageGetOptions } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import { LarkAgentDockSettingsSchema } from "@getpaseo/protocol/channel/lark/agent-dock-types";
import { capabilityKey, LarkCapabilityLedger } from "./agent-dock/ledger.js";
import { LarkDirectoryService } from "./lark-directory-service.js";
import { LarkDirectoryStore } from "./lark-directory-store.js";
import type { LarkSubstituteGroupPoller } from "./lark-substitute-group-poller.js";
import type {
  LarkSubstitutePrivatePoller,
  LarkPrivateSubstituteReplyPreparationInput,
  LarkPrivateSubstituteReplyPreparation,
  LarkPrivateSubstituteReplyDeliveryInput,
} from "./lark-substitute-private-poller.js";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import type { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";
import type { LarkUserOAuthService } from "./lark-user-oauth-service.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type { readPersonalTaskHistory } from "./lark-task-identity-adapter.js";
import {
  DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS,
  LarkSubstituteModeCreateInputSchema,
  type LarkGroupMessageProcessorCreateInput,
  type LarkSubstituteMode,
  type LarkUserOAuthStatus,
} from "@getpaseo/protocol/messages";
import type { LarkCardEventHandlers, LarkSendMessageInput } from "./lark-transport-types.js";
import type { LarkChannelTransport } from "./lark-channel-transport.js";
import { LARK_SUBSTITUTE_SKIP_ANSWER } from "./lark-private-substitute-answer.js";
import type { LarkSubstituteDebouncer } from "./lark-substitute-debounce.js";
import type { LarkVoicePreparation, LarkVoiceSummaryJob } from "./lark-voice-summary-service.js";
import type { LarkAnswerEvaluationRecord } from "./lark-answer-evaluation-service.js";
import { voiceSummarySource } from "./lark-voice-summary-projection.js";
import { FileBackedProjectRegistry } from "../../workspace-registry.js";
import { resolveManagedProjectStorageRoot } from "../../project/project-storage-paths.js";
import { ProjectAutoArchiveSettings } from "../../project/project-auto-archive.js";
import type { PluginSessionsRuntime, SessionOpenWireRequest } from "../../plugins/agent-tools.js";
import { withLarkAgentBotSessions } from "./lark-agent-bot-binding.js";

interface ProcessorTaskLike {
  status: string;
  messageId?: string | null;
}

const hasTaskStatus = (status: string) => (task: ProcessorTaskLike) => task.status === status;

const isTaskInTopic = (root: string) => (task: ProcessorTaskLike) =>
  task.messageId === root || task.messageId?.startsWith(`${root}-`) === true;

const isTopicMessageId = (id: string) => /^topic-[ab]-\d$/.test(id);

function makeAgent(
  id: string,
  lifecycle: ManagedAgent["lifecycle"],
  lastError?: string,
): ManagedAgent {
  return {
    id,
    lifecycle,
    lastError,
    provider: "claude",
    cwd: "/repo",
    activeForegroundTurnId: null,
    persistence: null,
    config: { provider: "claude", cwd: "/repo" },
  } as ManagedAgent;
}

async function* emptyAgentStream(agentId: string, promptStart?: ForegroundPromptStart) {
  // Startup is accepted here; lifecycle transitions are driven explicitly below.
  const runs = new AgentRunState();
  const run = runs.createPendingRun(agentId);
  promptStart?.bind(run);
  runs.settleForegroundStart(run, { status: "started", turnId: "fixture-turn" });
  yield { type: "turn_started", provider: "claude", turnId: "fixture-turn" } as const;
}

function botMention(openId = "ou_bot"): NonNullable<NormalizedLarkMessageEvent["mentions"]> {
  return [
    {
      key: "@_user_1",
      name: "Paseo",
      openId,
      userId: null,
      appId: null,
      idType: "open_id",
    },
  ];
}

function keepChannelConfiguration(): Promise<void> {
  return Promise.resolve();
}

describe("LarkChannelService", () => {
  let paseoHome: string;
  let services: LarkChannelService[];

  beforeEach(async () => {
    paseoHome = await mkdtemp(path.join(tmpdir(), "paseo-lark-service-"));
    services = [];
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const service of services) {
      if (!asInternals<{ voiceStopped: boolean }>(service).voiceStopped) await service.stop();
    }
    await rm(paseoHome, { recursive: true, force: true });
  });

  async function advanceSubstituteDelay(service: LarkChannelService) {
    await vi.advanceTimersByTimeAsync(DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS * 1000);
    await asInternals<{ substituteDebouncer: LarkSubstituteDebouncer }>(
      service,
    ).substituteDebouncer.settled();
  }

  test("activates native AgentDock factory and mutates fast mode through advertised controls", async () => {
    const h = await createHarness();
    enableTransport(h);
    const event = transportIncoming();
    await h.store.recordThreadConversation(h.botId, {
      agentId: "native-fast",
      chatId: event.chatId,
      threadId: event.threadId!,
      rootMessageId: event.rootMessageId,
      userId: "ou_1",
      title: "fast",
      now: new Date().toISOString(),
    });
    h.agents.get("native-fast")!.controls = [
      {
        type: "select",
        key: "service_tier",
        label: "Speed",
        choices: [
          { value: "default", label: "Normal" },
          { value: "priority", label: "Fast" },
        ],
      },
    ];
    h.agentManager.setAgentOptions = vi.fn(async () => {});
    await h.service.start();
    expect(h.service.getAgentDockRuntime()?.capabilities()).toMatchObject({
      fast: true,
      side: true,
      regex: true,
    });
    await h.service.handleIncomingEvent(h.botId, { ...event, text: "/fast on" });
    expect(h.agentManager.setAgentOptions).toHaveBeenCalledWith(
      "native-fast",
      { service_tier: "priority" },
      { expectedProvider: "claude" },
    );
    expect(h.createAgent).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("routes ordinary group scope through native create and relay without a synthetic topic", async () => {
    const h = await createHarness();
    enableTransport(h);
    await h.service.configure({
      botId: h.botId,
      agentDock: LarkAgentDockSettingsSchema.parse({ sessionScope: "chat" }),
    });
    await h.service.start();
    const event = {
      ...transportIncoming(),
      threadId: null,
      rootMessageId: null,
      chatType: "group",
    };
    await h.service.handleIncomingEvent(h.botId, event);
    expect(h.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        labels: expect.objectContaining({ "lark.agentDock.scopeKey": "chat" }),
      }),
    );
    expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(h.service.getAgentDockRuntime()?.ledger.list("session-binding")).toHaveLength(1);
    await h.service.stop();
  });

  test("creates a native parent-linked side Agent and persists regex trigger claims", async () => {
    const h = await createHarness();
    enableTransport(h);
    const event = transportIncoming();
    await h.store.recordThreadConversation(h.botId, {
      agentId: "parent",
      chatId: event.chatId,
      threadId: event.threadId!,
      rootMessageId: event.rootMessageId,
      userId: "ou_1",
      title: "parent",
      now: new Date().toISOString(),
    });
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, { ...event, text: "/btw side question" });
    expect(h.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        labels: expect.objectContaining({ "paseo.parent-agent-id": "parent" }),
        config: expect.objectContaining({
          systemPrompt: expect.stringContaining("Independent side conversation"),
        }),
      }),
    );
    expect(h.service.getAgentDockRuntime()!.ledger.list("side-binding")).toHaveLength(1);
    expect(h.store.findConversationByThread(h.botId, event.chatId, event.threadId!)?.agentId).toBe(
      "parent",
    );
    await h.service.configure({
      botId: h.botId,
      agentDock: LarkAgentDockSettingsSchema.parse({
        regexRules: [
          { id: "r", chatId: event.chatId, pattern: "ERR", promptTemplate: "Fix {{matchedText}}" },
        ],
      }),
    });
    await h.service.handleIncomingEvent(h.botId, {
      ...event,
      eventId: "regex-event",
      messageId: "regex-message",
      threadId: null,
      rootMessageId: null,
      text: "ERR",
    });
    expect(h.service.getAgentDockRuntime()!.ledger.list("regex-hit")[0]?.data).toMatchObject({
      status: "triggered",
      matchedText: "ERR",
    });
    expect(JSON.stringify((await h.service.getStatus()).agentDockDiagnostics)).not.toContain(
      "secret",
    );
    await h.service.stop();
  });

  test("continues native side threads without a prefix and preserves the parent topic", async () => {
    const h = await createHarness();
    enableTransport(h);
    const event = transportIncoming();
    await h.store.recordThreadConversation(h.botId, {
      agentId: "parent",
      chatId: event.chatId,
      threadId: event.threadId!,
      rootMessageId: event.rootMessageId,
      userId: "ou_1",
      title: "parent",
      now: new Date().toISOString(),
    });
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, { ...event, text: "/btw question" });
    const runtime = h.service.getAgentDockRuntime()!;
    const side = runtime.ledger.list("side-binding")[0]!;
    expect(runtime.ledger.list("session-binding")).toContainEqual(
      expect.objectContaining({
        data: expect.objectContaining({
          agentId: side.data.agentId,
          continuation: true,
          scopeKey: `root:${event.rootMessageId}`,
        }),
      }),
    );
    h.createAgent.mockClear();
    await h.service.handleIncomingEvent(h.botId, {
      ...event,
      eventId: "next",
      messageId: "next",
      text: "follow up",
    });
    expect(h.createAgent).not.toHaveBeenCalled();
    expect(h.service.getCurrentLarkInvocationContext(String(side.data.agentId))?.threadId).toBe(
      event.threadId,
    );
    expect(h.store.findConversationByThread(h.botId, event.chatId, event.threadId!)?.agentId).toBe(
      "parent",
    );
    await h.service.stop();
  });

  test("native AgentDock personal reactions resolve arbitrary sources and dispatch only locally", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await h.service.start();
    const account = await h.service.userIdentity.store.connect({
      account: { userId: "42", name: "Personal" },
      credentials: {
        userId: "42",
        region: "feishu",
        cookies: { session: "isolated" },
        deviceId: "d",
        appKey: "k",
        csrfToken: "c",
        webAppId: "1",
        savedAt: 1,
      },
    });
    await h.service.configure({
      botId: h.botId,
      agentDock: LarkAgentDockSettingsSchema.parse({
        personalReactions: [
          { accountId: account.id, enabled: true, emoji: "OK", route: "independent" },
        ],
      }),
    });
    h.adapter.getMessage.mockResolvedValue({
      message_id: "arbitrary",
      chat_id: "oc_1",
      body: { content: JSON.stringify({ text: "Investigate this" }) },
      msg_type: "text",
      sender: { id: "ou_1", id_type: "open_id", sender_type: "user" },
    });
    const event = {
      appId: "cli_test",
      messageId: "arbitrary",
      emoji: "OK",
      operatorId: "ou_1",
      operatorIdentity: "open_id" as const,
      operatorType: "user" as const,
    };
    await transport.cards().onReaction?.(event);
    await transport.cards().onReaction?.(event);
    expect(h.createAgent).toHaveBeenCalledTimes(1);
    expect(h.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        labels: expect.objectContaining({
          "lark.userAccountId": account.id,
          "lark.user.source": "emoji",
        }),
      }),
    );
    expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(transport.sent).toEqual([]);
    expect(h.service.getAgentDockRuntime()!.capabilities().personalReaction).toBe(true);
    await h.service.stop();
  });

  test("persists a newly delivered side thread at completion and recovers its continuation", async () => {
    const h = await createHarness();
    enableTransport(h);
    await h.service.start();
    const event = {
      ...transportIncoming(),
      threadId: null,
      rootMessageId: null,
      text: "/btw question",
    };
    await h.service.handleIncomingEvent(h.botId, event);
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "turn_started", provider: "claude", turnId: "side" },
    });
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: {
        type: "timeline",
        provider: "claude",
        turnId: "side",
        item: { type: "assistant_message", text: "Working" },
      },
    });
    const runtime = h.service.getAgentDockRuntime()!;
    const key = capabilityKey([h.botId, "cli_test", event.chatId, "topic:omt_1"]);
    expect(runtime.ledger.get("session-binding", key)).toBeNull();
    h.lastMessages.set("agent-created", "Done");
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    expect(runtime.ledger.get("session-binding", key)?.data).toMatchObject({
      agentId: "agent-created",
      continuation: true,
      replyMessageId: event.messageId,
    });
    const recovered = await LarkCapabilityLedger.open(runtime.ledger.filePath);
    expect(recovered.get("session-binding", key)?.data).toEqual(
      runtime.ledger.get("session-binding", key)?.data,
    );
    h.createAgent.mockClear();
    await h.service.handleIncomingEvent(h.botId, {
      ...event,
      eventId: "follow",
      messageId: "follow",
      threadId: "omt_1",
      rootMessageId: event.messageId,
      text: "follow-up",
      mentions: [],
    });
    expect(h.createAgent).not.toHaveBeenCalled();
    expect(h.service.getCurrentLarkInvocationContext("agent-created")?.messageId).toBe("follow");
    await h.service.stop();
  });

  test("confirms native pending permission cards by an operator-locked reaction exactly once", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    const request = {
      id: "emoji-req",
      provider: "claude" as const,
      kind: "tool" as const,
      name: "Run",
    };
    vi.mocked(h.agentManager.getPendingPermissions).mockReturnValue([request]);
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "permission_requested", provider: "claude", request },
    });
    const event = {
      appId: "cli_test",
      messageId: "om-card-1",
      emoji: "DONE",
      operatorId: "ou_1",
      operatorIdentity: "open_id" as const,
      operatorType: "user" as const,
    };
    await transport.cards().onReaction?.({ ...event, operatorId: "ou-other" });
    expect(h.agentManager.respondToPermission).not.toHaveBeenCalled();
    await transport.cards().onReaction?.(event);
    await transport.cards().onReaction?.(event);
    expect(h.agentManager.respondToPermission).toHaveBeenCalledTimes(1);
    expect(h.agentManager.respondToPermission).toHaveBeenCalledWith(
      "agent-created",
      request.id,
      expect.objectContaining({ behavior: "allow" }),
    );
    await h.service.stop();
  });

  test.each([true, false])(
    "native AgentDock reaction acknowledgment honors ackReply=%s",
    async (ackReply) => {
      const h = await createHarness();
      const transport = enableTransport(h);
      await h.service.configure({
        botId: h.botId,
        agentDock: LarkAgentDockSettingsSchema.parse({ reactionConfirmation: { ackReply } }),
      });
      const request = {
        id: "ack-req",
        provider: "claude" as const,
        kind: "tool" as const,
        name: "Run",
      };
      vi.mocked(h.agentManager.getPendingPermissions).mockReturnValue([request]);
      await h.service.start();
      await h.service.handleIncomingEvent(h.botId, transportIncoming());
      await h.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-created",
        event: { type: "permission_requested", provider: "claude", request },
      });
      const reaction = {
        appId: "cli_test",
        messageId: "om-card-1",
        emoji: "DONE",
        operatorId: "ou_1",
        operatorIdentity: "open_id" as const,
        operatorType: "user" as const,
      };
      await transport.cards().onReaction?.(reaction);
      await transport.cards().onReaction?.(reaction);
      expect(h.agentManager.respondToPermission).toHaveBeenCalledOnce();
      const acknowledgments = transport.sent.filter((message) => message.msgType === "text");
      expect(acknowledgments).toHaveLength(ackReply ? 1 : 0);
      if (ackReply)
        expect(acknowledgments[0]).toMatchObject({ chatId: "oc_1", replyMessageId: "om-card-1" });
      await h.service.stop();
    },
  );

  test("native AgentDock reaction rechecks configured access after the permission card was sent", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    const request = {
      id: "policy-req",
      provider: "claude" as const,
      kind: "tool" as const,
      name: "Run",
    };
    vi.mocked(h.agentManager.getPendingPermissions).mockReturnValue([request]);
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "permission_requested", provider: "claude", request },
    });
    await h.service.configure({
      botId: h.botId,
      agentDock: LarkAgentDockSettingsSchema.parse({ access: { allowedOpenIds: ["ou_other"] } }),
    });
    await transport.cards().onReaction?.({
      appId: "cli_test",
      messageId: "om-card-1",
      emoji: "DONE",
      operatorId: "ou_1",
      operatorIdentity: "open_id",
      operatorType: "user",
    });
    expect(h.agentManager.respondToPermission).not.toHaveBeenCalled();
    expect(transport.sent.filter((message) => message.msgType === "text")).toHaveLength(0);
    await h.service.stop();
  });

  test("native AgentDock regex listens without mentions and does not dispatch non-matches", async () => {
    const h = await createHarness();
    enableTransport(h);
    await h.service.configure({
      botId: h.botId,
      agentDock: LarkAgentDockSettingsSchema.parse({
        regexRules: [
          {
            id: "unmentioned",
            chatId: "oc_1",
            pattern: "ERR",
            promptTemplate: "Fix {{matchedText}}",
          },
        ],
      }),
    });
    await h.service.start();
    const event = { ...transportIncoming(), mentions: [], threadId: null, rootMessageId: null };
    await h.service.handleIncomingEvent(h.botId, {
      ...event,
      text: "nothing",
      messageId: "unmatched",
      eventId: "unmatched",
    });
    expect(h.createAgent).not.toHaveBeenCalled();
    await h.service.handleIncomingEvent(h.botId, {
      ...event,
      text: "ERR",
      messageId: "matched",
      eventId: "matched",
    });
    expect(h.createAgent).toHaveBeenCalledOnce();
    expect(h.service.getAgentDockRuntime()!.ledger.list("regex-hit")[0]?.data.status).toBe(
      "triggered",
    );
    await h.service.stop();
  });

  test.each(["main", "thread"] as const)(
    "native AgentDock regex honors %s reply mode",
    async (replyMode) => {
      const h = await createHarness();
      const transport = enableTransport(h);
      await h.service.configure({
        botId: h.botId,
        agentDock: LarkAgentDockSettingsSchema.parse({
          regexRules: [
            {
              id: "mode",
              chatId: "oc_1",
              pattern: "ERR",
              promptTemplate: "Fix {{matchedText}}",
              replyMode,
              threadPolicy: replyMode === "main" ? "every_match" : "first_only",
            },
          ],
        }),
      });
      await h.service.start();
      const event = transportIncoming();
      await h.service.handleIncomingEvent(h.botId, { ...event, text: "ERR" });
      h.lastMessages.set("agent-created", "Answer");
      await h.emitAgentState("agent-created", "running");
      await h.emitAgentState("agent-created", "idle");
      expect(transport.sent[0]?.replyMessageId || undefined).toBe(
        replyMode === "main" ? undefined : event.messageId,
      );
      expect(transport.sent.length).toBeGreaterThan(0);
      const ledger = h.service.getAgentDockRuntime()!.ledger;
      const topic = ledger.get(
        "session-binding",
        capabilityKey([h.botId, "cli_test", event.chatId, `topic:${event.threadId}`]),
      );
      expect(Boolean(topic?.data.continuation)).toBe(replyMode === "thread");
      h.createAgent.mockClear();
      await h.service.handleIncomingEvent(h.botId, {
        ...event,
        eventId: "follow",
        messageId: "follow",
        text: replyMode === "main" ? "ERR again" : "follow up",
        mentions: [],
      });
      expect(h.createAgent).not.toHaveBeenCalled();
      expect(h.service.getCurrentLarkInvocationContext("agent-created")?.messageId).toBe("follow");
      await h.service.stop();
    },
  );

  test("native AgentDock observes explicitly attributed turns and fences stale or unattributed events", async () => {
    const event = transportIncoming();
    const source = vi.fn(async () => ({
      binding: {
        botId: "pending",
        appId: "cli_test",
        chatId: event.chatId,
        agentId: "observed",
        replyMessageId: event.rootMessageId!,
        operatorOpenId: "ou_1",
      },
      origin: "api",
    }));
    const h = await createHarness({ turnSource: source });
    source.mockResolvedValue({
      binding: { ...(await source()).binding, botId: h.botId },
      origin: "api",
    });
    source.mockClear();
    const transport = enableTransport(h);
    await h.store.recordThreadConversation(h.botId, {
      agentId: "observed",
      chatId: event.chatId,
      threadId: event.threadId!,
      rootMessageId: event.rootMessageId,
      userId: "ou_1",
      title: "observed",
      now: new Date().toISOString(),
    });
    await h.service.start();
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "observed",
      event: { type: "turn_completed", provider: "claude", turnId: "unattributed" },
    });
    expect(transport.sent).toHaveLength(0);
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "observed",
      event: { type: "turn_started", provider: "claude", turnId: "owned" },
    });
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "observed",
      event: {
        type: "timeline",
        provider: "claude",
        turnId: "stale",
        item: { type: "assistant_message", text: "Wrong answer" },
      },
    });
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "observed",
      event: {
        type: "timeline",
        provider: "claude",
        turnId: "owned",
        item: { type: "assistant_message", text: "Correct answer" },
      },
    });
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "observed",
      event: { type: "turn_completed", provider: "claude", turnId: "owned" },
    });
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "observed",
      event: { type: "turn_completed", provider: "claude", turnId: "owned" },
    });
    expect(transport.sent).toHaveLength(1);
    const completed = h.service.getAgentDockRuntime()!.ledger.list("sync-card")[0];
    expect(completed?.data).toMatchObject({ turnId: "owned", status: "completed" });
    expect(completed?.data.text).toContain("Correct answer");
    expect(completed?.data.text).not.toContain("Wrong answer");
    expect(source).toHaveBeenCalledOnce();
    await h.service.stop();
  });

  test.each([undefined, false, true])(
    "native AgentDock sync with progress %s preserves final delivery and scope checks",
    async (enabled) => {
      const h = await createHarness();
      if (enabled !== undefined)
        await h.store.configure({ botId: h.botId, progressMessagesEnabled: enabled });
      const transport = enableTransport(h);
      const event = transportIncoming();
      await h.store.recordThreadConversation(h.botId, {
        agentId: "synced",
        chatId: event.chatId,
        threadId: event.threadId!,
        rootMessageId: event.rootMessageId,
        userId: "ou_1",
        title: "sync",
        now: new Date().toISOString(),
      });
      await h.service.start();
      const binding = {
        botId: h.botId,
        appId: "cli_test",
        chatId: event.chatId,
        agentId: "synced",
        replyMessageId: event.rootMessageId!,
        operatorOpenId: "ou_1",
      };
      await h.service.syncAgentDockTurn(binding, {
        turnId: "web-turn",
        origin: "api",
        state: "running",
        text: "progress",
      });
      expect(transport.sent).toHaveLength(enabled === true ? 1 : 0);
      await h.service.syncAgentDockTurn(binding, {
        turnId: "web-turn",
        origin: "api",
        state: "completed",
        text: "answer",
      });
      expect(transport.sent).toHaveLength(1);
      expect(transport.sent[0]?.replyMessageId).toBe(binding.replyMessageId);
      expect(h.adapter.patchCard).toHaveBeenCalledTimes(enabled === true ? 1 : 0);
      await expect(
        h.service.syncAgentDockTurn(
          { ...binding, chatId: "foreign" },
          { turnId: "bad", origin: "api", state: "running", text: "no" },
        ),
      ).rejects.toThrow(/unauthorized/);
      await expect(
        h.service.syncAgentDockTurn(
          { ...binding, replyMessageId: undefined },
          { turnId: "bad2", origin: "api", state: "running", text: "no" },
        ),
      ).rejects.toThrow(/unauthorized/);
      expect(transport.sent).toHaveLength(1);
      await h.service.stop();
    },
  );

  test("native AgentDock output cards submit through shared authority and lock callbacks", async () => {
    const submit = vi.fn(async () => {});
    const h = await createHarness({ outputSubmit: submit });
    const transport = enableTransport(h);
    const event = transportIncoming();
    await h.store.recordThreadConversation(h.botId, {
      agentId: "output",
      chatId: event.chatId,
      threadId: event.threadId!,
      rootMessageId: event.rootMessageId,
      userId: "ou_1",
      title: "output",
      now: new Date().toISOString(),
    });
    await h.service.start();
    const binding = {
      botId: h.botId,
      appId: "cli_test",
      chatId: event.chatId,
      agentId: "output",
      replyMessageId: event.rootMessageId!,
      operatorOpenId: "ou_1",
    };
    await h.service.dispatchAgentDockOutput(binding, "turn", {
      pluginId: "triage",
      instanceId: "action",
      kind: "action",
      title: "Choose",
      text: "Ready?",
      actions: [{ id: "yes", label: "Yes" }],
      operatorOpenId: "ou_1",
    });
    const action = {
      appId: "cli_test",
      chatId: event.chatId,
      userOpenId: "ou_1",
      messageId: "om-card-1",
      value: { action: "agent_dock_output", actionId: "yes" },
      formValue: {},
    };
    await transport.cards().onCardAction({ ...action, userOpenId: "foreign" });
    expect(submit).not.toHaveBeenCalled();
    expect(await transport.cards().onCardAction(action)).toMatchObject({
      toast: { type: "success" },
    });
    await transport.cards().onCardAction(action);
    expect(submit).toHaveBeenCalledOnce();
    await h.service.stop();
  });

  test("native AgentDock sync reconciles an orphan sent before its metadata update", async () => {
    const h = await createHarness();
    await h.store.configure({ botId: h.botId, progressMessagesEnabled: true });
    const transport = enableTransport(h);
    const event = transportIncoming();
    await h.store.recordThreadConversation(h.botId, {
      agentId: "orphan",
      chatId: event.chatId,
      threadId: event.threadId!,
      rootMessageId: event.rootMessageId,
      userId: "ou_1",
      title: "orphan",
      now: new Date().toISOString(),
    });
    await h.service.start();
    const binding = {
      botId: h.botId,
      appId: "cli_test",
      chatId: event.chatId,
      agentId: "orphan",
      replyMessageId: event.rootMessageId!,
      operatorOpenId: "ou_1",
    };
    await h.service.syncAgentDockTurn(binding, {
      turnId: "lost",
      origin: "api",
      state: "running",
      text: "progress",
    });
    const runtime = h.service.getAgentDockRuntime()!;
    const record = runtime.ledger.list("sync-card")[0]!;
    const { messageId: _messageId, ...prepared } = record.data;
    await runtime.ledger.set("sync-card", record.key, "pending", prepared);
    expect(await runtime.sync!.recover()).toMatchObject({ interrupted: 1 });
    expect(transport.sent).toHaveLength(1);
    expect(h.adapter.patchCard).toHaveBeenCalledOnce();
    await h.service.stop();
  });

  test("native AgentDock group tools preserve invocation and reply target ownership", async () => {
    const h = await createHarness();
    enableTransport(h);
    h.adapter.listChatMembers = vi.fn(async () => [{ id: "ou_1", kind: "user", name: "Alice" }]);
    await h.service.configure({
      botId: h.botId,
      agentDock: LarkAgentDockSettingsSchema.parse({
        groupTools: { enabled: true, allowSend: true },
      }),
    });
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    const context = h.service.getCurrentLarkInvocationContext("agent-created")!;
    const tools = h.service.getAgentDockRuntime()!.groupTools!;
    expect(await tools.members("agent-created", context.invocationId)).toContainEqual({
      id: "ou_1",
      kind: "user",
      name: "Alice",
    });
    await expect(tools.members("agent-created", "foreign-invocation")).rejects.toThrow(
      /invocation/,
    );
    await expect(
      tools.send("agent-created", context.invocationId, { text: "wrong lane", requestId: "x" }),
    ).rejects.toThrow(/main-stream/);
    h.adapter.getMessage = vi.fn(async () => ({
      message_id: "foreign-message",
      chat_id: "other-chat",
      thread_id: context.threadId,
      body: { content: JSON.stringify({ text: "foreign" }) },
    }));
    await expect(
      tools.reply("agent-created", context.invocationId, {
        messageId: "foreign-message",
        text: "no",
        requestId: "x",
      }),
    ).rejects.toThrow(/outside scope/);
    await h.service.stop();
  });

  test.each([false, true])(
    "native group tools respect the provider MCP capability %s",
    async (supportsMcp) => {
      const h = await createHarness({ supportsMcp });
      enableTransport(h);
      try {
        await h.service.configure({
          botId: h.botId,
          agentDock: LarkAgentDockSettingsSchema.parse({
            groupTools: { enabled: true, allowSend: false },
          }),
        });
        await h.service.start();
        await h.service.handleIncomingEvent(h.botId, transportIncoming());
        const config = h.createAgent.mock.calls[0]![0].config;
        expect(config?.systemPrompt).toContain("lark-group-tools");
        expect(Boolean(config?.mcpServers?.paseo_lark_group)).toBe(supportsMcp);
        if (supportsMcp)
          expect(config?.mcpServers?.paseo_lark_group).toMatchObject({
            type: "stdio",
            args: expect.arrayContaining(["--stdio"]),
          });
      } finally {
        await h.service.stop();
      }
    },
  );

  test("checks legacy task retention and archive protection without reading full task lists", async () => {
    const h = await createHarness();
    const stores = asInternals<{
      substituteTaskStore: LarkSubstituteTaskStore;
      groupMessageProcessorTaskStore: LarkGroupMessageProcessorTaskStore;
    }>(h.service);
    const listSpies: ReturnType<typeof vi.spyOn>[] = [];
    try {
      const mode = await userMentionMode(h);
      await h.service.updateSubstituteMode(mode.id, {
        ...mode,
        autoArchiveAgent: true,
        autoArchiveDays: 0,
      });
      const now = new Date().toISOString();
      const input = {
        botId: h.botId,
        chatId: "oc_metadata",
        chatName: null,
        messageId: "om_metadata",
        senderOpenId: null,
        senderName: null,
        content: "card".repeat(10_000),
        scheduledAt: null,
      };
      const task = await stores.substituteTaskStore.enqueue(
        {
          ...input,
          modeId: mode.id,
          modeName: mode.name,
          source: "group_listener",
        },
        now,
      );
      await stores.substituteTaskStore.attachAgent(task.id, "legacy-agent", now);
      for (const store of [stores.substituteTaskStore, stores.groupMessageProcessorTaskStore]) {
        listSpies.push(
          vi.spyOn(store, "list").mockImplementation(() => {
            throw new Error("Archive checks must not clone all task messages");
          }),
        );
      }
      const record = { id: "legacy-agent", labels: {} } as StoredAgentRecord;
      expect(h.service.isTaskBackgroundEligible(record)).toBe(true);
      expect(h.service.resolveTaskRetentionPolicy(record, mode.target.projectId!)).toMatchObject({
        action: "archive",
        days: 0,
        source: `lark:substitute:${mode.id}`,
      });
      expect(h.service.isProjectAutoArchiveProtected(record.id)).toBe(true);
      await stores.substituteTaskStore.markCompleted(task.id, "failed", now, "delivery failed");
      expect(h.service.isProjectAutoArchiveProtected(record.id)).toBe(true);
      await stores.substituteTaskStore.markCompleted(task.id, "completed", now);
      expect(h.service.isProjectAutoArchiveProtected(record.id)).toBe(false);
      const group = await stores.groupMessageProcessorTaskStore.enqueue(
        {
          ...input,
          processorId: "other-owner",
          processorName: "群任务",
          source: "listener",
        },
        now,
      );
      await stores.groupMessageProcessorTaskStore.attachAgent(group.id, record.id, now);
      expect(h.service.isTaskBackgroundEligible(record)).toBe(false);
      expect(h.service.resolveTaskRetentionPolicy(record, mode.target.projectId!)).toBeNull();
      expect(h.service.isProjectAutoArchiveProtected(record.id)).toBe(true);
      await stores.groupMessageProcessorTaskStore.markCompleted(group.id, "skipped", now);
      expect(h.service.isProjectAutoArchiveProtected(record.id)).toBe(false);
    } finally {
      listSpies.forEach((spy) => spy.mockRestore());
      await h.service.stop();
    }
  });

  test("advertises voice capability only while the persistent service is owned and running", async () => {
    const absent = await createHarness();
    const present = await createHarness({ withVoice: true });
    try {
      expect(absent.service.supportsVoiceSummaries()).toBe(false);
      expect(present.service.supportsVoiceSummaries()).toBe(true);
      await present.service.stop();
      expect(present.service.supportsVoiceSummaries()).toBe(false);
    } finally {
      await absent.service.stop();
      await present.service.stop();
    }
  });

  test.each(["p2p", "group"])(
    "unnamed %s messages automatically refresh history names and notify clients",
    async (chatType) => {
      const h = await createHarness({ withDirectory: true });
      try {
        vi.mocked(h.adapter.listChatMessages!).mockResolvedValue([
          {
            message_id: "om_old",
            chat_id: "oc_names",
            chat_type: chatType,
            create_time: "1796817600000",
            sender: {
              id: "ou_peer",
              id_type: "open_id",
              sender_type: "user",
              sender_name: "历史发送人",
            },
            body: { content: JSON.stringify({ text: "历史消息" }) },
          },
        ]);
        const host = asInternals<{ host: { emitStatusChanged: ReturnType<typeof vi.fn> } }>(
          h.service,
        ).host;
        host.emitStatusChanged.mockClear();
        const config = h.store.getBots()[0]!.config;
        await asInternals<{
          observeDirectoryParticipants: (
            botConfig: typeof config,
            event: NormalizedLarkMessageEvent,
          ) => Promise<void>;
        }>(h.service).observeDirectoryParticipants(config, {
          messageId: "om_new",
          chatId: "oc_names",
          chatType,
          threadId: null,
          rootMessageId: null,
          openId: "ou_peer",
          displayName: "",
          text: "无姓名消息",
          mentions: [],
          createTime: 1796817600000,
        });
        await vi.waitFor(() => {
          expect(h.directoryStore.findUser("cli_test", "ou_peer")?.displayName).toBe("历史发送人");
          expect(host.emitStatusChanged).toHaveBeenCalledWith(
            expect.objectContaining({
              directory: expect.objectContaining({
                users: expect.arrayContaining([
                  expect.objectContaining({ openId: "ou_peer", displayName: "历史发送人" }),
                ]),
              }),
            }),
          );
        });
      } finally {
        await h.service.stop();
      }
    },
  );

  test("group scans publish filled contact names to connected clients", async () => {
    const h = await createHarness({ withDirectory: true });
    try {
      await h.directoryStore.observeUser(
        "cli_test",
        { openId: "ou_scan", email: "scan@example.com" },
        "2026-12-09T00:00:00Z",
      );
      vi.mocked(h.adapter.listChatMessages!).mockResolvedValue([
        {
          message_id: "om_scan",
          chat_id: "oc_scan",
          chat_type: "group",
          create_time: "1796817600000",
          sender: {
            id: "ou_scan",
            id_type: "open_id",
            sender_type: "user",
            sender_name: "扫描姓名",
          },
          body: { content: JSON.stringify({ text: "群聊消息" }) },
        },
      ]);
      const host = asInternals<{ host: { emitStatusChanged: ReturnType<typeof vi.fn> } }>(
        h.service,
      ).host;
      host.emitStatusChanged.mockClear();
      await h.service.scanDirectoryGroupUsers("cli_test", "oc_scan", {
        lookbackMinutes: 30,
        startTime: 1796817000,
        endTime: 1796818000,
      });
      expect(host.emitStatusChanged).toHaveBeenCalledWith(
        expect.objectContaining({
          directory: expect.objectContaining({
            users: expect.arrayContaining([
              expect.objectContaining({ openId: "ou_scan", displayName: "扫描姓名" }),
            ]),
          }),
        }),
      );
    } finally {
      await h.service.stop();
    }
  });

  test("startup enrichment includes contacts with email but missing names", async () => {
    const h = await createHarness({ withDirectory: true });
    try {
      await h.directoryStore.observeUser(
        "cli_test",
        { openId: "ou_unnamed", email: "known@example.com" },
        "2026-12-09T00:00:00Z",
      );
      h.adapter.resolveUserByOpenId = vi.fn(async (_config, openId) => ({
        openId,
        email: null,
        displayName: "补齐姓名",
      }));
      await asInternals<{
        refreshDirectoryUsers: (bots: ReturnType<LarkChannelStore["getBots"]>) => Promise<void>;
      }>(h.service).refreshDirectoryUsers(h.store.getBots());
      expect(h.directoryStore.findUser("cli_test", "ou_unnamed")).toMatchObject({
        displayName: "补齐姓名",
        email: "known@example.com",
      });
    } finally {
      await h.service.stop();
    }
  });

  async function createHarness(
    options: {
      commandHost?: Partial<import("./lark-channel-service.js").LarkChannelServiceHost>;
      withDirectory?: boolean;
      withPrivatePoller?: boolean;
      withUserMentionSource?: boolean;
      withVoice?: boolean;
      preparation?: LarkVoicePreparation;
      userOAuthStatus?: LarkUserOAuthStatus;
      userOAuthStatuses?: Record<string, LarkUserOAuthStatus>;
      outputSubmit?: import("./agent-dock/output.js").LarkOutputHost["submit"];
      supportsMcp?: boolean;
      turnSource?: (
        agentId: string,
        turnId: string,
      ) => Promise<{
        binding: import("./agent-dock/output.js").LarkOutputBinding;
        origin: string;
        syncOverride?: boolean;
      } | null>;
    } = {},
  ) {
    const logger = pino({ level: "silent" });
    const store = await LarkChannelStore.open({ paseoHome, logger });
    const bot = await store.configure({
      name: "Support bot",
      appId: "cli_test",
      appSecret: "secret",
      target: {
        kind: "workspace",
        provider: "claude",
        model: null,
        modeId: "accept-edits",
        thinkingOptionId: "high",
        cwd: "/repo",
        workspaceId: null,
      },
    });
    await store.setEnabled(bot.id, true);
    const pairing = await store.upsertPendingPairing(bot.id, {
      openId: "ou_1",
      unionId: null,
      chatId: "oc_1",
      displayName: "Alice",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:15:00.000Z",
    });
    await store.approvePairing(bot.id, pairing.code, "2026-01-01T00:01:00.000Z");

    const lastMessages = new Map<string, string | null>();
    const agents = new Map<string, ManagedAgent>();
    const archivedAtByAgent = new Map<string, string>();
    const unsubscribeAgent = vi.fn();
    const agentManager = {
      getPendingPermissions: vi.fn(() => []),
      respondToPermission: vi.fn(async () => undefined),
      cancelAgentRun: vi.fn(async () => undefined),
      subscribe: vi.fn(() => unsubscribeAgent),
      getLastAssistantMessage: vi.fn(async (agentId: string) => lastMessages.get(agentId) ?? null),
      getAgent: vi.fn((agentId: string) => agents.get(agentId) ?? makeAgent(agentId, "idle")),
      tryRunOutOfBand: vi.fn(async () => false),
      hasInFlightRun: vi.fn(() => false),
      reloadAgentSession: vi.fn(async () => undefined),
      reloadStalePluginSession: vi.fn(async () => undefined),
      clearAgentAttention: vi.fn(async () => undefined),
      archiveAgentForClient: vi.fn(async (agentId: string) => {
        const archivedAt = "2026-09-09T00:00:00.000Z";
        archivedAtByAgent.set(agentId, archivedAt);
        return { archivedAt };
      }),
      replaceAgentRun: vi.fn(
        (...[agentId, _prompt, _options, start]: Parameters<AgentManager["replaceAgentRun"]>) =>
          emptyAgentStream(agentId, start),
      ),
      steerOrReplaceActiveTurn: vi.fn(),
      streamAgent: vi.fn(
        (...[agentId, _prompt, _options, start]: Parameters<AgentManager["streamAgent"]>) =>
          emptyAgentStream(agentId, start),
      ),
      runAgent: vi.fn(async () => ({
        sessionId: "session-classifier",
        finalText: "<paseo-group-category-match/>",
        timeline: [],
        canceled: false,
      })),
    } as unknown as AgentManager;
    const agentStorage = {
      get: vi.fn(async (agentId: string) => {
        const archivedAt = archivedAtByAgent.get(agentId);
        const activeAgent = agents.get(agentId);
        if (activeAgent) {
          return {
            id: agentId,
            provider: activeAgent.provider,
            cwd: activeAgent.cwd,
            createdAt: "2026-09-09T00:00:00.000Z",
            updatedAt: "2026-09-09T00:00:01.000Z",
            archivedAt: null,
            labels: activeAgent.labels ?? {},
            lastStatus: activeAgent.lifecycle,
            config: activeAgent.config,
          } as const;
        }
        return archivedAt
          ? ({
              id: agentId,
              provider: "claude",
              cwd: "/repo",
              createdAt: "2026-09-09T00:00:00.000Z",
              updatedAt: archivedAt,
              archivedAt,
              labels: {},
              lastStatus: "idle",
              config: null,
            } as const)
          : null;
      }),
    } as unknown as AgentStorage;
    const adapter: LarkChannelClientAdapter = {
      testConnection: vi.fn(async () => ({
        openId: "ou_bot",
        appId: "cli_test",
        name: "Paseo",
      })),
      startEvents: vi.fn(async () => ({ close: vi.fn() })),
      sendText: vi.fn(async () => undefined),
      replyToMessageInThread: vi.fn(async () => ({
        threadId: "omt_created",
        messageId: "om_ack",
      })),
      replyInThread: vi.fn(async () => ({
        threadId: "omt_reply",
        messageId: "om_reply",
      })),
      listChatBots: vi.fn(async () => [
        { openId: "ou_bot", name: "Paseo" },
        { openId: "ou_reviewer", name: "Reviewer" },
      ]),
      addBotToChat: vi.fn(async () => undefined),
      getMessage: vi.fn(async () => null),
      getMessageAsUser: vi.fn(async () => null),
      listChatMessages: vi.fn(async () => []),
      listChatMessagesAsUser: vi.fn(async () => []),
      listThreadMessages: vi.fn(async () => []),
      ...(options.withUserMentionSource
        ? { searchGroupMentionsAsUser: vi.fn(async () => []) }
        : {}),
    };
    const directoryStore = await LarkDirectoryStore.open({ paseoHome, logger });
    const directoryService = options.withDirectory
      ? new LarkDirectoryService(store, directoryStore, adapter, {
          getValidUserAccessToken: vi.fn(async () => "u-token"),
        } as unknown as LarkUserOAuthService)
      : null;
    const userOAuthStatus =
      options.userOAuthStatus ??
      ({
        appId: "cli_test",
        authorized: true,
        needsAuthorization: false,
        expiresAt: "2026-09-06T12:00:00.000Z",
        refreshTokenExpiresAt: "2026-10-06T12:00:00.000Z",
        openId: "ou_substitute",
        email: "zhangsan@example.com",
        displayName: "张三",
        scope:
          "offline_access im:chat:read im:chat.members:write_only im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user im:message:readonly search:message",
      } satisfies LarkUserOAuthStatus);
    const userOAuthService = {
      getStatus: vi.fn((appId: string) => options.userOAuthStatuses?.[appId] ?? userOAuthStatus),
      getValidUserAccessToken: vi.fn(async () => "u-token"),
    } as unknown as LarkUserOAuthService;
    const createAgent = vi.fn(async (...[input]: Parameters<BoundCreateAgentCommand>) => {
      const snapshot = makeAgent("agent-created", "idle");
      snapshot.labels = input.labels ?? {};
      agents.set(snapshot.id, snapshot);
      return {
        snapshot,
        liveSnapshot: snapshot,
        background: true,
        initialPromptStarted: false,
        initialPromptError: null,
      };
    }) as unknown as BoundCreateAgentCommand;
    // Seeded conversations represent real, correctly bound persisted Agents.
    const recordConversation = store.recordThreadConversation.bind(store);
    vi.spyOn(store, "recordThreadConversation").mockImplementation(async (botId, input) => {
      if (!agents.has(input.agentId)) {
        const existing = makeAgent(input.agentId, "idle");
        existing.labels = {
          "lark.botId": botId!,
          "paseo.lark.botId": botId!,
          "paseo.lark.appId": store.getBot(botId)?.config.appId ?? "",
        };
        agents.set(existing.id, existing);
      }
      await recordConversation(botId, input);
    });
    const assistantStore = {
      initialize: vi.fn(async () => {}),
      get: vi.fn(() => null),
    } as unknown as AssistantStore;
    const teamStore = {
      initialize: vi.fn(async () => {}),
      get: vi.fn(() => null),
    } as unknown as TeamStore;
    const voiceChanged = vi.fn();
    const preparation = options.preparation;
    const service = new LarkChannelService({
      agentMessages: createAgentMessageDeliveryStub(),
      ...(options.withPrivatePoller || options.withUserMentionSource ? { paseoHome } : {}),
      store,
      adapter,
      agentManager,
      agentStorage,
      createAgent,
      assistantStore,
      teamStore,
      logger,
      host: {
        emitStatusChanged: vi.fn(),
        emitVoiceSummaryChanged: voiceChanged,
        agentDockOutputSubmit: options.outputSubmit,
        agentDockTurnSource: options.turnSource,
        agentDockSupportsMcp: () => options.supportsMcp === true,
        ...options.commandHost,
      },
      ...(options.withVoice
        ? {
            voiceSummariesPath: path.join(paseoHome, "voice.json"),
            answersPath: path.join(paseoHome, "answers.json"),
          }
        : {}),
      directoryService,
      userOAuthService,
      ...(preparation ? { resolveVoicePreparation: () => preparation } : {}),
    });
    services.push(service);
    await service.initialize();
    const emitAgentState = async (agentId: string, lifecycle: ManagedAgent["lifecycle"]) =>
      (
        service as unknown as {
          handleAgentManagerEvent(event: AgentManagerEvent): Promise<void>;
        }
      ).handleAgentManagerEvent({
        type: "agent_state",
        agent: makeAgent(agentId, lifecycle),
      });
    const emitAgentEvent = async (event: AgentManagerEvent) =>
      (
        service as unknown as {
          handleAgentManagerEvent(event: AgentManagerEvent): Promise<void>;
        }
      ).handleAgentManagerEvent(event);

    return {
      voiceChanged,
      unsubscribeAgent,
      adapter,
      agentManager,
      agentStorage,
      agents,
      logger,
      botId: bot.id,
      createAgent,
      directoryStore,
      emitAgentEvent,
      emitAgentState,
      lastMessages,
      service,
      store,
      assistantStore,
      teamStore,
      userOAuthService,
    };
  }

  test.each(["p2p", "group", "group-read-failure"] as const)(
    "personal task history preserves conversation scope: %s",
    async (kind) => {
      const h = await createHarness({ withPrivatePoller: true });
      const chatType = kind === "p2p" ? "p2p" : "group";
      const messageId = "900001";
      const message = {
        messageId,
        chatId: "123",
        fromId: "456",
        type: 4,
        chatType: chatType === "p2p" ? 1 : 3,
        content: "Source context",
        createTime: Date.now(),
        position: 1427,
        threadId: messageId,
        rootId: null,
        parentId: null,
        atUserIds: [],
        atMe: false,
        cid: messageId,
        raw: {},
      };
      const recentHistory = vi.fn(async () => [message]);
      const threadHistory = vi.fn(async (_chat: string, _thread: string, before: number) => {
        if (kind !== "group") throw new Error("话题详情未读取成功，请重试。");
        return before === Number.MAX_SAFE_INTEGER ? [message] : [];
      });
      const service = asInternals<{
        userIdentity: {
          runtime: {
            requireConnection: () => { client: Parameters<typeof readPersonalTaskHistory>[0] };
          };
        };
        taskHistory: (
          config: LarkSubstituteMode,
          event: NormalizedLarkMessageEvent,
          window: { start: Date; end: Date },
        ) => Promise<NormalizedLarkMessageEvent[]>;
      }>(h.service);
      vi.spyOn(service.userIdentity.runtime, "requireConnection").mockReturnValue({
        client: { recentHistory, threadHistory },
      });
      const event = {
        ...transportIncoming(),
        messageId,
        chatId: message.chatId,
        chatType,
        threadId: messageId,
        rootMessageId: null,
        rawMessage: message,
      };
      const reading = service.taskHistory(
        {
          botId: h.botId,
          readIdentity: { type: "user", accountId: "personal-test" },
        } as LarkSubstituteMode,
        event,
        { start: new Date(message.createTime - 1000), end: new Date(message.createTime + 1000) },
      );
      if (kind === "group-read-failure") {
        await expect(reading).rejects.toThrow("话题详情未读取成功");
      } else {
        expect((await reading).map((item) => item.messageId)).toEqual([messageId]);
      }
      if (kind === "p2p") {
        expect(recentHistory).toHaveBeenCalledWith(
          message.chatId,
          message.createTime - 1000,
          undefined,
        );
        expect(threadHistory).not.toHaveBeenCalled();
      } else {
        expect(threadHistory).toHaveBeenCalledWith(
          message.chatId,
          messageId,
          Number.MAX_SAFE_INTEGER,
          50,
          undefined,
        );
        expect(recentHistory).not.toHaveBeenCalled();
      }
    },
  );

  test.each(["success", "success-context", "denied", "changed-user", "changed-context"] as const)(
    "private image source reaches native Agent input or fails explicitly: %s",
    async (outcome) => {
      const h = await createHarness({ withPrivatePoller: true });
      const mode = await h.service.createSubstituteMode({
        name: "Private image",
        enabled: false,
        botId: h.botId,
        privateScan: {
          enabled: true,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 10,
        },
        groupScan: {
          enabled: false,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 10,
        },
        disclosure: { enabled: false, prompt: "" },
        customPrompt: outcome.includes("context") ? "Context: {{context}}" : "",
        messageContext: {
          privatePreviousMessageCount: 2,
          groupPreviousMessageCount: 0,
          groupFollowingMessageCount: 0,
        },
        delaySeconds: 0,
        autoArchiveAgent: false,
        activeTimeRanges: [],
        allowlist: [],
        denylist: [],
        target: {
          kind: "workspace",
          provider: "claude",
          model: null,
          cwd: paseoHome,
          workspaceId: null,
        },
      });
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
        "base64",
      );
      const raw = {
        message_id: "om_private_image",
        chat_id: "oc_private_images",
        msg_type: "image",
        sender: { id: "ou_peer", id_type: "open_id", sender_type: "user" },
        body: { content: JSON.stringify({ image_key: "img_original" }) },
      };
      vi.mocked(h.adapter.getMessageAsUser!).mockResolvedValue(raw);
      h.adapter.downloadResource = vi.fn(async () => {
        throw new Error("bot denied");
      });
      h.adapter.downloadResourceAsUser = vi.fn(async () => {
        if (outcome === "denied") throw { code: 99991679, msg: "permission denied" };
        return Readable.from([png]);
      });
      await h.service.start();
      const originalStatus = h.userOAuthService.getStatus("cli_test");
      if (outcome === "changed-user")
        vi.mocked(h.userOAuthService.getStatus).mockReturnValue({
          ...originalStatus,
          openId: "ou_other",
        });
      if (outcome.includes("context"))
        vi.mocked(h.adapter.listChatMessagesAsUser!).mockImplementationOnce(async () => {
          if (outcome === "changed-context")
            vi.mocked(h.userOAuthService.getStatus).mockReturnValue({
              ...originalStatus,
              openId: "ou_other",
            });
          return [
            {
              message_id: "om_previous_private",
              chat_id: raw.chat_id,
              msg_type: "text",
              create_time: String(Date.now() - 10_000),
              body: { content: JSON.stringify({ text: "SOURCE_USER_CONTEXT" }) },
            },
          ];
        });
      const preparing = asInternals<{
        preparePrivateSubstituteReply(
          input: LarkPrivateSubstituteReplyPreparationInput,
        ): Promise<LarkPrivateSubstituteReplyPreparation>;
      }>(h.service).preparePrivateSubstituteReply({
        botId: h.botId,
        modeId: mode.id,
        matchedMode: {
          mode,
          substituteUser: { openId: "ou_substitute", name: "Substitute", email: null },
          messageAllowRules: [],
          messageDenyRules: [],
          groupAllowRules: [],
          groupDenyRules: [],
          groupContext: null,
        },
        event: {
          eventId: "private-scan:om_private_image",
          messageId: raw.message_id,
          chatId: raw.chat_id,
          chatType: "p2p",
          messageType: "image",
          threadId: null,
          rootMessageId: null,
          openId: "ou_peer",
          unionId: null,
          displayName: "Peer",
          topicName: "Image",
          text: "[图片1]",
          createTime: Date.now(),
          mentions: [],
        },
        supplementalEvents: [],
      });
      try {
        if (outcome !== "success" && outcome !== "success-context") {
          await expect(preparing).rejects.toThrow();
          expect(h.agentManager.streamAgent).not.toHaveBeenCalled();
          expect(h.adapter.downloadResource).not.toHaveBeenCalled();
          expect(h.service.listSubstituteTasks(mode.id)[0]).toMatchObject({
            status: "failed",
            failureStage: "processing",
          });
          if (outcome === "denied")
            expect(h.service.listSubstituteTasks(mode.id)[0]?.rawMessage).toEqual(raw);
          return;
        }
        await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledOnce());
        const providerInput = vi.mocked(h.agentManager.streamAgent).mock.calls[0]![1];
        expect(providerInput).toEqual([
          expect.objectContaining({
            type: "text",
            text: expect.stringContaining("om_private_image"),
          }),
          { type: "image", data: png.toString("base64"), mimeType: "image/png" },
        ]);
        if (outcome === "success-context") {
          expect(providerInput[0]).toMatchObject({
            text: expect.stringContaining("SOURCE_USER_CONTEXT"),
          });
          expect(h.adapter.listChatMessagesAsUser).toHaveBeenCalled();
          expect(h.adapter.listChatMessages).not.toHaveBeenCalled();
        }
        const invocation = h.service.getCurrentLarkInvocationContext("agent-created");
        expect(invocation).toMatchObject({
          historyAppId: "cli_test",
          historyUserOpenId: "ou_substitute",
        });
        expect(h.service.listSubstituteTasks(mode.id)[0]?.rawMessage).toEqual(raw);
        h.lastMessages.set("agent-created", "The image contains a pixel.");
        await h.emitAgentState("agent-created", "running");
        await h.emitAgentState("agent-created", "idle");
        const prepared = await preparing;
        expect(prepared).toMatchObject({
          kind: "answer",
          source: { messageId: raw.message_id, messageType: "image" },
          attachments: [{ type: "image", mimeType: "image/png" }],
        });
        if (prepared.kind === "answer")
          expect(await readFile(prepared.attachments![0]!.path)).toEqual(png);
      } finally {
        await h.service.stop();
      }
    },
  );

  test("B14 E3 stop joins owned preparation and disables every bot after raw subscription throw", async () => {
    const failure = new Error("raw channel subscription failed");
    let release!: () => void;
    let preparationSignal!: AbortSignal;
    const prepare: LarkVoicePreparation = (_binding, signal) => {
      preparationSignal = signal;
      return new Promise((resolve) => {
        release = () => resolve(null);
      });
    };
    prepare.cancellationSettlesResources = true;
    const h = await createHarness({ withVoice: true, preparation: prepare });
    const second = await h.store.configure({
      createNew: true,
      name: "Second bot",
      appId: "cli_second",
      appSecret: "secret",
      target: h.store.getBot(h.botId)!.config.target,
    });
    await h.store.setEnabled(second.id, true);
    const rawClose = vi.fn(() => {
      throw failure;
    });
    const otherClose = vi.fn();
    vi.mocked(h.adapter.startEvents)
      .mockResolvedValueOnce({ close: rawClose })
      .mockResolvedValueOnce({ close: otherClose });
    await h.service.start();
    expect(h.adapter.startEvents).toHaveBeenCalledTimes(2);
    expect((await h.service.getStatus()).bots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: h.botId, connectionStatus: "connected" }),
        expect.objectContaining({ id: second.id, connectionStatus: "connected" }),
      ]),
    );
    const transport = (h.service as unknown as { transport: LarkChannelTransport }).transport;
    await transport.conversation.beginVoiceSummary(
      {
        botId: h.botId,
        appId: "cli_test",
        chatId: "oc_1",
        agentId: "agent",
        userOpenId: "ou_1",
        replyMessageId: "answer",
        config: h.store.getBot(h.botId)!.config,
      },
      {
        actionId: "voice:agent:inv:turn",
        answerId: "inv",
        revision: 0,
        summaryText: "controlled",
        expiresAt: Date.now() + 60_000,
        operator: { principal: "ou_1", openId: "ou_1", unionId: null },
      },
    );
    let outcome = "pending";
    const joined = h.service.stop().then(
      () => {
        outcome = "resolved";
        return null;
      },
      (error: unknown) => {
        outcome = "rejected";
        return error;
      },
    );
    try {
      await vi.waitFor(() => expect(preparationSignal.aborted).toBe(true));
      expect(outcome).toBe("pending");
      expect(preparationSignal.aborted).toBe(true);
      expect(otherClose).toHaveBeenCalledTimes(1);
      expect(h.unsubscribeAgent).toHaveBeenCalledTimes(1);
      const state = h.service as unknown as {
        subscriptions: Map<unknown, unknown>;
        botIdentities: Map<unknown, unknown>;
        botIdentityProbes: Map<unknown, unknown>;
      };
      expect(state.subscriptions.size).toBe(0);
      expect(state.botIdentities.size).toBe(0);
      expect(state.botIdentityProbes.size).toBe(0);
      expect(
        (await h.service.getStatus()).bots.every((bot) => bot.connectionStatus === "disabled"),
      ).toBe(true);
      expect(h.service.supportsVoiceSummaries()).toBe(false);
      release();
      expect(await joined).toBe(failure);
      await h.service.stop();
      expect(rawClose).toHaveBeenCalledTimes(1);
      expect(otherClose).toHaveBeenCalledTimes(1);
      console.log(JSON.stringify({ e3: "service", outcome, ownersJoined: true }));
    } finally {
      release();
      await joined;
      await h.service.stop().catch(() => {});
    }
  });

  test("voice RPC projects only currently authorized canonical jobs and checks before cancelling", async () => {
    const h = await createHarness({ withVoice: true });
    const conversation = (h.service as unknown as { transport: LarkChannelTransport }).transport
      .conversation;
    const answer: LarkAnswerEvaluationRecord = {
      agentId: "agent",
      sessionId: "session",
      invocationId: "inv",
      turnId: "turn",
      carrierId: "carrier",
      source: { botId: h.botId, appId: "cli_test", chatId: "oc_1", messageId: "source" },
      delivery: { messageId: "answer", cardId: null, threadId: null },
      policySnapshot: { larkVoiceExpiresAt: Date.now() + 60_000 },
      rating: null,
      reason: null,
      comment: null,
      operatorId: null,
      revision: 0,
      updatedAt: 1,
    };
    const job: LarkVoiceSummaryJob = {
      actionId: "voice:agent:inv:turn",
      status: "unknown",
      audioFormat: null,
      audioBytes: null,
      replyTarget: null,
      error: "secret argv",
      updatedAt: 1,
      binding: {
        actionId: "voice:agent:inv:turn",
        answerId: "inv",
        revision: 0,
        summaryText: "secret original",
        operator: { principal: "ou_1", openId: "ou_1", unionId: null },
        expiresAt: answer.policySnapshot.larkVoiceExpiresAt as number,
        source: voiceSummarySource(answer),
      },
    };
    vi.spyOn(conversation, "getAnswerEvaluation").mockReturnValue(answer);
    vi.spyOn(conversation, "getVoiceSummary").mockReturnValue(job);
    vi.spyOn(conversation, "listVoiceSummaries").mockReturnValue([job]);
    const cancel = vi.spyOn(conversation, "cancelVoiceSummary").mockReturnValue(job);
    try {
      expect(h.service.listVoiceSummaries(1)).toHaveLength(1);
      expect(JSON.stringify(h.service.getVoiceSummary(job.actionId))).not.toContain("secret");
      expect(h.service.cancelVoiceSummary(job.actionId).status).toBe("unknown");
      expect(cancel).toHaveBeenCalledTimes(1);
      await h.store.setEnabled(h.botId, false);
      expect(h.store.getBot(h.botId)?.config.enabled).toBe(false);
      expect(h.service.listVoiceSummaries()).toEqual([]);
      expect(() => h.service.getVoiceSummary(job.actionId)).toThrow("not_found_or_forbidden");
      expect(() => h.service.cancelVoiceSummary(job.actionId)).toThrow("not_found_or_forbidden");
      expect(cancel).toHaveBeenCalledTimes(1);
      await h.store.setEnabled(h.botId, true);
      expect(h.store.getBot(h.botId)?.config.enabled).toBe(true);
      job.binding.operator.openId = "ou_other";
      expect(() => h.service.cancelVoiceSummary(job.actionId)).toThrow("not_found_or_forbidden");
      expect(cancel).toHaveBeenCalledTimes(1);
      job.binding.operator.openId = "ou_1";
      const revoked = vi
        .spyOn(conversation, "isSourceRevoked")
        .mockImplementation((target) => target.sourceMessageId === answer.delivery.messageId);
      expect(h.service.listVoiceSummaries()).toEqual([]);
      expect(() => h.service.getVoiceSummary(job.actionId)).toThrow("not_found_or_forbidden");
      expect(() => h.service.cancelVoiceSummary(job.actionId)).toThrow("not_found_or_forbidden");
      expect(cancel).toHaveBeenCalledTimes(1);
      revoked.mockRestore();
      vi.spyOn(conversation, "isSourceRevoked").mockReturnValue(true);
      expect(() => h.service.getVoiceSummary(job.actionId)).toThrow("not_found_or_forbidden");
    } finally {
      await h.service.stop();
    }
  });

  test("voice RPC reports missing capability instead of an empty success", async () => {
    const h = await createHarness();
    try {
      expect(() => h.service.listVoiceSummaries()).toThrow("capability_unavailable");
      expect(() => h.service.getVoiceSummary("untrusted")).toThrow("capability_unavailable");
      expect(() => h.service.cancelVoiceSummary("untrusted")).toThrow("capability_unavailable");
    } finally {
      await h.service.stop();
    }
  });

  test("voice changed uses persisted service facts and stops retained callbacks after channel stop", async () => {
    const h = await createHarness({ withVoice: true });
    const conversation = (h.service as unknown as { transport: LarkChannelTransport }).transport
      .conversation;
    const answer: LarkAnswerEvaluationRecord = {
      agentId: "agent",
      sessionId: "session",
      invocationId: "inv",
      turnId: "turn",
      carrierId: "carrier",
      source: { botId: h.botId, appId: "cli_test", chatId: "oc_1", messageId: "source" },
      delivery: { messageId: "answer", cardId: null, threadId: null },
      policySnapshot: { larkVoiceExpiresAt: Date.now() + 60_000 },
      rating: null,
      reason: null,
      comment: null,
      operatorId: null,
      revision: 0,
      updatedAt: 1,
    };
    try {
      await conversation.publishAnswerEvaluation(
        {
          botId: h.botId,
          appId: "cli_test",
          chatId: "oc_1",
          agentId: "agent",
          userOpenId: "ou_1",
          replyMessageId: "answer",
          sourceMessageId: "source",
          config: h.store.getBot(h.botId)!.config,
        },
        {
          agentId: "agent",
          invocationId: "inv",
          turnId: "turn",
          carrierId: "carrier",
          delivery: answer.delivery,
          answerText: "original",
        },
      );
      const canonical = conversation.getAnswerEvaluation("carrier")!;
      const job = await conversation.beginVoiceSummary(
        {
          botId: h.botId,
          appId: "cli_test",
          chatId: "oc_1",
          agentId: "agent",
          userOpenId: "ou_1",
          replyMessageId: "answer",
          sourceMessageId: "source",
          config: h.store.getBot(h.botId)!.config,
        },
        {
          actionId: "voice:agent:inv:turn",
          answerId: "inv",
          revision: 0,
          summaryText: "original",
          operator: { principal: "ou_1", openId: "ou_1", unionId: null },
          expiresAt: canonical.policySnapshot.larkVoiceExpiresAt as number,
        },
      );
      expect(job).not.toBeNull();
      expect(h.voiceChanged).toHaveBeenCalled();
      const latest = h.voiceChanged.mock.calls.at(-1)![0];
      expect(latest).toEqual(h.service.getVoiceSummary(job!.actionId));
      expect(JSON.stringify(h.voiceChanged.mock.calls)).not.toContain("summaryText");
      const count = h.voiceChanged.mock.calls.length;
      await h.service.stop();
      await conversation.close();
      expect(h.voiceChanged).toHaveBeenCalledTimes(count);
      expect(() => h.service.getVoiceSummary(job!.actionId)).toThrow("capability_unavailable");
    } finally {
      await h.service.stop();
    }
  });

  function transportIncoming(): NormalizedLarkMessageEvent {
    return {
      eventId: "ev-transport",
      messageId: "om-source",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_1",
      rootMessageId: "om-root",
      openId: "ou_1",
      unionId: null,
      text: "@Paseo help",
      topicName: "help",
      mentions: botMention(),
      createTime: Date.now(),
      displayName: "Alice",
    } as NormalizedLarkMessageEvent;
  }

  async function commandHarness(omitSettings = false) {
    const validateCommandAgent = vi.fn(async () => []);
    const getCommandProvider = vi.fn(async () => ({
      enabled: true,
      status: "ready",
      defaultModeId: "default",
      models: [{ id: "explicit-model", defaultThinkingOptionId: "high" }],
    }));
    const emitCommandConfigsChanged = vi.fn();
    const h = await createHarness({
      commandHost: {
        createCommandHistoryTransport: () => ({
          list: async () => ({ items: [], nextToken: null }),
          get: async (id) => ({
            message_id: id,
            chat_id: "oc_1",
            thread_id: "omt_1",
            create_time: "1",
            msg_type: "text",
            body: { content: '{"text":"历史根消息"}' },
          }),
          resource: async () => {
            throw new Error("No history attachment in fixture");
          },
        }),
        getCommandProject: vi.fn(async () => ({ rootPath: paseoHome, archivedAt: null })) as never,
        validateCommandAgent,
        getCommandProvider: getCommandProvider as never,
        emitCommandConfigsChanged,
      },
    });
    const config = await h.service.commandTasks.create({
      name: "Alert",
      description: "Read alert",
      command: "/C1",
      enabled: true,
      botId: h.botId,
      prompt: "Read only",
      target: {
        kind: "workspace",
        provider: "claude",
        model: "explicit-model",
        modeId: omitSettings ? null : "plan",
        thinkingOptionId: omitSettings ? null : "high",
        cwd: paseoHome,
        workspaceId: null,
        projectId: "project",
      },
    });
    return { ...h, config, validateCommandAgent, getCommandProvider, emitCommandConfigsChanged };
  }

  test("command service executes Bash with Project variables and no Agent or automatic reply", async () => {
    const h = await commandHarness();
    enableTransport(h);
    const config = await h.service.commandTasks.update(h.config.id, {
      processingType: "bash",
      bashScript: "printf '%s' {{message_text}}",
    });
    h.agentManager.runAgent = vi.fn() as never;
    await h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      text: "@Paseo /C1 hello",
    });
    expect(config?.processingType).toBe("bash");
    expect(h.service.commandTasks.store.listExecutions()[0]).toMatchObject({
      status: "completed",
      agentId: null,
      replyMessageId: null,
      bashResult: { stdout: "hello", stderr: "", exitCode: 0 },
    });
    expect(h.agentManager.runAgent).not.toHaveBeenCalled();
    expect(h.createAgent).not.toHaveBeenCalled();
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test.each([true, false])(
    "bot prompt variables retain internal context with prompt inputs %s",
    async (include) => {
      const h = await createHarness();
      enableTransport(h);
      await h.service.configure({
        botId: h.botId,
        customPrompt: "提取={{extracted}}",
        includeCurrentMessage: include,
        includeInvocationContext: include,
        promptVariables: [{ name: "extracted", type: "regex", pattern: "Paseo (.*)" }],
      });
      await h.service.start();
      const source = transportIncoming();
      await h.service.handleIncomingEvent(h.botId, source);
      await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
      const prompt = vi.mocked(h.agentManager.streamAgent).mock.calls[0]![1];
      expect(prompt).toContain("提取=help");
      expect(prompt.includes("@Paseo help")).toBe(include);
      expect(prompt.includes("<lark_invocation_context>")).toBe(include);
      expect(h.service.getCurrentLarkInvocationContext("agent-created")).toMatchObject({
        messageId: source.messageId,
      });
      await h.service.stop();
    },
  );

  test("command tasks open native sessions with the protected original bot binding", async () => {
    const h = await commandHarness();
    const openSession = vi.fn(async (input: SessionOpenWireRequest) => ({
      ...input,
      mcpServerOwners: {},
    }));
    const plugins: PluginSessionsRuntime = {
      openSession,
      sessionLaunched: () => {},
      sessionLaunchFailed: () => {},
      refreshSession: async () => ({ stale: false }),
      sessionTools: () => [],
      closeSession: () => {},
      callTool: async () => ({ content: [] }),
    };
    const sessions = withLarkAgentBotSessions(plugins, (botId) => h.store.getBot(botId));
    const createAgent = vi.mocked(h.createAgent).getMockImplementation()!;
    let profile: string | undefined;
    vi.mocked(h.createAgent).mockImplementationOnce(async (input) => {
      const opened = await sessions.openSession({
        agentId: "agent-created",
        provider: input.provider,
        cwd: input.cwd,
        workspaceId: input.workspaceId ?? null,
        title: input.title ?? null,
        background: false,
        reason: "create",
        purpose: "interactive",
        labels: input.labels ?? {},
        metadata: {},
        env: { HOME: paseoHome },
        tools: [],
        mcpServers: {},
      });
      profile = opened.env.LARKSUITE_CLI_CONFIG_DIR;
      expect(opened.env.LARKSUITE_CLI_PROFILE).toBe("cli_test");
      return createAgent(input);
    });
    h.agentManager.runAgent = vi.fn(async () => ({
      finalText: "bound answer",
      canceled: false,
    })) as never;
    try {
      await h.service.handleIncomingEvent(h.botId, {
        ...transportIncoming(),
        text: "@Paseo /C1 你好",
      });
      expect(h.service.commandTasks.store.listExecutions()[0]).toMatchObject({
        status: "completed",
        agentId: "agent-created",
        error: null,
      });
      expect(openSession).toHaveBeenCalledWith(
        expect.objectContaining({
          labels: expect.objectContaining({
            "lark.commandConfigId": h.config.id,
            "lark.botId": h.botId,
            "paseo.lark.botId": h.botId,
            "paseo.lark.appId": "cli_test",
          }),
        }),
      );
      expect(h.agentManager.runAgent).toHaveBeenCalledOnce();
    } finally {
      sessions.closeSession("agent-created");
      if (profile) await rm(profile, { recursive: true, force: true });
    }
  });

  test("command execution resolves omitted settings through the native provider host", async () => {
    const h = await commandHarness(true);
    h.agentManager.runAgent = vi.fn(async () => ({
      finalText: "answer",
      canceled: false,
    })) as never;
    await h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      text: "@Paseo /C1 investigate",
    });
    expect(h.getCommandProvider).toHaveBeenCalledWith({
      provider: "claude",
      cwd: paseoHome,
      wait: true,
    });
    expect(h.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          model: "explicit-model",
          modeId: "default",
          thinkingOptionId: "high",
        }),
      }),
    );
    expect(h.service.commandTasks.store.listExecutions()[0]?.status).toBe("completed");
  });

  test("command tasks dispatch native explicit targets exclusively and preserve the original topic", async () => {
    const h = await commandHarness();
    h.agentManager.runAgent = vi.fn(async () => ({
      finalText: "command answer",
      canceled: false,
    })) as never;
    const manual = vi.spyOn(
      asInternals<{
        cancelSubstituteRepliesForManualMessage: (...args: unknown[]) => Promise<boolean>;
      }>(h.service),
      "cancelSubstituteRepliesForManualMessage",
    );
    const processors = vi.spyOn(
      asInternals<{ enqueueGroupMessageProcessorEvents: (...args: unknown[]) => Promise<boolean> }>(
        h.service,
      ),
      "enqueueGroupMessageProcessorEvents",
    );
    const event = { ...transportIncoming(), text: "@Paseo /C1 investigate" };
    await h.service.handleIncomingEvent(h.botId, event);
    await h.service.handleIncomingEvent(h.botId, event);
    expect(manual).not.toHaveBeenCalled();
    expect(processors).not.toHaveBeenCalled();
    expect(h.createAgent).toHaveBeenCalledOnce();
    expect(h.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project",
        cwd: paseoHome,
        config: expect.objectContaining({
          model: "explicit-model",
          modeId: "plan",
          thinkingOptionId: "high",
          systemPrompt: expect.stringContaining("Read only"),
        }),
        labels: expect.objectContaining({ "lark.commandConfigId": h.config.id }),
      }),
    );
    expect(h.agentManager.runAgent).toHaveBeenCalledWith(
      "agent-created",
      expect.stringContaining("investigate"),
      expect.anything(),
    );
    expect(h.agentManager.runAgent).not.toHaveBeenCalledWith(
      "agent-created",
      expect.stringContaining("/C1"),
      expect.anything(),
    );
    expect(h.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      event.messageId,
      expect.stringContaining("command answer"),
    );
    expect(h.store.findConversationByThread(h.botId, event.chatId, event.threadId!)).toBeNull();
    expect(h.service.commandTasks.store.listExecutions()[0]).toMatchObject({
      status: "completed",
      request: "investigate",
      rootId: event.rootMessageId,
      agentId: "agent-created",
    });
    expect(h.validateCommandAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "claude",
        model: "explicit-model",
        modeId: "plan",
        thinkingOptionId: "high",
      }),
    );
    expect(h.emitCommandConfigsChanged).toHaveBeenCalledWith([h.config]);
  });

  test("command help lists disabled entries and empty commands do not create agents or executions", async () => {
    const h = await commandHarness();
    await h.service.commandTasks.update(h.config.id, { enabled: false });
    await h.service.handleIncomingEvent(h.botId, { ...transportIncoming(), text: "@Paseo /help" });
    expect(h.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om-source",
      expect.stringContaining("/c1"),
    );
    await h.service.commandTasks.update(h.config.id, { enabled: true });
    await h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      messageId: "empty",
      eventId: "empty",
      text: "@Paseo /c1",
    });
    expect(h.createAgent).not.toHaveBeenCalled();
    expect(h.service.commandTasks.store.listExecutions()).toEqual([]);
    expect(h.adapter.replyInThread).toHaveBeenLastCalledWith(
      expect.anything(),
      "empty",
      expect.stringContaining("请求"),
    );
  });

  test("command provider failures remain consumed with durable error and no default agent", async () => {
    const h = await commandHarness();
    h.agentManager.runAgent = vi.fn(async () => {
      throw new Error("native failed");
    });
    await h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      text: "@Paseo /c1 investigate",
    });
    expect(h.createAgent).toHaveBeenCalledOnce();
    expect(h.service.commandTasks.store.listExecutions()[0]).toMatchObject({
      status: "failed",
      error: "native failed",
    });
  });

  test("command delivery records the actual transport error and retains the native result", async () => {
    const h = await commandHarness();
    h.agentManager.runAgent = vi.fn(async () => ({
      finalText: "native answer",
      canceled: false,
    })) as never;
    vi.mocked(h.adapter.replyInThread).mockRejectedValueOnce(
      new Error("99991679: missing im:message permission"),
    );
    await h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      text: "@Paseo /c1 investigate",
    });
    expect(h.service.commandTasks.store.listExecutions()[0]).toMatchObject({
      status: "failed",
      error: "99991679: missing im:message permission",
      result: "native answer",
      agentId: "agent-created",
      identityDelivery: {
        chatId: "oc_1",
        body: "【机器人代答】\n\nnative answer",
        status: "discarded",
        error: "发送未开始，已丢弃。",
      },
    });
    expect(h.adapter.replyInThread).toHaveBeenCalledOnce();
    expect(h.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om-source",
      expect.stringContaining("native answer"),
    );
    expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(h.adapter.sendText).not.toHaveBeenCalled();
    expect(h.agentManager.runAgent).toHaveBeenCalledOnce();
    expect(h.createAgent).toHaveBeenCalledOnce();
  });

  test("default thread replies still absorb transport failures and publish the actual error", async () => {
    const h = await createHarness();
    const error = new Error("default transport failed");
    vi.mocked(h.adapter.replyInThread).mockRejectedValueOnce(error);
    const sender = asInternals<{
      sendThreadTextSafe: (
        botId: string,
        config: StoredLarkChannelConfig,
        messageId: string,
        text: string,
      ) => Promise<unknown>;
    }>(h.service);
    const log = vi.spyOn(h.logger, "error");
    await expect(
      sender.sendThreadTextSafe(h.botId, h.store.getBot(h.botId)!.config, "om-source", "answer"),
    ).resolves.toBeNull();
    expect(log).toHaveBeenCalledWith(
      { err: error, messageId: "om-source" },
      "Failed to send Lark thread message",
    );
  });

  test.each(["unknown", "disabled", "prefix", "not-mentioned"])(
    "command %s retains the unchanged fallback pipeline",
    async (kind) => {
      const h = await commandHarness();
      if (kind === "disabled") await h.service.commandTasks.update(h.config.id, { enabled: false });
      const manual = vi.spyOn(
        asInternals<{
          cancelSubstituteRepliesForManualMessage: (...args: unknown[]) => Promise<boolean>;
        }>(h.service),
        "cancelSubstituteRepliesForManualMessage",
      );
      let text = "@Paseo /c1 request";
      if (kind === "unknown") text = "@Paseo /unknown request";
      if (kind === "prefix") text = "@Paseo /c10 request";
      const event = {
        ...transportIncoming(),
        text,
        ...(kind === "not-mentioned" ? { mentions: [] } : {}),
      };
      await h.service.handleIncomingEvent(h.botId, event);
      expect(manual).toHaveBeenCalled();
      expect(h.service.commandTasks.store.listExecutions()).toEqual([]);
      expect(event.text).toContain("request");
      if (kind === "not-mentioned") expect(h.createAgent).not.toHaveBeenCalled();
      else
        expect(h.createAgent).toHaveBeenCalledWith(
          expect.objectContaining({
            cwd: "/repo",
            config: expect.not.objectContaining({ model: "explicit-model" }),
          }),
        );
    },
  );

  test.each(["unpaired", "stale", "self"])(
    "command %s cannot bypass existing admission guards",
    async (kind) => {
      const h = await commandHarness();
      const event = { ...transportIncoming(), text: "@Paseo /c1 request" };
      if (kind === "unpaired") {
        event.openId = "unknown-human";
        event.chatId = "unknown-chat";
      }
      if (kind === "stale") {
        event.createTime = Date.now() - 60_000;
        asInternals<{ reconnectEventCutoff: number }>(h.service).reconnectEventCutoff = Date.now();
      }
      if (kind === "self") {
        event.senderType = "app";
        event.senderAppId = "cli_test";
        event.openId = "ou_bot";
      }
      await h.service.handleIncomingEvent(h.botId, event);
      expect(h.createAgent).not.toHaveBeenCalled();
      expect(h.service.commandTasks.store.listExecutions()).toEqual([]);
      if (kind === "unpaired")
        expect(h.store.getStatus().pendingPairings).toEqual(
          expect.arrayContaining([expect.objectContaining({ openId: "unknown-human" })]),
        );
      else expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    },
  );

  test("command attachment-only requests preserve source resources without an empty hint", async () => {
    const h = await commandHarness();
    h.adapter.downloadResource = vi.fn(async () => Readable.from([Buffer.from("alert body")]));
    h.agentManager.runAgent = vi.fn(async () => ({
      finalText: "file answer",
      canceled: false,
    })) as never;
    await h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      text: "@Paseo /c1",
      resources: [{ type: "file", key: "file-key", name: "alert.txt" }],
    });
    expect(h.adapter.downloadResource).toHaveBeenCalledWith(
      expect.anything(),
      "om-source",
      "file-key",
      "file",
    );
    expect(h.agentManager.runAgent).toHaveBeenCalledWith(
      "agent-created",
      expect.stringContaining("<attachments"),
      expect.anything(),
    );
    expect(h.service.commandTasks.store.listExecutions()[0]).toMatchObject({
      status: "completed",
      request: "",
      attachments: [{ type: "file", fileKey: "file-key", name: "alert.txt" }],
    });
  });

  test.each([false, true])(
    "command resource failures persist the real error without partial Agent work (partial=%s)",
    async (partial) => {
      const h = await commandHarness();
      h.adapter.downloadResource = vi.fn(async (_config, _message, key) => {
        if (key === "bad")
          throw { response: { data: { code: 99991679, msg: "attachment permission denied" } } };
        return Readable.from([Buffer.from("good body")]);
      });
      const resources: NonNullable<NormalizedLarkMessageEvent["resources"]> = [
        { type: "file", key: "bad", name: "bad.txt" },
      ];
      if (partial) resources.unshift({ type: "file", key: "good", name: "good.txt" });
      await h.service.handleIncomingEvent(h.botId, {
        ...transportIncoming(),
        text: partial ? "@Paseo /c1 inspect both" : "@Paseo /c1",
        resources,
      });
      expect(h.service.commandTasks.store.listExecutions()[0]).toMatchObject({
        status: "failed",
        error: expect.stringContaining("99991679"),
        agentId: null,
        attachments: expect.arrayContaining([{ type: "file", fileKey: "bad", name: "bad.txt" }]),
      });
      expect(h.createAgent).not.toHaveBeenCalled();
      expect(h.agentManager.runAgent).not.toHaveBeenCalled();
    },
  );

  test("command config deletion cancels native delivery without default fallback", async () => {
    const h = await commandHarness();
    let resolve!: (result: { finalText: string; canceled: boolean }) => void;
    const gate = new Promise<{ finalText: string; canceled: boolean }>((done) => {
      resolve = done;
    });
    h.agentManager.runAgent = vi.fn(async () => gate) as never;
    const incoming = h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      text: "@Paseo /c1 request",
    });
    await vi.waitFor(() => expect(h.agentManager.runAgent).toHaveBeenCalledOnce());
    await h.service.commandTasks.delete(h.config.id);
    resolve({ finalText: "late answer", canceled: false });
    await incoming;
    expect(h.agentManager.cancelAgentRun).toHaveBeenCalledWith("agent-created");
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    expect(h.createAgent).toHaveBeenCalledOnce();
    expect(h.service.commandTasks.store.listExecutions()[0]?.status).toBe("cancelled");
    expect(h.emitCommandConfigsChanged).toHaveBeenLastCalledWith([]);
  });

  test("command CRUD rejects nonexistent bots and publishes no invalid config", async () => {
    const h = await commandHarness();
    const storedConfigs = structuredClone(h.service.commandTasks.store.list());
    await expect(
      h.service.commandTasks.create({ ...h.config, botId: "missing", command: "c2" }),
    ).rejects.toThrow();
    const host = asInternals<{
      host: import("./lark-channel-service.js").LarkChannelServiceHost;
    }>(h.service).host;
    vi.mocked(host.getCommandProject!).mockResolvedValueOnce(null);
    await expect(
      h.service.commandTasks.update(h.config.id, {
        target: { ...h.config.target, projectId: "missing-project" },
      }),
    ).rejects.toThrow("指令任务 Project 不可用");
    expect(h.service.commandTasks.store.list()).toEqual(storedConfigs);
    expect(h.emitCommandConfigsChanged).toHaveBeenCalledOnce();
    expect(h.service.supportsCommandTasks()).toBe(true);
    expect((await createHarness()).service.supportsCommandTasks()).toBe(false);
  });

  test("command replies retain the configured sender mention for help and task results", async () => {
    const h = await commandHarness();
    await h.store.configure({ botId: h.botId, replyMentionSender: true });
    await h.service.handleIncomingEvent(h.botId, { ...transportIncoming(), text: "@Paseo /help" });
    expect(h.adapter.replyInThread).toHaveBeenLastCalledWith(
      expect.anything(),
      "om-source",
      expect.stringContaining('user_id="ou_1"'),
    );
    await h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      messageId: "task",
      eventId: "task",
      text: "@Paseo /c1 request",
    });
    expect(h.adapter.replyInThread).toHaveBeenLastCalledWith(
      expect.anything(),
      "task",
      expect.stringContaining('user_id="ou_1"'),
    );
    await h.store.configure({ botId: h.botId, replyMentionSender: false });
    await h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      messageId: "quiet-help",
      eventId: "quiet-help",
      text: "@Paseo /help",
    });
    expect(h.adapter.replyInThread).toHaveBeenLastCalledWith(
      expect.anything(),
      "quiet-help",
      expect.not.stringContaining("<at"),
    );
  });

  test("command credentials changed during a native run block all later output", async () => {
    const h = await commandHarness();
    let resolve!: (result: { finalText: string; canceled: boolean }) => void;
    const gate = new Promise<{ finalText: string; canceled: boolean }>((done) => {
      resolve = done;
    });
    h.agentManager.runAgent = vi.fn(async () => gate) as never;
    const incoming = h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      text: "@Paseo /c1 request",
    });
    await vi.waitFor(() => expect(h.agentManager.runAgent).toHaveBeenCalledOnce());
    await h.store.configure({ botId: h.botId, appSecret: "replacement" });
    resolve({ finalText: "old credential answer", canceled: false });
    await incoming;
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(h.adapter.sendText).not.toHaveBeenCalled();
    expect(h.agentManager.cancelAgentRun).toHaveBeenCalledWith("agent-created");
    expect(h.createAgent).toHaveBeenCalledOnce();
    expect(h.service.commandTasks.store.listExecutions()[0]).toMatchObject({
      status: "cancelled",
      error: expect.stringContaining("机器人凭证已变更"),
    });
  });

  test.each([232011, 99991679])(
    "classifies bot discovery API error %s without leaking credentials",
    async (code) => {
      const h = await createHarness();
      const warn = vi.spyOn(h.logger, "warn");
      const debug = vi.spyOn(h.logger, "debug");
      vi.mocked(h.adapter.listChatBots).mockRejectedValue({
        response: { data: { code, msg: "SECRET", log_id: "log-discovery" } },
        config: { headers: { Authorization: "SECRET" } },
      });
      const bots = await (
        h.service as unknown as {
          listAvailableChatBots(input: {
            botId: string;
            config: unknown;
            event: NormalizedLarkMessageEvent;
          }): Promise<unknown[]>;
        }
      ).listAvailableChatBots({
        botId: h.botId,
        config: h.store.getBots()[0]!.config,
        event: transportIncoming(),
      });
      expect(bots).toEqual([]);
      if (code === 232011) {
        expect(warn).not.toHaveBeenCalled();
        expect(debug).toHaveBeenCalledWith(
          expect.objectContaining({
            botId: h.botId,
            chatId: "oc_1",
            err: expect.objectContaining({ code }),
          }),
          expect.any(String),
        );
      } else {
        expect(warn).toHaveBeenCalledWith(
          expect.objectContaining({
            err: expect.objectContaining({ code, logId: "log-discovery" }),
          }),
          "Failed to discover Lark bots in chat",
        );
      }
      expect(JSON.stringify([...warn.mock.calls, ...debug.mock.calls])).not.toContain("SECRET");
    },
  );

  function userMentionEvent(messageId = "om_user_mention"): NormalizedLarkMessageEvent {
    return {
      ...transportIncoming(),
      eventId: `user-mention:${messageId}`,
      messageId,
      chatId: "oc_new_group",
      threadId: null,
      rootMessageId: null,
      createTime: Date.now(),
      text: "@张三 帮忙排查结算问题",
      mentions: [
        {
          key: "@_user_1",
          name: "张三",
          openId: "ou_substitute",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    };
  }
  function userMentionMode(
    h: Awaited<ReturnType<typeof createHarness>>,
    delaySeconds = 0,
    groupCategory = false,
  ) {
    return h.service.createSubstituteMode({
      name: "oncall",
      botId: h.botId,
      enabled: true,
      delaySeconds,
      privateScan: {
        enabled: false,
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: 10,
      },
      groupScan: {
        enabled: false,
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: 10,
      },
      disclosure: { enabled: true, prompt: "【替身回复】" },
      customPrompt: "",
      activeTimeRanges: [],
      audienceAllowlist: groupCategory
        ? [{ id: "group-ai", type: "group_ai_category", description: "结算 oncall 群" }]
        : [{ id: "group", type: "group", chatId: "oc_new_group", groupId: null, name: "新群" }],
      audienceDenylist: [],
      questionAllowlist: [],
      questionDenylist: [],
      allowlist: [],
      denylist: [],
      target: {
        kind: "workspace",
        provider: "claude",
        model: null,
        cwd: "/repo",
        workspaceId: null,
        projectId: "prj-support",
      },
    });
  }
  test("skips the pending reply when the substitute owner replies during the default wait", async () => {
    vi.useFakeTimers();
    const h = await createHarness();
    await userMentionMode(h, DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS);
    await h.service.handleIncomingEvent(h.botId, userMentionEvent());
    await vi.advanceTimersByTimeAsync(300_000);
    await h.service.handleIncomingEvent(h.botId, {
      ...userMentionEvent("om_manual"),
      openId: "ou_substitute",
      mentions: [],
      text: "我已处理",
    });
    expect(h.service.listSubstituteTasks()[0]).toMatchObject({
      status: "skipped",
      error: "本人已手动回复，替身不再重复回答",
    });
    await advanceSubstituteDelay(h.service);
    expect(h.createAgent).not.toHaveBeenCalled();
    await h.service.handleIncomingEvent(h.botId, userMentionEvent("om_new_question"));
    await advanceSubstituteDelay(h.service);
    await vi.waitFor(() => expect(h.createAgent).toHaveBeenCalledTimes(1));
  });

  test("does not let the bot listener schedule delayed personal-read substitute replies", async () => {
    vi.useFakeTimers();
    const h = await createHarness();
    const account = await h.service.userIdentity.store.connect({
      account: { userId: "1", name: "Owner" },
      credentials: {
        userId: "1",
        region: "feishu",
        cookies: { session: "isolated" },
        savedAt: 1,
        deviceId: "d",
        appKey: "key",
        csrfToken: "csrf",
        webAppId: "1",
      },
    });
    vi.spyOn(h.service.userIdentity.runtime, "requireConnection").mockReturnValue({
      account: { version: 1, userId: "1", region: "feishu" },
    } as never);
    const mode = await h.service.createSubstituteMode(
      LarkSubstituteModeCreateInputSchema.parse({
        name: "个人读取机器人回答",
        botId: h.botId,
        readIdentity: { type: "user", accountId: account.id },
        replyIdentity: { type: "bot", botId: h.botId },
        enabled: true,
        sendMode: "auto",
        delaySeconds: 600,
        disclosure: { enabled: false, prompt: "" },
        target: { kind: "workspace", provider: "claude", cwd: "/repo", workspaceId: null },
        allowlist: [{ id: "all", type: "all" }],
        listenChats: ["10"],
        messageContext: {
          privatePreviousMessageCount: 0,
          groupPreviousMessageCount: 0,
          groupFollowingMessageCount: 0,
        },
      }),
    );
    await h.service.handleIncomingEvent(h.botId, {
      ...userMentionEvent("om_personal_read"),
      chatId: "10",
    });
    expect(h.service.listSubstituteTasks(mode.id)).toEqual([]);
    await vi.advanceTimersByTimeAsync(600_000);
    await asInternals<{ substituteDebouncer: LarkSubstituteDebouncer }>(
      h.service,
    ).substituteDebouncer.settled();
    expect(h.service.listSubstituteTasks(mode.id)).toEqual([]);
    expect(h.createAgent).not.toHaveBeenCalled();
  });

  test.each(["other-chat", "other-sender", "older", "app"] as const)(
    "does not cancel a pending substitute reply for %s messages",
    async (kind) => {
      vi.useFakeTimers();
      const h = await createHarness();
      await userMentionMode(h, 600);
      const question = userMentionEvent();
      await h.service.handleIncomingEvent(h.botId, question);
      await vi.advanceTimersByTimeAsync(300_000);
      await h.service.handleIncomingEvent(h.botId, {
        ...userMentionEvent("om_unrelated"),
        chatId: kind === "other-chat" ? "oc_elsewhere" : question.chatId,
        openId: kind === "other-sender" ? "ou_somebody_else" : "ou_substitute",
        senderType: kind === "app" ? "app" : "user",
        createTime: kind === "older" ? question.createTime! - 1000 : Date.now(),
        mentions: [],
        text: "收到",
      });
      expect(h.service.listSubstituteTasks()[0]?.status).toBe("pending");
      await advanceSubstituteDelay(h.service);
      await vi.waitFor(() => expect(h.createAgent).toHaveBeenCalledTimes(1));
    },
  );

  test("keeps a new merged question pending when an older manual reply arrives late", async () => {
    vi.useFakeTimers();
    const h = await createHarness();
    await userMentionMode(h, 600);
    const first = userMentionEvent();
    await h.service.handleIncomingEvent(h.botId, first);
    await vi.advanceTimersByTimeAsync(60_000);
    await h.service.handleIncomingEvent(h.botId, userMentionEvent("om_followup"));
    await h.service.handleIncomingEvent(h.botId, {
      ...userMentionEvent("om_old_manual"),
      openId: "ou_substitute",
      createTime: first.createTime! + 30_000,
      mentions: [],
      text: "上一条已处理",
    });
    expect(h.service.listSubstituteTasks()[0]).toMatchObject({
      messageId: "om_followup",
      status: "pending",
    });
    await advanceSubstituteDelay(h.service);
    await vi.waitFor(() => expect(h.createAgent).toHaveBeenCalledTimes(1));
  });

  test.each(["deadline", "restart"] as const)(
    "checks historical owner replies before the %s execution",
    async (stage) => {
      vi.useFakeTimers();
      const h = await createHarness();
      await userMentionMode(h, 600);
      const question = userMentionEvent();
      await h.service.handleIncomingEvent(h.botId, question);
      const manual = {
        message_id: "om_manual_missing_event",
        chat_id: question.chatId,
        msg_type: "text",
        sender: { id: "ou_substitute", id_type: "open_id", sender_type: "user" },
        create_time: String(question.createTime! + 300_000),
        body: { content: '{"text":"我已处理"}' },
      };
      vi.mocked(h.adapter.listChatMessages!).mockResolvedValue([manual]);
      vi.mocked(h.adapter.listChatMessagesAsUser!).mockResolvedValue([manual]);
      if (stage === "restart") {
        await asInternals<{ substituteDebouncer: LarkSubstituteDebouncer }>(
          h.service,
        ).substituteDebouncer.clear();
        vi.mocked(h.adapter.getMessageAsUser!).mockResolvedValue({
          message_id: question.messageId,
          chat_id: question.chatId,
          msg_type: "text",
          sender: { id: question.openId, id_type: "open_id", sender_type: "user" },
          create_time: String(question.createTime),
          body: { content: '{"text":"@_user_1 帮忙排查"}' },
          mentions: [{ key: "@_user_1", name: "张三", id: { open_id: "ou_substitute" } }],
        });
        await asInternals<{ restoreScheduledGroupSubstituteTasks(): Promise<void> }>(
          h.service,
        ).restoreScheduledGroupSubstituteTasks();
      }
      await advanceSubstituteDelay(h.service);
      expect(h.service.listSubstituteTasks()[0]).toMatchObject({ status: "skipped" });
      expect(h.createAgent).not.toHaveBeenCalled();
    },
  );

  test("discovers a mention in an unknown group with both backfills disabled", async () => {
    vi.useFakeTimers();
    const h = await createHarness({ withUserMentionSource: true });
    vi.mocked(h.adapter.searchGroupMentionsAsUser!).mockResolvedValue([
      {
        message_id: "om_discovered",
        chat_id: "oc_new_group",
        msg_type: "text",
        sender: { id: "ou_1", id_type: "open_id", sender_type: "user" },
        create_time: String(Date.now()),
        body: { content: '{"text":"@_user_1 帮忙排查"}' },
        mentions: [{ key: "@_user_1", name: "张三", id: { open_id: "ou_substitute" } }],
      },
    ]);
    await userMentionMode(h, 600);
    await vi.waitFor(() => expect(h.service.listSubstituteTasks()).toHaveLength(1));
    expect(h.adapter.searchGroupMentionsAsUser).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      expect.anything(),
      "ou_substitute",
      "u-token",
    );
    expect(h.service.listSubstituteTasks()).toEqual([
      expect.objectContaining({
        messageId: "om_discovered",
        source: "group_listener",
        status: "pending",
      }),
    ]);
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    await h.service.stop();
  });
  test("does not keep extending delay when overlapping discovery repeats buffered mentions", async () => {
    vi.useFakeTimers();
    const h = await createHarness();
    await userMentionMode(h, 60);
    const first = userMentionEvent("om_first");
    const second = userMentionEvent("om_second");
    await h.service.handleIncomingEvent(h.botId, first);
    await h.service.handleIncomingEvent(h.botId, second);
    await vi.advanceTimersByTimeAsync(30000);
    await h.service.handleIncomingEvent(h.botId, first);
    await h.service.handleIncomingEvent(h.botId, second);
    await vi.advanceTimersByTimeAsync(30000);
    await vi.waitFor(() => expect(h.createAgent).toHaveBeenCalledTimes(1));
    expect(h.createAgent).toHaveBeenCalledTimes(1);
    expect(h.service.listSubstituteTasks()[0]?.messageId).toBe("om_second");
    await h.service.stop();
  });
  test.each(["delayed", "startup"] as const)(
    "rejects a changed bot App ID before %s substitute message reads",
    async (stage) => {
      vi.useFakeTimers();
      const h = await createHarness();
      await userMentionMode(h, 60);
      await h.service.handleIncomingEvent(h.botId, userMentionEvent("om_original_app"));
      expect(h.service.listSubstituteTasks()[0]?.status).toBe("pending");
      if (stage === "startup") {
        await asInternals<{ substituteDebouncer: LarkSubstituteDebouncer }>(
          h.service,
        ).substituteDebouncer.clear();
      }
      const bot = h.store.getBot(h.botId)!;
      await h.store.configure({
        botId: h.botId,
        name: bot.name,
        appId: "cli_replacement",
        appSecret: "replacement-secret",
        target: bot.config.target,
      });
      vi.mocked(h.adapter.getMessageAsUser!).mockClear();
      vi.mocked(h.adapter.listChatMessages!).mockClear();
      if (stage === "startup") {
        await asInternals<{ restoreScheduledGroupSubstituteTasks(): Promise<void> }>(
          h.service,
        ).restoreScheduledGroupSubstituteTasks();
      } else {
        await vi.advanceTimersByTimeAsync(60_000);
        await asInternals<{ substituteDebouncer: LarkSubstituteDebouncer }>(
          h.service,
        ).substituteDebouncer.settled();
      }
      expect(h.adapter.getMessageAsUser).not.toHaveBeenCalled();
      expect(h.adapter.listChatMessages).not.toHaveBeenCalled();
      expect(h.createAgent).not.toHaveBeenCalled();
      expect(h.service.listSubstituteTasks()[0]).toMatchObject({
        status: "failed",
        error: "任务对应的飞书机器人 App ID 已变更，请使用当前配置创建新任务",
      });
      await h.service.stop();
    },
  );
  test.each([false, true])(
    "unified bot review holds group delivery, persists edits and approves exactly once (transport %s)",
    async (useTransport) => {
      const h = await createHarness();
      const delivery = useTransport ? enableTransport(h) : null;
      const mode = await userMentionMode(h);
      await h.service.updateSubstituteMode(mode.id, { ...mode, sendMode: "review" });
      await h.service.handleIncomingEvent(h.botId, userMentionEvent());
      await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
      h.lastMessages.set("agent-created", "生成的回答");
      await h.emitAgentState("agent-created", "running");
      await h.emitAgentState("agent-created", "idle");
      const task = h.service.listSubstituteTasks()[0]!;
      expect(task.status).toBe("review");
      expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
      expect(h.adapter.replyInThread).not.toHaveBeenCalled();
      await expect(
        h.service.replyToSubstituteConversation("agent-created", "绕过审核"),
      ).rejects.toThrow("审核");
      await h.service.reviewSubstituteTask(mode.id, task.id, "save", "审核后的回答");
      expect(h.service.listSubstituteTasks()[0]?.draft).toBe("审核后的回答");
      const persisted = await LarkSubstituteTaskStore.open(paseoHome);
      expect(persisted.get(task.id)?.draft).toBe("审核后的回答");
      expect(persisted.getDeliveryAuthority(task.id)).toMatchObject({
        appId: "cli_test",
        openId: "ou_substitute",
        chatType: "group",
        fingerprint: expect.any(String),
      });
      const results = await Promise.all([
        h.service.reviewSubstituteTask(mode.id, task.id, "send"),
        h.service.reviewSubstituteTask(mode.id, task.id, "send"),
      ]);
      expect(results).toEqual([true, true]);
      expect(h.service.listSubstituteTasks()[0]).toMatchObject({
        status: "sent",
        delivery: { messageId: expect.any(String) },
      });
      if (delivery) expect(delivery.sent).toHaveLength(1);
      else
        expect(
          h.adapter.replyToMessageInThread.mock.calls.length +
            h.adapter.replyInThread.mock.calls.length,
        ).toBe(1);
      await h.service.stop();
    },
  );
  test("unified bot review refuses changed authority before delivery", async () => {
    const h = await createHarness();
    const mode = await userMentionMode(h);
    await h.service.updateSubstituteMode(mode.id, { ...mode, sendMode: "review" });
    await h.service.handleIncomingEvent(h.botId, userMentionEvent());
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
    h.lastMessages.set("agent-created", "生成的回答");
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    const task = h.service.listSubstituteTasks()[0]!;
    vi.mocked(h.userOAuthService.getStatus).mockReturnValue({
      ...h.userOAuthService.getStatus("cli_test"),
      openId: "ou_replacement",
    });
    await expect(h.service.reviewSubstituteTask(mode.id, task.id, "send")).rejects.toThrow();
    expect(h.service.listSubstituteTasks()[0]).toMatchObject({ status: "failed" });
    expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });
  test("keeps same-chat review tasks serialized while another chat continues", async () => {
    const h = await createHarness();
    const mode = await userMentionMode(h);
    await h.service.updateSubstituteMode(mode.id, {
      ...mode,
      sendMode: "review",
      audienceAllowlist: [{ id: "all", type: "all" }],
    });
    const source = userMentionEvent();
    await h.service.handleIncomingEvent(h.botId, source);
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
    h.lastMessages.set("agent-created", "待审核回答");
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    const first = h.service.listSubstituteTasks(mode.id)[0]!;
    expect(first.status).toBe("review");
    await h.service.handleIncomingEvent(h.botId, {
      ...source,
      eventId: "queued-review",
      messageId: "om-queued-review",
    });
    await h.service.handleIncomingEvent(h.botId, {
      ...source,
      eventId: "other-review",
      messageId: "om-other-review",
      chatId: "oc_other_group",
    });
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(2));
    expect(h.service.listSubstituteTasks(mode.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ messageId: "om-queued-review", status: "pending" }),
        expect.objectContaining({ messageId: "om-other-review", status: "running" }),
      ]),
    );
    await h.service.reviewSubstituteTask(mode.id, first.id, "discard");
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(3));
    expect(h.service.listSubstituteTasks(mode.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ messageId: "om-queued-review", status: "running" }),
      ]),
    );
    expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
  });
  test("never invites or replies when a group substitute answer rejects the question", async () => {
    const h = await createHarness();
    vi.mocked(h.adapter.listChatBots).mockResolvedValue([]);
    await userMentionMode(h);
    await h.service.handleIncomingEvent(h.botId, userMentionEvent());
    h.lastMessages.set("agent-created", "<paseo-no-substitute-answer />");
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    expect(h.service.listSubstituteTasks()[0]?.status).toBe("skipped");
    await h.service.stop();
  });
  test("records the model's specific substitute skip reason on the task", async () => {
    const h = await createHarness();
    vi.mocked(h.adapter.listChatBots).mockResolvedValue([]);
    await userMentionMode(h);
    await h.service.handleIncomingEvent(h.botId, userMentionEvent());
    const reason = "命中的是允许规则未匹配：该请求要求执行写操作。";
    h.lastMessages.set(
      "agent-created",
      `<paseo-no-substitute-answer>${reason}</paseo-no-substitute-answer>`,
    );
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    expect(h.service.listSubstituteTasks()[0]).toMatchObject({
      status: "skipped",
      error: reason,
    });
    expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });
  test("does not create a topic or reply when a group substitute completes without new text", async () => {
    const h = await createHarness();
    vi.mocked(h.adapter.listChatBots).mockResolvedValue([]);
    await userMentionMode(h);
    await h.service.handleIncomingEvent(h.botId, userMentionEvent());
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    expect(h.service.listSubstituteTasks()[0]?.status).toBe("skipped");
    await h.service.stop();
  });
  test("does not invite after the mode is disabled while an answer is being prepared", async () => {
    const h = await createHarness();
    vi.mocked(h.adapter.listChatBots).mockResolvedValue([]);
    const mode = await userMentionMode(h);
    await h.service.handleIncomingEvent(h.botId, userMentionEvent());
    await h.service.setSubstituteModeEnabled(mode.id, false);
    h.lastMessages.set("agent-created", "已定位原因。");
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("uses OAuth mention authority for an unpaired sender without publishing pairing or errors", async () => {
    const h = await createHarness();
    await userMentionMode(h);
    await h.service.handleIncomingEvent(h.botId, {
      ...userMentionEvent(),
      openId: "ou_unpaired",
      displayName: "New sender",
    });
    expect(h.createAgent).toHaveBeenCalledTimes(1);
    expect(h.adapter.sendText).not.toHaveBeenCalled();
    expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("does not publish preparation errors for a group substitute", async () => {
    const h = await createHarness();
    await userMentionMode(h);
    vi.mocked(h.createAgent).mockRejectedValueOnce(new Error("provider unavailable"));
    await h.service.handleIncomingEvent(h.botId, userMentionEvent());
    expect(h.service.listSubstituteTasks()[0]).toMatchObject({
      status: "failed",
      failureStage: "processing",
    });
    expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("does not invite using a changed OAuth user while an answer is running", async () => {
    const h = await createHarness();
    await userMentionMode(h);
    await h.service.handleIncomingEvent(h.botId, userMentionEvent());
    vi.mocked(h.userOAuthService.getStatus).mockReturnValue({
      ...h.userOAuthService.getStatus("cli_test"),
      openId: "ou_other",
    });
    h.lastMessages.set("agent-created", "accepted answer");
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    expect(h.service.listSubstituteTasks()[0]?.status).toBe("skipped");
    await h.service.stop();
  });

  test("rechecks mode authority after awaiting group membership before invitation", async () => {
    const h = await createHarness();
    const mode = await userMentionMode(h);
    await h.service.handleIncomingEvent(h.botId, userMentionEvent());
    vi.mocked(h.adapter.listChatBots).mockImplementationOnce(async () => {
      await h.service.setSubstituteModeEnabled(mode.id, false);
      return [];
    });
    h.lastMessages.set("agent-created", "accepted answer");
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("starts and stops user discovery when a configured bot is enabled and disabled", async () => {
    vi.useFakeTimers();
    const h = await createHarness({ withUserMentionSource: true });
    await h.service.setEnabled(false, h.botId);
    await userMentionMode(h, 600);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.adapter.searchGroupMentionsAsUser).not.toHaveBeenCalled();
    await h.service.setEnabled(true, h.botId);
    await vi.waitFor(() => expect(h.adapter.searchGroupMentionsAsUser).toHaveBeenCalledTimes(1));
    expect(h.adapter.searchGroupMentionsAsUser).toHaveBeenCalledTimes(1);
    await h.service.setEnabled(false, h.botId);
    await vi.advanceTimersByTimeAsync(30000);
    expect(h.adapter.searchGroupMentionsAsUser).toHaveBeenCalledTimes(1);
    await h.service.stop();
  });

  test("blocks explicit reply tools until the initial substitute decision finishes", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await userMentionMode(h);
    await h.service.handleIncomingEvent(h.botId, {
      ...userMentionEvent(),
      threadId: "omt_1",
      rootMessageId: "om_root",
    });
    await expect(
      h.service.replyToSubstituteConversation("agent-created", "premature answer"),
    ).rejects.toThrow();
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    expect(transport.sent).toHaveLength(0);
    h.lastMessages.set("agent-created", "accepted answer");
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    expect(h.service.listSubstituteTasks()[0]?.status).toBe("completed");
    expect(transport.sent).toHaveLength(1);
    await h.service.stop();
  });

  test.each([
    { autoArchiveAgent: true, autoDeleteAgent: false, autoArchiveDays: 7 },
    { autoArchiveAgent: false, autoDeleteAgent: true, autoArchiveDays: 0 },
    { autoArchiveAgent: false, autoDeleteAgent: false, autoArchiveDays: 1 },
  ])("uses unified retention for group-category classification: %j", async (retention) => {
    const h = await createHarness();
    const mode = await userMentionMode(h, 0, true);
    await h.service.updateSubstituteMode(mode.id, {
      ...mode,
      ...retention,
      groupCategoryAutoArchiveAgent: true,
    });
    await h.service.handleIncomingEvent(h.botId, userMentionEvent());
    const classifier = vi.mocked(h.createAgent).mock.calls[0]![0];
    expect(classifier.labels).toMatchObject({
      "lark.substitute.classification": "group_category",
      "lark.substituteModeId": mode.id,
    });
    expect(classifier.background).toBe(true);
    expect(h.agentManager.archiveAgentForClient).not.toHaveBeenCalled();
    const policy = h.service.resolveTaskRetentionPolicy(
      {
        id: "classifier",
        labels: classifier.labels!,
      } as StoredAgentRecord,
      mode.target.projectId!,
    );
    if (retention.autoArchiveAgent || retention.autoDeleteAgent) {
      expect(policy).toMatchObject({
        enabled: true,
        days: retention.autoArchiveDays,
        action: retention.autoDeleteAgent ? "delete" : "archive",
      });
    } else {
      expect(policy).toBeNull();
    }
    await h.service.stop();
  });

  test("routes the earliest work-order card through user OAuth to the admission classifier, not the substitute agent", async () => {
    const h = await createHarness();
    await userMentionMode(h, 0, true);
    const event = {
      ...userMentionEvent(),
      threadId: "omt_current",
      rootMessageId: "om_current_root",
    };
    vi.mocked(h.adapter.listChatMessages).mockRejectedValue(
      new Error("Bot/User can NOT be out of the chat"),
    );
    vi.mocked(h.adapter.listChatMessagesAsUser!).mockResolvedValue([
      {
        message_id: "om_first_card",
        chat_id: event.chatId,
        msg_type: "interactive",
        thread_id: "omt_other",
        root_id: "om_first_card",
        create_time: String(Date.now() - 7200000),
        body: {
          content: JSON.stringify({
            elements: [{ tag: "markdown", content: "结算 oncall 工单：自动结算延迟" }],
          }),
        },
        sender: { id: "ou_oncall_bot", id_type: "open_id", sender_type: "app" },
      },
    ]);
    await h.service.handleIncomingEvent(h.botId, event);
    // Group classification runs in a dedicated admission classifier, which receives the
    // untrusted card evidence read through the user's OAuth identity.
    const admissionPrompt = vi.mocked(h.agentManager.runAgent).mock.calls[0]?.[1];
    expect(admissionPrompt).toContain('purpose="group_classification_only"');
    expect(admissionPrompt).toContain("结算 oncall 工单：自动结算延迟");
    expect(h.adapter.listChatMessagesAsUser).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      event.chatId,
      expect.objectContaining({ pageSize: 50, sortType: "ByCreateTimeAsc" }),
      "u-token",
    );
    // The substitute agent never sees the classification evidence or card contents.
    const substitutePrompt = vi.mocked(h.agentManager.streamAgent).mock.calls[0]?.[1];
    expect(substitutePrompt).not.toContain("om_first_card");
    expect(substitutePrompt).not.toContain('purpose="group_classification_only"');
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("restores a persisted delayed mention at startup and preserves its reconnect exemption", async () => {
    vi.useFakeTimers();
    const h = await createHarness();
    await userMentionMode(h, 1200);
    const event = userMentionEvent();
    await h.service.handleIncomingEvent(h.botId, event);
    const task = h.service.listSubstituteTasks()[0]!;
    await h.service.stop();
    await vi.advanceTimersByTimeAsync(600000);
    vi.mocked(h.adapter.getMessageAsUser!).mockResolvedValue({
      message_id: event.messageId,
      chat_id: event.chatId,
      msg_type: "text",
      create_time: String(event.createTime),
      body: { content: '{"text":"@_user_1 help"}' },
      sender: { id: "ou_1", id_type: "open_id", sender_type: "user" },
      mentions: [{ key: "@_user_1", id: { open_id: "ou_substitute" } }],
    });
    const service = await LarkChannelService.open({
      agentMessages: createAgentMessageDeliveryStub(),
      paseoHome,
      store: await LarkChannelStore.open({ paseoHome, logger: pino({ level: "silent" }) }),
      adapter: h.adapter,
      agentManager: h.agentManager,
      agentStorage: h.agentStorage,
      createAgent: h.createAgent,
      assistantStore: h.assistantStore,
      teamStore: h.teamStore,
      userOAuthService: h.userOAuthService,
      logger: pino({ level: "silent" }),
      host: { emitStatusChanged: vi.fn() },
    });
    await service.start();
    expect(service.listSubstituteTasks()[0]).toMatchObject({
      id: task.id,
      status: "pending",
      scheduledAt: task.scheduledAt,
    });
    await vi.advanceTimersByTimeAsync(599999);
    expect(h.createAgent).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(h.createAgent).toHaveBeenCalledTimes(1));
    expect(service.listSubstituteTasks()[0]?.status).toBe("running");
    await service.stop();
  });

  test("retries a failed invitation with user credentials while the bot remains outside the group", async () => {
    const h = await createHarness();
    enableTransport(h);
    await userMentionMode(h);
    const event = { ...userMentionEvent(), threadId: "omt_1", rootMessageId: "om_root" };
    await h.service.handleIncomingEvent(h.botId, event);
    vi.mocked(h.adapter.listChatBots).mockResolvedValue([]);
    vi.mocked(h.adapter.addBotToChat).mockRejectedValueOnce(new Error("invitation unavailable"));
    h.lastMessages.set("agent-created", "accepted answer");
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    const task = h.service.listSubstituteTasks()[0]!;
    expect(task).toMatchObject({ status: "failed", failureStage: "reply" });
    vi.mocked(h.adapter.getMessage).mockRejectedValue(
      new Error("Bot/User can NOT be out of the chat"),
    );
    vi.mocked(h.adapter.getMessageAsUser!).mockResolvedValue({
      message_id: event.messageId,
      chat_id: event.chatId,
      msg_type: "text",
      thread_id: event.threadId,
      root_id: event.rootMessageId,
      create_time: String(event.createTime),
      body: { content: '{"text":"@_user_1 help"}' },
      sender: { id: "ou_1", id_type: "open_id", sender_type: "user" },
      mentions: [{ key: "@_user_1", id: { open_id: "ou_substitute" } }],
    });
    expect(await h.service.retrySubstituteTasks([task.id])).toEqual([task.id]);
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(2));
    expect(h.adapter.getMessageAsUser).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      event.messageId,
      "u-token",
    );
    h.lastMessages.set("agent-created", "retried answer");
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    expect(h.service.listSubstituteTasks()).toEqual([
      expect.objectContaining({
        id: task.id,
        status: "completed",
      }),
    ]);
    await h.service.stop();
  });

  test("refuses redelivery under a replacement OAuth identity after invitation failed", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await userMentionMode(h);
    await h.service.handleIncomingEvent(h.botId, {
      ...userMentionEvent(),
      threadId: "omt_1",
      rootMessageId: "om_root",
    });
    vi.mocked(h.adapter.listChatBots).mockResolvedValue([]);
    vi.mocked(h.adapter.addBotToChat).mockRejectedValueOnce(new Error("invitation unavailable"));
    h.lastMessages.set("agent-created", "accepted answer");
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    vi.mocked(h.userOAuthService.getStatus).mockReturnValue({
      ...h.userOAuthService.getStatus("cli_test"),
      openId: "ou_other",
    });
    vi.mocked(h.adapter.addBotToChat).mockClear();
    await expect(
      h.service.replyToSubstituteConversation("agent-created", "redeliver answer"),
    ).rejects.toThrow();
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    expect(transport.sent).toHaveLength(0);
    await h.service.stop();
  });

  test("delivers a live private substitute answer without group invitation", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    const mode = await userMentionMode(h);
    await h.service.updateSubstituteMode(mode.id, {
      ...mode,
      audienceAllowlist: [],
      audienceAllowRuleGroups: [
        {
          id: "private",
          conversationRules: [{ id: "private", type: "private" }],
          userRules: [
            { id: "sender", type: "user_open_id", openId: "ou_1", name: "Alice", email: null },
          ],
        },
      ],
    });
    await h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      eventId: "private-event",
      messageId: "om_private",
      chatType: "p2p",
      threadId: null,
      rootMessageId: null,
      text: "help",
      mentions: [],
    });
    expect(vi.mocked(h.createAgent).mock.calls[0]![0]).not.toHaveProperty("background");
    vi.mocked(h.adapter.listChatBots).mockRejectedValue(new Error("not a group"));
    vi.mocked(h.adapter.addBotToChat).mockRejectedValue(new Error("not a group"));
    h.lastMessages.set("agent-created", "accepted private answer");
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    expect(transport.sent).toHaveLength(1);
    expect(h.service.listSubstituteTasks()[0]?.status).toBe("completed");
    await expect(
      h.service.replyToSubstituteConversation("agent-created", "improved private answer"),
    ).rejects.toThrow("已有发送记录");
    expect(h.adapter.addBotToChat).not.toHaveBeenCalled();
    expect(transport.sent).toHaveLength(1);
    await h.service.stop();
  });

  function enableTransport(h: Awaited<ReturnType<typeof createHarness>>) {
    const sent: LarkSendMessageInput[] = [];
    let cards!: LarkCardEventHandlers;
    h.adapter.sendMessage = vi.fn(async (_config, input) => {
      sent.push(input);
      return { messageId: `om-card-${sent.length}`, threadId: "omt_1" };
    });
    h.adapter.deleteMessage = vi.fn(async () => {});
    h.adapter.createCard = vi.fn(async () => "card");
    h.adapter.streamCardContent = vi.fn(async () => {});
    h.adapter.finalizeCard = vi.fn(async () => {});
    h.adapter.patchCard = vi.fn(async () => {});
    vi.mocked(h.adapter.startEvents).mockImplementation(async (_config, _handler, handlers) => {
      cards = handlers!;
      return { close: vi.fn() };
    });
    return { sent, cards: () => cards };
  }

  test.each([undefined, false, true])(
    "private substitute applies evaluation preference %s to its relay answer",
    async (enabled) => {
      const h = await createHarness({ withPrivatePoller: true, withVoice: true });
      const transport = enableTransport(h);
      const original = await userMentionMode(h);
      const mode = await h.service.updateSubstituteMode(original.id, {
        ...original,
        enabled: true,
        answerEvaluationEnabled: enabled,
        maxBotDialogueRounds: 1,
      });
      const source = {
        ...transportIncoming(),
        chatType: "p2p",
        threadId: null,
        rootMessageId: null,
        mentions: [],
      };
      const privateReplies = asInternals<{
        preparePrivateSubstituteReply(
          input: LarkPrivateSubstituteReplyPreparationInput,
        ): Promise<LarkPrivateSubstituteReplyPreparation>;
        deliverPrivateSubstituteReply(
          input: LarkPrivateSubstituteReplyDeliveryInput,
        ): Promise<void>;
        transport: LarkChannelTransport;
      }>(h.service);
      const complete = vi.spyOn(privateReplies.transport, "complete");
      try {
        await h.service.start();
        const preparing = privateReplies.preparePrivateSubstituteReply({
          botId: h.botId,
          modeId: mode.id,
          matchedMode: {
            mode,
            substituteUser: { openId: "ou_substitute", name: "Substitute", email: null },
            messageAllowRules: [],
            messageDenyRules: [],
            groupAllowRules: [],
            groupDenyRules: [],
            groupContext: null,
          },
          event: source,
          supplementalEvents: [],
        });
        await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
        await h.emitAgentEvent({
          type: "agent_stream",
          agentId: "agent-created",
          event: { type: "turn_started", provider: "claude", turnId: "private-evaluation" },
        });
        await h.emitAgentState("agent-created", "running");
        h.lastMessages.set("agent-created", "Private completed answer");
        await h.emitAgentState("agent-created", "idle");
        const prepared = await preparing;
        if (prepared.kind !== "answer") throw new Error("Expected private answer");
        await privateReplies.deliverPrivateSubstituteReply({
          botId: h.botId,
          relayChatId: "oc-private-relay",
          forwardedMessageId: "om-forwarded",
          source,
          prepared,
        });
        expect(complete.mock.calls.at(-1)?.[4]).toBe(enabled === true);
        expect(
          transport.sent.filter((input) => input.content.includes("这个回答对你有帮助吗")),
        ).toHaveLength(enabled === true ? 1 : 0);
        expect(transport.sent[0]).toMatchObject({
          chatId: "oc-private-relay",
          replyMessageId: "om-forwarded",
        });
        expect(transport.sent[0]?.content).toContain("Private completed answer");
        expect(h.service.listSubstituteTasks(mode.id)[0]?.status).toBe("completed");
        const overflow = { ...source, eventId: "private-overflow", messageId: "private-overflow" };
        expect(
          await privateReplies.preparePrivateSubstituteReply({
            botId: h.botId,
            modeId: mode.id,
            matchedMode: {
              mode,
              substituteUser: { openId: "ou_substitute", name: "Substitute", email: null },
              messageAllowRules: [],
              messageDenyRules: [],
              groupAllowRules: [],
              groupDenyRules: [],
              groupContext: null,
            },
            event: overflow,
            supplementalEvents: [],
          }),
        ).toEqual({ kind: "skip" });
        expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1);
        expect(
          h.service.listSubstituteTasks(mode.id).find((t) => t.messageId === overflow.messageId),
        ).toMatchObject({
          status: "skipped",
          error: "机器人、用户对话已达到最大轮次",
          agentId: null,
        });
      } finally {
        await h.service.stop();
      }
    },
  );

  function createCheckpointProcessor(h: Awaited<ReturnType<typeof createHarness>>) {
    return h.service.createGroupMessageProcessor({
      name: "Checkpoint processor",
      enabled: true,
      botId: h.botId,
      realtime: { enabled: true, delaySeconds: 0 },
      scan: { enabled: false, intervalMinutes: 30, lookbackMinutes: 60, excludeRecentMinutes: 10 },
      context: { previousMessageCount: 0, followingMessageCount: 0 },
      replyPrompt: "Answer the question",
      autoArchiveAgent: false,
      target: {
        kind: "workspace",
        provider: "codex",
        model: null,
        cwd: "/repo",
        workspaceId: null,
        projectId: null,
      },
    });
  }
  test.each([undefined, false, true])(
    "private substitute applies voice preference %s to its relay answer",
    async (enabled) => {
      const h = await createHarness({ withPrivatePoller: true, withVoice: true });
      const transport = enableTransport(h);
      const original = await userMentionMode(h);
      const mode = await h.service.updateSubstituteMode(original.id, {
        ...original,
        enabled: true,
        voiceMessageEnabled: enabled,
      });
      const source = {
        ...transportIncoming(),
        chatType: "p2p",
        threadId: null,
        rootMessageId: null,
        mentions: [],
      };
      const privateReplies = asInternals<{
        preparePrivateSubstituteReply(
          input: LarkPrivateSubstituteReplyPreparationInput,
        ): Promise<LarkPrivateSubstituteReplyPreparation>;
        deliverPrivateSubstituteReply(
          input: LarkPrivateSubstituteReplyDeliveryInput,
        ): Promise<void>;
        transport: LarkChannelTransport;
      }>(h.service);
      const complete = vi.spyOn(privateReplies.transport, "complete");
      try {
        await h.service.start();
        const preparing = privateReplies.preparePrivateSubstituteReply({
          botId: h.botId,
          modeId: mode.id,
          matchedMode: {
            mode,
            substituteUser: { openId: "ou_substitute", name: "Substitute", email: null },
            messageAllowRules: [],
            messageDenyRules: [],
            groupAllowRules: [],
            groupDenyRules: [],
            groupContext: null,
          },
          event: source,
          supplementalEvents: [],
        });
        await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
        await h.emitAgentEvent({
          type: "agent_stream",
          agentId: "agent-created",
          event: { type: "turn_started", provider: "claude", turnId: "private-evaluation" },
        });
        await h.emitAgentState("agent-created", "running");
        h.lastMessages.set("agent-created", "Private completed answer");
        await h.emitAgentState("agent-created", "idle");
        const prepared = await preparing;
        if (prepared.kind !== "answer") throw new Error("Expected private answer");
        await privateReplies.deliverPrivateSubstituteReply({
          botId: h.botId,
          relayChatId: "oc-private-relay",
          forwardedMessageId: "om-forwarded",
          source,
          prepared,
        });
        expect(complete.mock.calls.at(-1)?.[5]).toBe(enabled === true);
        expect(
          transport.sent.filter((input) => input.content.includes("这个回答对你有帮助吗")),
        ).toHaveLength(0);
        expect(transport.sent[0]).toMatchObject({
          chatId: "oc-private-relay",
          replyMessageId: "om-forwarded",
        });
        expect(transport.sent[0]?.content).toContain("Private completed answer");
        expect(h.service.listSubstituteTasks(mode.id)[0]?.status).toBe("completed");
      } finally {
        await h.service.stop();
      }
    },
  );

  test.each([
    ["normal", "direct", null],
    ["normal", "thread", null],
    ["normal", "direct", "omt_1"],
    ["substitute", "direct", null],
    ["substitute", "thread", null],
    ["substitute", "direct", "omt_1"],
    ["processor", "direct", null],
    ["processor", "thread", null],
    ["processor", "direct", "omt_1"],
  ] as const)(
    "full %s service obeys reply modes and topic sources: %s / %s",
    async (kind, replyMode, sourceThread) => {
      const h = await createHarness({ withVoice: true });
      const transport = enableTransport(h);
      await h.store.configure({
        botId: h.botId,
        replyMode: kind === "normal" ? replyMode : "direct",
      });
      let configId: string | undefined;
      if (kind === "substitute") {
        const mode = await userMentionMode(h);
        configId = mode.id;
        await h.service.updateSubstituteMode(mode.id, { ...mode, replyMode });
      } else if (kind === "processor") {
        const processor = await createCheckpointProcessor(h);
        configId = processor.id;
        await h.service.updateGroupMessageProcessor(processor.id, { ...processor, replyMode });
      }
      try {
        await h.service.start();
        const source = kind === "substitute" ? userMentionEvent() : transportIncoming();
        const failures = vi.spyOn(h.logger, "error");
        await h.service.handleIncomingEvent(h.botId, {
          ...source,
          threadId: sourceThread,
          rootMessageId: sourceThread ? "om-root" : null,
          senderType: "user",
          ...(kind === "processor" ? { mentions: [] } : {}),
        });
        expect(failures.mock.calls.map(([detail]) => detail)).toEqual([]);
        await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
        if (replyMode === "direct" && !sourceThread)
          expect(h.adapter.replyToMessageInThread).not.toHaveBeenCalled();
        await h.emitAgentEvent({
          type: "agent_stream",
          agentId: "agent-created",
          event: { type: "turn_started", provider: "claude", turnId: "reply-mode-turn" },
        });
        await h.emitAgentState("agent-created", "running");
        const taskId =
          kind === "processor"
            ? h.service.listGroupMessageProcessorTasks(configId!)[0]!.id
            : undefined;
        h.lastMessages.set(
          "agent-created",
          `Reply mode answer${taskId ? `\n<paseo_group_task_result>${JSON.stringify({ taskId, status: "completed" })}</paseo_group_task_result>` : ""}`,
        );
        await h.emitAgentState("agent-created", "idle");
        const answer = transport.sent.find((input) => input.content.includes("Reply mode answer"));
        expect(answer).toBeDefined();
        if (replyMode === "direct" && !sourceThread) expect(answer?.replyMessageId).toBeUndefined();
        else expect(answer?.replyMessageId).toBeTruthy();
        if (kind === "substitute")
          expect(h.service.listSubstituteTasks(configId!)[0]?.status).toBe("completed");
        if (kind === "processor")
          expect(h.service.listGroupMessageProcessorTasks(configId!)[0]?.status).toBe("completed");
      } finally {
        await h.service.stop();
      }
    },
  );

  test.each([
    ["substitute", undefined],
    ["substitute", false],
    ["substitute", true],
    ["processor", undefined],
    ["processor", false],
    ["processor", true],
    ["normal", undefined],
    ["normal", false],
    ["normal", true],
  ] as const)(
    "routes %s evaluation preference %s through completed delivery",
    async (kind, enabled) => {
      const h = await createHarness({ withVoice: true });
      const transport = enableTransport(h);
      await h.store.configure({
        botId: h.botId,
        answerEvaluationEnabled: kind === "normal" ? enabled : enabled !== true,
      });
      let taskId: string | undefined;
      let configId: string | undefined;
      if (kind === "substitute") {
        const mode = await userMentionMode(h);
        configId = mode.id;
        await h.service.updateSubstituteMode(mode.id, {
          ...mode,
          answerEvaluationEnabled: enabled,
        });
      } else if (kind === "processor") {
        const processor = await createCheckpointProcessor(h);
        configId = processor.id;
        await h.service.updateGroupMessageProcessor(processor.id, {
          ...processor,
          answerEvaluationEnabled: enabled,
        });
      }
      const bridge = asInternals<{ transport: LarkChannelTransport }>(h.service).transport;
      const complete = vi.spyOn(bridge, "complete");
      try {
        await h.service.start();
        await h.service.handleIncomingEvent(
          h.botId,
          kind === "substitute"
            ? userMentionEvent()
            : {
                ...transportIncoming(),
                senderType: "user",
                ...(kind === "processor" ? { mentions: [] } : {}),
              },
        );
        await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
        await h.emitAgentEvent({
          type: "agent_stream",
          agentId: "agent-created",
          event: { type: "turn_started", provider: "claude", turnId: "evaluation-turn" },
        });
        if (kind === "normal")
          expect(vi.mocked(h.createAgent).mock.calls[0]![0]).toMatchObject({ background: false });
        await h.emitAgentState("agent-created", "running");
        if (kind === "processor")
          taskId = h.service.listGroupMessageProcessorTasks(configId!)[0]!.id;
        h.lastMessages.set(
          "agent-created",
          `Completed answer${taskId ? `\n<paseo_group_task_result>${JSON.stringify({ taskId, status: "completed" })}</paseo_group_task_result>` : ""}`,
        );
        await h.emitAgentState("agent-created", "idle");
        const shouldEvaluate = enabled === true;
        expect(complete.mock.calls.at(-1)?.[4]).toBe(shouldEvaluate);
        expect(
          transport.sent.filter((input) => input.content.includes("这个回答对你有帮助吗")),
        ).toHaveLength(shouldEvaluate ? 1 : 0);
        expect(transport.sent.some((input) => input.content.includes("Completed answer"))).toBe(
          true,
        );
        if (kind === "processor")
          expect(h.service.listGroupMessageProcessorTasks(configId!)[0]?.status).toBe("completed");
        if (kind === "substitute")
          expect(h.service.listSubstituteTasks(configId!)[0]?.status).toBe("completed");
      } finally {
        await h.service.stop();
      }
    },
  );
  test.each([
    ["substitute", undefined],
    ["substitute", false],
    ["substitute", true],
    ["processor", undefined],
    ["processor", false],
    ["processor", true],
    ["normal", undefined],
    ["normal", false],
    ["normal", true],
  ] as const)("routes %s voice preference %s through completed delivery", async (kind, enabled) => {
    const h = await createHarness({ withVoice: true });
    const transport = enableTransport(h);
    await h.store.configure({
      botId: h.botId,
      voiceMessageEnabled: kind === "normal" ? enabled : enabled !== true,
    });
    let taskId: string | undefined;
    let configId: string | undefined;
    if (kind === "substitute") {
      const mode = await userMentionMode(h);
      configId = mode.id;
      await h.service.updateSubstituteMode(mode.id, {
        ...mode,
        voiceMessageEnabled: enabled,
      });
    } else if (kind === "processor") {
      const processor = await createCheckpointProcessor(h);
      configId = processor.id;
      await h.service.updateGroupMessageProcessor(processor.id, {
        ...processor,
        voiceMessageEnabled: enabled,
      });
    }
    const bridge = asInternals<{ transport: LarkChannelTransport }>(h.service).transport;
    const complete = vi.spyOn(bridge, "complete");
    try {
      await h.service.start();
      await h.service.handleIncomingEvent(
        h.botId,
        kind === "substitute"
          ? userMentionEvent()
          : {
              ...transportIncoming(),
              senderType: "user",
              ...(kind === "processor" ? { mentions: [] } : {}),
            },
      );
      await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
      await h.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-created",
        event: { type: "turn_started", provider: "claude", turnId: "evaluation-turn" },
      });
      if (kind === "normal")
        expect(vi.mocked(h.createAgent).mock.calls[0]![0]).toMatchObject({ background: false });
      await h.emitAgentState("agent-created", "running");
      if (kind === "processor") taskId = h.service.listGroupMessageProcessorTasks(configId!)[0]!.id;
      h.lastMessages.set(
        "agent-created",
        `Completed answer${taskId ? `\n<paseo_group_task_result>${JSON.stringify({ taskId, status: "completed" })}</paseo_group_task_result>` : ""}`,
      );
      await h.emitAgentState("agent-created", "idle");
      const shouldEvaluate = enabled === true;
      expect(complete.mock.calls.at(-1)?.[5]).toBe(shouldEvaluate);
      expect(
        transport.sent.filter((input) => input.content.includes("这个回答对你有帮助吗")),
      ).toHaveLength(0);
      expect(transport.sent.some((input) => input.content.includes("Completed answer"))).toBe(true);
      if (kind === "processor")
        expect(h.service.listGroupMessageProcessorTasks(configId!)[0]?.status).toBe("completed");
      if (kind === "substitute")
        expect(h.service.listSubstituteTasks(configId!)[0]?.status).toBe("completed");
    } finally {
      await h.service.stop();
    }
  });
  test.each([
    ["substitute", false, false],
    ["substitute", false, true],
    ["substitute", true, false],
    ["substitute", true, true],
    ["processor", false, false],
    ["processor", false, true],
    ["processor", true, false],
    ["processor", true, true],
  ] as const)(
    "prompt controls %s current=%s invocation=%s retain internal binding",
    async (kind, current, invocation) => {
      const h = await createHarness();
      const settings = {
        includeCurrentMessage: current,
        includeInvocationContext: invocation,
        promptVariables: [{ name: "extracted", type: "regex" as const, pattern: "结算(.*)" }],
      };
      if (kind === "substitute") {
        const mode = await userMentionMode(h);
        await h.service.updateSubstituteMode(mode.id, {
          ...mode,
          ...settings,
          customPrompt: "提取={{extracted}}",
        });
      } else {
        const processor = await createCheckpointProcessor(h);
        await h.service.updateGroupMessageProcessor(processor.id, {
          ...processor,
          ...settings,
          replyPrompt: "提取={{extracted}}",
        });
      }
      const source = {
        ...userMentionEvent(),
        text: "@张三 结算问题",
        rawMessage: { content: '{"text":"@张三 结算问题"}' },
      };
      if (kind === "processor") {
        source.mentions = [];
        source.eventId = "prompt-processor";
        source.senderType = "user";
      }
      await h.service.handleIncomingEvent(h.botId, source);
      await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
      const prompt = vi.mocked(h.agentManager.streamAgent).mock.calls[0]![1];
      expect(prompt).toContain("提取=问题");
      expect(prompt.includes("@张三 结算问题")).toBe(current);
      expect(prompt.includes("<lark_invocation_context>")).toBe(invocation);
      expect(prompt).not.toContain("lark_substitute_message_context");
      expect(h.service.getCurrentLarkInvocationContext("agent-created")).toMatchObject({
        messageId: source.messageId,
        chatId: source.chatId,
      });
      if (!current && kind === "substitute")
        expect(h.adapter.listThreadMessages).not.toHaveBeenCalled();
      await h.service.stop();
    },
  );

  test("zero-window substitute context does not read unavailable surrounding history", async () => {
    const h = await createHarness();
    const mode = await userMentionMode(h);
    await h.service.updateSubstituteMode(mode.id, {
      ...mode,
      includeCurrentMessage: false,
      customPrompt: "{{context}}",
      messageContext: {
        privatePreviousMessageCount: 0,
        groupPreviousMessageCount: 0,
        groupFollowingMessageCount: 0,
      },
    });
    vi.mocked(h.adapter.listChatMessages!).mockRejectedValue(new Error("history unavailable"));
    await h.service.handleIncomingEvent(h.botId, userMentionEvent());
    expect(h.createAgent).toHaveBeenCalledTimes(1);
    expect(h.adapter.listChatMessages).not.toHaveBeenCalled();
    expect(vi.mocked(h.agentManager.streamAgent).mock.calls[0]?.[1]).toContain("帮忙排查结算问题");
    await h.service.stop();
  });
  test.each(["substitute", "processor"] as const)(
    "prompt extraction failures in %s are visible before creating an Agent",
    async (kind) => {
      const h = await createHarness();
      const settings = {
        promptVariables: [{ name: "order", type: "regex" as const, pattern: "订单：(.*)" }],
      };
      const source = { ...userMentionEvent(), text: "未提供订单", senderType: "user" };
      if (kind === "substitute") {
        const mode = await userMentionMode(h);
        await h.service.updateSubstituteMode(mode.id, {
          ...mode,
          ...settings,
          customPrompt: "{{order}}",
        });
      } else {
        const processor = await createCheckpointProcessor(h);
        await h.service.updateGroupMessageProcessor(processor.id, {
          ...processor,
          ...settings,
          replyPrompt: "{{order}}",
        });
        source.eventId = "prompt-failure";
        source.mentions = [];
      }
      await h.service.handleIncomingEvent(h.botId, source);
      await vi.waitFor(() => {
        const tasks =
          kind === "substitute"
            ? h.service.listSubstituteTasks()
            : h.service.listGroupMessageProcessorTasks();
        expect(tasks[0]).toMatchObject({
          status: "failed",
          failureStage: "processing",
          error: expect.stringContaining("order"),
        });
      });
      expect(h.createAgent).not.toHaveBeenCalled();
      expect(h.agentManager.streamAgent).not.toHaveBeenCalled();
      await h.service.stop();
    },
  );
  test.each([
    ["normal", "plan"],
    ["normal", "question"],
    ["processor", "plan"],
    ["processor", "question"],
  ] as const)(
    "retains the %s group relay across two %s checkpoints and callback idles",
    async (relayType, kind) => {
      const h = await createHarness();
      const transport = enableTransport(h);
      const processor = relayType === "processor" ? await createCheckpointProcessor(h) : null;
      await h.service.start();
      await h.service.handleIncomingEvent(h.botId, {
        ...transportIncoming(),
        senderType: "user",
        ...(processor ? { mentions: [] } : {}),
      });
      await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
      for (const checkpoint of [1, 2]) {
        await h.emitAgentState("agent-created", "running");
        const request = {
          id: `checkpoint-${checkpoint}`,
          provider: "codex" as const,
          kind,
          name: "Approve",
          ...(kind === "question"
            ? {
                input: {
                  questions: [
                    { header: "Scope", question: "Proceed?", options: [{ label: "Yes" }] },
                  ],
                },
              }
            : {}),
        };
        vi.mocked(h.agentManager.getPendingPermissions).mockReturnValue([request]);
        await h.emitAgentEvent({
          type: "agent_stream",
          agentId: "agent-created",
          event: { type: "permission_requested", provider: "codex", request },
        });
        h.lastMessages.set("agent-created", `Plan ${checkpoint}`);
        await h.emitAgentEvent({
          type: "agent_stream",
          agentId: "agent-created",
          event: { type: "turn_completed", provider: "codex", turnId: `plan-${checkpoint}` },
        });
        await h.emitAgentState("agent-created", "idle");
        expect(transport.sent).toHaveLength(checkpoint);
        vi.mocked(h.agentManager.respondToPermission).mockImplementationOnce(async () => {
          vi.mocked(h.agentManager.getPendingPermissions).mockReturnValue([]);
          await h.emitAgentState("agent-created", "idle");
          return { followUpPrompt: `Continue ${checkpoint}` };
        });
        const card = JSON.parse(transport.sent[checkpoint - 1]!.content);
        const value =
          kind === "question"
            ? card.body.elements
                .find((element: { tag: string }) => element.tag === "form")
                .elements.find((element: { tag: string }) => element.tag === "button").behaviors[0]
                .value
            : card.body.elements.find((element: { tag: string }) => element.tag === "column_set")
                .columns[0].elements[0].behaviors[0].value;
        expect(
          await transport.cards().onCardAction({
            appId: "cli_test",
            chatId: "oc_1",
            userOpenId: processor ? "ou_substitute" : "ou_1",
            messageId: `om-card-${checkpoint}`,
            value,
            formValue: kind === "question" ? { q0: "Yes" } : {},
          }),
        ).toMatchObject({ toast: { type: "success" } });
        expect(transport.sent).toHaveLength(checkpoint);
        expect(h.agentManager.respondToPermission).toHaveBeenLastCalledWith(
          "agent-created",
          request.id,
          expect.objectContaining({ behavior: "allow" }),
        );
        expect(h.agentManager.streamAgent).toHaveBeenLastCalledWith(
          "agent-created",
          `Continue ${checkpoint}`,
          expect.objectContaining({
            invocationAttribution: expect.objectContaining({ messageId: "om-source" }),
          }),
        );
        await h.emitAgentState("agent-created", "idle");
        expect(transport.sent).toHaveLength(checkpoint);
        expect(h.agentManager.getLastAssistantMessage).toHaveBeenCalledTimes(processor ? 1 : 0);
        if (processor)
          expect(h.service.listGroupMessageProcessorTasks(processor.id)[0]!.status).toBe("running");
      }
      await h.emitAgentState("agent-created", "running");
      const taskId = processor
        ? h.service.listGroupMessageProcessorTasks(processor.id)[0]!.id
        : null;
      h.lastMessages.set(
        "agent-created",
        `Actual answer after both checkpoints${taskId ? `\n<paseo_group_task_result>${JSON.stringify({ taskId, status: "completed" })}</paseo_group_task_result>` : ""}`,
      );
      await h.emitAgentState("agent-created", "idle");
      expect(transport.sent).toHaveLength(3);
      expect(JSON.parse(transport.sent[2]!.content).text).toContain(
        "Actual answer after both checkpoints",
      );
      if (processor)
        expect(h.service.listGroupMessageProcessorTasks(processor.id)[0]!.status).toBe("completed");
      await h.service.stop();
    },
  );

  test.each(["normal", "processor"] as const)(
    "keeps the replacement %s ordinary answer and receipt after a delayed policy skip",
    async (relayType) => {
      const h = await createHarness();
      const transport = enableTransport(h);
      const processor = relayType === "processor" ? await createCheckpointProcessor(h) : null;
      const source = {
        ...transportIncoming(),
        senderType: "user",
        ...(processor ? { mentions: [] } : {}),
      };
      await h.service.start();
      await h.service.handleIncomingEvent(h.botId, source);
      await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
      await h.emitAgentState("agent-created", "running");
      let finishLookup!: (message: string) => void;
      vi.mocked(h.agentManager.getLastAssistantMessage).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishLookup = resolve;
          }),
      );
      const oldCompletion = h.emitAgentState("agent-created", "idle");
      await vi.waitFor(() => expect(finishLookup).toBeTypeOf("function"));
      await h.service.handleIncomingEvent(h.botId, {
        ...source,
        eventId: "ev-replacement",
        messageId: "om-replacement",
      });
      await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(2));
      const context = h.service.getCurrentLarkInvocationContext("agent-created")!;
      const bridge = (h.service as unknown as { transport: LarkChannelTransport }).transport;
      // Exercise delayed discard after the replacement has an owned ordinary answer.
      if (processor) bridge.register(context, "om-root", "oauth", (text) => text);
      await h.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-created",
        event: { type: "turn_started", provider: "codex", turnId: "replacement-turn" },
      });
      await h.emitAgentState("agent-created", "running");
      await h.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-created",
        event: {
          type: "timeline",
          provider: "codex",
          turnId: "replacement-turn",
          item: { type: "assistant_message", text: "Replacement draft" },
        },
      });
      expect(transport.sent).toHaveLength(0);
      await bridge.complete(
        "agent-created",
        "Replacement answer",
        "om-replacement",
        undefined,
        false,
      );
      const target = {
        botId: h.botId,
        appId: "cli_test",
        chatId: "oc_1",
        sourceChatId: "oc_1",
        sourceMessageId: "om-replacement",
        deliveryId: `agent-created:${context.invocationId}:text:0`,
      };
      const receipt = await bridge.conversation.getReceipt(target);
      expect(receipt).toMatchObject({ status: "sent", messageId: "om-card-1" });
      finishLookup("<paseo-no-substitute-answer />");
      await oldCompletion;
      expect(h.adapter.deleteMessage).not.toHaveBeenCalled();
      expect(await bridge.conversation.getReceipt(target)).toEqual(receipt);
      h.lastMessages.set("agent-created", "Replacement answer");
      await h.emitAgentState("agent-created", "idle");
      expect(h.adapter.finalizeCard).not.toHaveBeenCalled();
      expect(transport.sent).toHaveLength(1);
      expect(transport.sent[0]).toMatchObject({
        msgType: "text",
        content: JSON.stringify({ text: "Replacement answer" }),
      });
      expect(h.adapter.streamCardContent).not.toHaveBeenCalled();
      await h.service.stop();
    },
  );

  test("wires pending permission cards to the current paired user and same request", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    const request = { id: "req", provider: "claude" as const, kind: "tool" as const, name: "Run" };
    vi.mocked(h.agentManager.getPendingPermissions).mockReturnValue([request]);
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "permission_requested", provider: "claude", request },
    });
    expect(transport.sent).toHaveLength(1);
    const value = JSON.parse(transport.sent[0]!.content).body.elements[1].columns[0].elements[0]
      .behaviors[0].value;
    const action = {
      appId: "cli_test",
      chatId: "oc_1",
      userOpenId: "ou_1",
      messageId: "om-card-1",
      value,
      formValue: {},
    };
    expect(
      await transport.cards().onCardAction({ ...action, userOpenId: "ou-other" }),
    ).toMatchObject({ toast: { type: "error" } });
    expect(await transport.cards().onCardAction(action)).toMatchObject({
      toast: { type: "success" },
    });
    expect(h.agentManager.respondToPermission).toHaveBeenCalledExactlyOnceWith(
      "agent-created",
      "req",
      { behavior: "allow", selectedActionId: "allow" },
    );
    await h.service.stop();
  });

  test("sends the completed turn as ordinary text with existing user mention routing", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "turn_started", provider: "claude", turnId: "turn-1" },
    });
    for (const text of ["<!-- paseo:lark-route=", "user -->Answer"]) {
      await h.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-created",
        event: {
          type: "timeline",
          provider: "claude",
          turnId: "turn-1",
          item: { type: "assistant_message", text },
        },
      });
    }
    expect(transport.sent).toHaveLength(0);
    h.lastMessages.set("agent-created", "<!-- paseo:lark-route=user -->Answer");
    await h.emitAgentState("agent-created", "idle");
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]).toMatchObject({
      msgType: "text",
      content: JSON.stringify({ text: '<at user_id="ou_1"></at> Answer' }),
    });
    expect(h.adapter.streamCardContent).not.toHaveBeenCalled();
    expect(h.adapter.finalizeCard).not.toHaveBeenCalled();
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("retains a plan checkpoint binding through turn completion and idle for its original callback", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    const request = {
      id: "plan-checkpoint",
      provider: "codex" as const,
      kind: "plan" as const,
      name: "Approve plan",
    };
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    await h.emitAgentState("agent-created", "running");
    vi.mocked(h.agentManager.getPendingPermissions).mockReturnValue([request]);
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "permission_requested", provider: "codex", request },
    });
    h.lastMessages.set("agent-created", "The plan is ready");
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "turn_completed", provider: "codex", turnId: "plan-turn" },
    });
    await h.emitAgentState("agent-created", "idle");
    vi.mocked(h.agentManager.respondToPermission).mockResolvedValueOnce({
      followUpPrompt: "Implement the approved plan",
    });
    const value = JSON.parse(transport.sent[0]!.content).body.elements[1].columns[0].elements[0]
      .behaviors[0].value;
    expect(
      await transport.cards().onCardAction({
        appId: "cli_test",
        chatId: "oc_1",
        userOpenId: "ou_1",
        messageId: "om-card-1",
        value,
        formValue: {},
      }),
    ).toMatchObject({ toast: { type: "success" } });
    expect(h.agentManager.respondToPermission).toHaveBeenCalledTimes(1);
    expect(h.agentManager.streamAgent).toHaveBeenLastCalledWith(
      "agent-created",
      "Implement the approved plan",
      expect.objectContaining({
        invocationAttribution: expect.objectContaining({
          source: "lark",
          invocationId: h.service.getCurrentLarkInvocationContext("agent-created")!.invocationId,
          messageId: "om-source",
        }),
      }),
    );
    expect(transport.sent).toHaveLength(1);
    vi.mocked(h.agentManager.getPendingPermissions).mockReturnValue([]);
    await h.emitAgentState("agent-created", "running");
    h.lastMessages.set("agent-created", "Implemented");
    await h.emitAgentState("agent-created", "idle");
    expect(transport.sent).toHaveLength(2);
    await h.service.stop();
  });

  test("suppresses a partial answer after terminal turn cancellation and idle", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "turn_started", provider: "claude", turnId: "cancel-turn" },
    });
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: {
        type: "timeline",
        provider: "claude",
        turnId: "cancel-turn",
        item: { type: "assistant_message", text: "partial" },
      },
    });
    h.lastMessages.set("agent-created", "partial");
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "turn_canceled", provider: "claude", turnId: "cancel-turn", reason: "user" },
    });
    await h.emitAgentState("agent-created", "idle");
    expect(h.adapter.finalizeCard).not.toHaveBeenCalled();
    expect(h.adapter.deleteMessage).not.toHaveBeenCalled();
    expect(transport.sent).toHaveLength(0);
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("keeps a fresh invocation and pending relay through an old turn cancellation before its start", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "turn_started", provider: "claude", turnId: "old-turn" },
    });
    h.agents.get("agent-created")!.activeForegroundTurnId = "old-turn";
    await h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      eventId: "ev-new",
      messageId: "om-new",
    });
    expect(h.service.getCurrentLarkInvocationContext("agent-created")!.messageId).toBe("om-new");
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "turn_canceled", provider: "claude", turnId: "old-turn", reason: "user" },
    });
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "turn_started", provider: "claude", turnId: "new-turn" },
    });
    await h.emitAgentState("agent-created", "running");
    h.lastMessages.set("agent-created", "Fresh answer");
    await h.emitAgentState("agent-created", "idle");
    expect(transport.sent).toHaveLength(1);
    expect(JSON.parse(transport.sent[0]!.content).text).toContain("Fresh answer");
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("source recall cancels only its active turn and suppresses late completion", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "turn_started", provider: "claude", turnId: "turn-1" },
    });
    const agent = h.agents.get("agent-created")!;
    agent.activeForegroundTurnId = "turn-1";
    await transport.cards().onMessageDeleted!({
      appId: "cli_test",
      chatId: "oc_1",
      messageId: "om-source",
    });
    expect(h.agentManager.cancelAgentRun).toHaveBeenCalledExactlyOnceWith("agent-created", {
      expectedTurnId: "turn-1",
    });
    h.lastMessages.set("agent-created", "late answer");
    await h.emitAgentState("agent-created", "idle");
    expect(transport.sent).toHaveLength(0);
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("source recall during final message lookup cannot fall through to a legacy send", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    await h.emitAgentState("agent-created", "running");
    let release!: (text: string) => void;
    vi.mocked(h.agentManager.getLastAssistantMessage).mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const finishing = h.emitAgentState("agent-created", "idle");
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await transport.cards().onMessageDeleted!({
      appId: "cli_test",
      chatId: "oc_1",
      messageId: "om-source",
    });
    release("late");
    await finishing;
    expect(transport.sent).toHaveLength(0);
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("terminal cancellation during final lookup cannot fall through to legacy delivery", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    await h.emitAgentState("agent-created", "running");
    let release!: (text: string) => void;
    vi.mocked(h.agentManager.getLastAssistantMessage).mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const finishing = h.emitAgentState("agent-created", "idle");
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "turn_canceled", provider: "claude", turnId: "turn", reason: "user" },
    });
    release("canceled partial");
    await finishing;
    expect(transport.sent).toHaveLength(0);
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("recalled late completion cannot use legacy delivery after a replacement is released", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    await h.emitAgentState("agent-created", "running");
    let release!: (text: string) => void;
    vi.mocked(h.agentManager.getLastAssistantMessage).mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const finishing = h.emitAgentState("agent-created", "idle");
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await transport.cards().onMessageDeleted!({
      appId: "cli_test",
      chatId: "oc_1",
      messageId: "om-source",
    });
    await h.service.handleIncomingEvent(h.botId, {
      ...transportIncoming(),
      eventId: "ev-replacement",
      messageId: "om-replacement",
    });
    await h.emitAgentState("agent-created", "running");
    h.lastMessages.set("agent-created", "Replacement answer");
    await h.emitAgentState("agent-created", "idle");
    expect(transport.sent).toHaveLength(1);
    const bridge = (h.service as unknown as { transport: LarkChannelTransport }).transport;
    expect(
      bridge.conversation.isSourceRevoked({
        botId: h.botId,
        appId: "cli_test",
        chatId: "oc_1",
        sourceMessageId: "om-source",
        deliveryId: "recalled-completion",
      }),
    ).toBe(true);
    release("Recalled answer");
    await finishing;
    expect(transport.sent).toHaveLength(1);
    expect(h.adapter.replyInThread).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("source recall never cancels a newer foreground turn", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await h.service.start();
    await h.service.handleIncomingEvent(h.botId, transportIncoming());
    await h.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-created",
      event: { type: "turn_started", provider: "claude", turnId: "old" },
    });
    h.agents.get("agent-created")!.activeForegroundTurnId = "new";
    await transport.cards().onMessageDeleted!({
      appId: "cli_test",
      chatId: "oc_1",
      messageId: "om-source",
    });
    expect(h.agentManager.cancelAgentRun).not.toHaveBeenCalled();
    await h.service.stop();
  });

  test("source recall while an Agent is being created prevents starting the prompt", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await h.service.start();
    let release!: () => void;
    const original = vi.mocked(h.createAgent).getMockImplementation()!;
    vi.mocked(h.createAgent).mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return original(...args);
    });
    const creating = h.service.handleIncomingEvent(h.botId, transportIncoming());
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await transport.cards().onMessageDeleted!({
      appId: "cli_test",
      chatId: "oc_1",
      messageId: "om-source",
    });
    release();
    await creating;
    expect(h.agentManager.streamAgent).not.toHaveBeenCalled();
    await h.emitAgentState("agent-created", "running");
    await h.emitAgentState("agent-created", "idle");
    expect(transport.sent).toHaveLength(0);
    await h.service.stop();
  });

  test("redelivers the completed answer when a substitute task Agent asks to resend to Lark", async () => {
    const harness = await createHarness();
    const transport = enableTransport(harness);
    const mode = await harness.service.createSubstituteMode({
      name: "工作替身",
      enabled: false,
      botId: harness.botId,
      privateScan: {
        enabled: false,
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: 10,
      },
      groupScan: {
        enabled: false,
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: 10,
      },
      disclosure: { enabled: true, prompt: "【代答】" },
      customPrompt: "",
      delaySeconds: 600,
      autoArchiveAgent: false,
      activeTimeRanges: [],
      audienceAllowlist: [],
      audienceDenylist: [],
      questionAllowlist: [],
      questionDenylist: [],
      allowlist: [],
      denylist: [],
      target: {
        kind: "workspace",
        provider: "codex",
        model: null,
        cwd: "/repo",
        workspaceId: null,
        projectId: "prj-support",
      },
    });
    const taskStore = (
      harness.service as unknown as { substituteTaskStore: LarkSubstituteTaskStore }
    ).substituteTaskStore;
    const task = await taskStore.enqueue(
      {
        modeId: mode.id,
        modeName: mode.name,
        botId: harness.botId,
        source: "group_listener",
        chatId: "oc_1",
        chatName: "工作群",
        messageId: "om_original",
        senderOpenId: "ou_1",
        senderName: "Alice",
        content: "原问题",
        scheduledAt: null,
      },
      "2026-09-10T00:00:00.000Z",
    );
    await taskStore.attachAgent(task.id, "agent-substitute", "2026-09-10T00:00:01.000Z");
    await taskStore.markCompleted(task.id, "completed", "2026-09-10T00:00:02.000Z");
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_original",
      rootMessageId: "om_original",
      userId: "lark-user:ou_1",
      agentId: "agent-substitute",
      title: "原问题",
      now: "2026-09-10T00:00:00.000Z",
    });
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_other",
      threadId: "omt_other",
      rootMessageId: "om_other",
      userId: "lark-user:ou_1",
      agentId: "agent-substitute",
      title: "Unrelated conversation",
      now: "2026-09-10T00:00:01.000Z",
    });
    const activeAgent = makeAgent("agent-substitute", "running");
    harness.agents.set(activeAgent.id, activeAgent);
    harness.lastMessages.set("agent-substitute", "旧回答");

    await harness.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-substitute",
      event: {
        type: "timeline",
        provider: "codex",
        turnId: "turn-redelivery",
        item: {
          type: "user_message",
          text: "把最新回答，重新通过飞书发送给用户",
          clientMessageId: "client-redelivery",
        },
      },
    });
    harness.lastMessages.set(
      "agent-substitute",
      "<!-- paseo:lark-route=user -->\n这是修正后的最终回答。",
    );
    await harness.emitAgentEvent({
      type: "agent_stream",
      agentId: "agent-substitute",
      event: {
        type: "turn_completed",
        provider: "codex",
        turnId: "turn-redelivery",
      },
    });

    expect(harness.adapter.sendMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        replyMessageId: "om_original",
        content: JSON.stringify({
          text: '<at user_id="ou_1"></at> 【代答】\n\n这是修正后的最终回答。',
        }),
        uuid: expect.any(String),
      }),
    );
    const duplicate = await harness.service.replyToSubstituteConversation(
      "agent-substitute",
      "<!-- paseo:lark-route=user -->\n这是修正后的最终回答。",
    );
    expect(duplicate.messageId).toBe("om-card-1");
    expect(transport.sent).toHaveLength(1);
    await harness.service.start();
    await transport.cards().onMessageDeleted!({
      appId: "cli_test",
      chatId: "oc_1",
      messageId: "om_original",
    });
    await expect(
      harness.service.replyToSubstituteConversation(
        "agent-substitute",
        "must not reply to a recalled source",
      ),
    ).rejects.toThrow();
    expect(transport.sent).toHaveLength(1);
    expect(harness.adapter.replyInThread).not.toHaveBeenCalled();
    await harness.service.stop();
  });

  test("uses a thread root message as the reply anchor for existing Lark topics", async () => {
    const harness = await createHarness();
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      userId: "user-1",
      agentId: "agent-1",
      title: "Release plan",
      now: "2026-01-01T00:02:00.000Z",
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_1",
      messageId: "om_child",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Release plan",
      text: "@Paseo Please check this.",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    harness.lastMessages.set("agent-1", "<!-- paseo:lark-route=user -->\nThe answer is ready.");
    await harness.emitAgentState("agent-1", "running");
    await harness.emitAgentState("agent-1", "idle");

    expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_root",
      '<at user_id="ou_1"></at> The answer is ready.',
    );
    expect(harness.adapter.replyInThread).not.toHaveBeenCalledWith(
      expect.anything(),
      "omt_topic",
      expect.any(String),
    );
  });

  test.each([
    { autoArchiveAgent: true, outcome: "completed" },
    { autoArchiveAgent: false, outcome: "completed" },
    { autoArchiveAgent: true, outcome: "processing" },
    { autoArchiveAgent: true, outcome: "reply" },
    { autoArchiveAgent: true, outcome: "skipped" },
  ])(
    "creates one group-processor task for a human message and replies in its topic ($outcome, archive $autoArchiveAgent)",
    async ({ autoArchiveAgent, outcome }) => {
      const harness = await createHarness();
      const rawMessage = {
        message_id: "om_group_processor",
        content: '{"text":"请问发布失败如何排查？"}',
      };
      const processor = await harness.service.createGroupMessageProcessor({
        name: "研发群自动答疑",
        enabled: true,
        botId: harness.botId,
        realtime: { enabled: true, delaySeconds: 0 },
        scan: {
          enabled: false,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 10,
        },
        context: { previousMessageCount: 0, followingMessageCount: 0 },
        replyPrompt: "直接回答当前问题",
        autoArchiveAgent,
        target: {
          kind: "workspace",
          provider: "claude",
          model: null,
          modeId: "read-only",
          thinkingOptionId: "high",
          cwd: "/repo",
          workspaceId: null,
          projectId: null,
        },
      });

      await harness.service.handleIncomingEvent(harness.botId, {
        eventId: "evt_group_processor",
        rawMessage,
        messageId: "om_group_processor",
        chatId: "oc_1",
        chatType: "group",
        threadId: null,
        rootMessageId: null,
        openId: "ou_1",
        unionId: null,
        senderType: "user",
        senderAppId: null,
        displayName: "Alice",
        topicName: "发布问题",
        text: "请问发布失败如何排查？",
        createTime: Date.now(),
        mentions: [],
      } satisfies NormalizedLarkMessageEvent);
      await harness.service.handleIncomingEvent(harness.botId, {
        eventId: "evt_group_processor_scan",
        messageId: "om_group_processor",
        chatId: "oc_1",
        chatType: "group",
        threadId: null,
        rootMessageId: null,
        openId: "ou_1",
        unionId: null,
        senderType: "user",
        senderAppId: null,
        displayName: "Alice",
        topicName: "发布问题",
        text: "请问发布失败如何排查？",
        createTime: Date.now(),
        mentions: [],
      } satisfies NormalizedLarkMessageEvent);

      await vi.waitFor(() => expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(1));
      const tasks = harness.service.listGroupMessageProcessorTasks(processor.id);
      expect(tasks).toHaveLength(1);
      const task = tasks[0]!;
      expect(task).toMatchObject({ status: "running", source: "listener", rawMessage });
      expect(harness.createAgent).toHaveBeenCalledTimes(1);
      expect(harness.createAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({ modeId: "read-only", thinkingOptionId: "high" }),
        }),
      );

      harness.lastMessages.set(
        "agent-created",
        outcome === "skipped"
          ? LARK_SUBSTITUTE_SKIP_ANSWER
          : `请先检查发布日志和变更记录。\n<paseo_group_task_result>${JSON.stringify({ taskId: task.id, status: "completed" })}</paseo_group_task_result>`,
      );
      if (outcome === "reply") {
        vi.mocked(harness.adapter.replyToMessageInThread).mockRejectedValue(
          new Error("reply failed"),
        );
      }
      await harness.emitAgentState("agent-created", "running");
      if (outcome === "processing") {
        await harness.emitAgentState("agent-created", "error");
        expect(harness.service.listGroupMessageProcessorTasks(processor.id)[0]).toMatchObject({
          status: "failed",
          failureStage: "processing",
        });
        expect(harness.agentManager.archiveAgentForClient).not.toHaveBeenCalled();
        return;
      }
      await harness.emitAgentState("agent-created", "idle");

      if (outcome !== "skipped") {
        expect(harness.adapter.replyToMessageInThread).toHaveBeenCalledWith(
          expect.anything(),
          "om_group_processor",
          '<at user_id="ou_1"></at> 请先检查发布日志和变更记录。',
        );
      }
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)[0]).toMatchObject({
        status: outcome === "reply" ? "failed" : outcome,
        agentId: "agent-created",
      });
      expect(harness.agentManager.archiveAgentForClient).toHaveBeenCalledTimes(
        autoArchiveAgent && outcome !== "reply" ? 1 : 0,
      );
    },
  );

  test("does not create a topic or reply when a group message processor completes without new text", async () => {
    const harness = await createHarness();
    const processor = await harness.service.createGroupMessageProcessor({
      name: "研发群自动答疑",
      enabled: true,
      botId: harness.botId,
      realtime: { enabled: true, delaySeconds: 0 },
      scan: { enabled: false, intervalMinutes: 30, lookbackMinutes: 60, excludeRecentMinutes: 10 },
      context: { previousMessageCount: 0, followingMessageCount: 0 },
      replyPrompt: "直接回答当前问题",
      autoArchiveAgent: true,
      target: {
        kind: "workspace",
        provider: "claude",
        model: null,
        cwd: "/repo",
        workspaceId: null,
        projectId: null,
      },
    });
    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_group_processor_empty",
      rawMessage: {
        message_id: "om_group_processor_empty",
        content: '{"text":"请问发布失败如何排查？"}',
      },
      messageId: "om_group_processor_empty",
      chatId: "oc_1",
      chatType: "group",
      threadId: null,
      rootMessageId: null,
      openId: "ou_1",
      unionId: null,
      senderType: "user",
      senderAppId: null,
      displayName: "Alice",
      topicName: "发布问题",
      text: "请问发布失败如何排查？",
      createTime: Date.now(),
      mentions: [],
    } satisfies NormalizedLarkMessageEvent);
    await vi.waitFor(() => expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(1));
    await harness.emitAgentState("agent-created", "running");
    await harness.emitAgentState("agent-created", "idle");
    expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(harness.adapter.replyInThread).not.toHaveBeenCalled();
    expect(harness.service.listGroupMessageProcessorTasks(processor.id)[0]).toMatchObject({
      status: "skipped",
      agentId: "agent-created",
    });
    await harness.service.stop();
  });

  test("does not create group-processor tasks for bot-authored messages", async () => {
    const harness = await createHarness();
    const processor = await harness.service.createGroupMessageProcessor({
      name: "研发群自动答疑",
      enabled: true,
      botId: harness.botId,
      realtime: { enabled: true, delaySeconds: 0 },
      scan: { enabled: false, intervalMinutes: 30, lookbackMinutes: 60, excludeRecentMinutes: 10 },
      context: { previousMessageCount: 0, followingMessageCount: 0 },
      replyPrompt: "直接回答当前问题",
      autoArchiveAgent: true,
      target: {
        kind: "workspace",
        provider: "claude",
        model: null,
        cwd: "/repo",
        workspaceId: null,
        projectId: null,
      },
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_peer_bot",
      messageId: "om_peer_bot",
      chatId: "oc_1",
      chatType: "group",
      threadId: null,
      rootMessageId: null,
      openId: "ou_peer_bot",
      unionId: null,
      senderType: "app",
      senderAppId: "cli_peer",
      displayName: "其他机器人",
      topicName: "机器人消息",
      text: "请处理这条消息",
      createTime: Date.now(),
      mentions: [],
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([]);
    expect(harness.createAgent).not.toHaveBeenCalled();
  });

  // Focused group-processor alignment integration coverage.
  describe("group-processor alignment", () => {
    let harness: Awaited<ReturnType<typeof createHarness>>;

    beforeEach(async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-04T12:00:00.000Z"));
      harness = await createHarness();
    });

    afterEach(async () => {
      await harness.service.stop();
    });

    test.each(["unarchive", "update", "generation"] as const)(
      "retention workspace checks the committed archive after a concurrent %s",
      async (change) => {
        const expected: StoredAgentRecord = {
          id: "archive-task",
          provider: "codex",
          cwd: paseoHome,
          workspaceId: "ws-task",
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:01:00.000Z",
          lastStatus: "idle",
          lastTurnOutcome: "completed",
          labels: { "lark.taskWorkspaceId": "ws-task" },
          metadata: {},
          config: {},
        };
        let committed = { ...expected, archivedAt: "2026-12-04T12:00:00.000Z" as string | null };
        vi.mocked(harness.agentStorage.get).mockResolvedValue(committed);
        const archiveWorkspace = vi.fn().mockResolvedValue(undefined);
        asInternals<{ taskWorkspaceArchiveHost: LarkTaskWorkspaceArchiveHost }>(
          harness.service,
        ).taskWorkspaceArchiveHost = {
          getWorkspace: async () => ({ archivedAt: null, pinnedAt: null, kind: "directory" }),
          listLiveAgents: () => [],
          listStoredAgents: async () => [{ id: expected.id }],
          hasResources: async () => {
            if (change === "unarchive") committed = { ...committed, archivedAt: null };
            if (change === "update")
              committed = { ...committed, updatedAt: "2026-12-04T12:01:00.000Z" };
            if (change === "generation")
              committed = { ...committed, archivedAt: "2026-12-04T12:02:00.000Z" };
            vi.mocked(harness.agentStorage.get).mockResolvedValue(committed);
            return false;
          },
          archiveWorkspace,
        };
        await harness.service.archiveProjectTaskWorkspace(expected);
        expect(archiveWorkspace).not.toHaveBeenCalled();
      },
    );

    async function advanceProcessorTimers(milliseconds: number, waitForScans = true) {
      await vi.advanceTimersByTimeAsync(milliseconds);
      const service = asInternals<{
        groupMessageProcessorScans: Map<string, Promise<void>>;
        groupMessageProcessorExecutions: Map<string, Promise<void>>;
      }>(harness.service);
      if (waitForScans) await Promise.all(service.groupMessageProcessorScans.values());
      await Promise.all(service.groupMessageProcessorExecutions.values());
    }

    function createProcessor(overrides: Partial<LarkGroupMessageProcessorCreateInput> = {}) {
      return harness.service.createGroupMessageProcessor({
        name: "Alignment processor",
        enabled: true,
        botId: harness.botId,
        realtime: { enabled: true, delaySeconds: 0 },
        scan: { enabled: false, intervalMinutes: 1, lookbackMinutes: 60, excludeRecentMinutes: 10 },
        context: { previousMessageCount: 0, followingMessageCount: 0 },
        replyPrompt: "Answer the question",
        autoArchiveAgent: false,
        target: {
          kind: "workspace",
          provider: "claude",
          model: null,
          cwd: "/repo",
          workspaceId: null,
          projectId: null,
        },
        ...overrides,
      });
    }

    test.each(["listener", "paused-retry"] as const)(
      "AI %s dispatches with legacy fields and effective Project deletion policy",
      async (source) => {
        const projects = new FileBackedProjectRegistry(
          path.join(paseoHome, "projects/projects.json"),
          harness.logger,
        );
        const project = await projects.createForRoot({
          rootPath: paseoHome,
          kind: "non_git",
          displayName: "暂停修复验收",
          timestamp: new Date().toISOString(),
        });
        const settings = new ProjectAutoArchiveSettings({ paseoHome, projects });
        asInternals<{ projectArchiveSettings: ProjectAutoArchiveSettings }>(
          harness.service,
        ).projectArchiveSettings = settings;
        const processor = await createProcessor({
          target: {
            kind: "workspace",
            provider: "claude",
            cwd: paseoHome,
            projectId: project.projectId,
            workspaceId: null,
          },
          realtime: { enabled: true, delaySeconds: source === "paused-retry" ? 60 : 0 },
        });
        await settings.save(
          project.projectId,
          { enabled: true, days: 7, action: "delete" },
          keepChannelConfiguration,
        );
        await harness.service.handleIncomingEvent(harness.botId, incoming());
        const task = harness.service.listGroupMessageProcessorTasks(processor.id)[0]!;
        if (source === "paused-retry") {
          expect(
            await harness.service.pauseGroupMessageProcessorTasks(processor.id, [task.id]),
          ).toEqual([task.id]);
          vi.mocked(harness.adapter.getMessage!).mockResolvedValue(apiMessage(task.messageId));
          expect(
            await harness.service.retryGroupMessageProcessorTasks(processor.id, [task.id]),
          ).toEqual([task.id]);
        }
        await advanceProcessorTimers(0);
        expect(harness.createAgent).toHaveBeenCalledTimes(1);
        expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(1);
        expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([
          expect.objectContaining({ id: task.id, status: "running", agentId: "agent-created" }),
        ]);
        const persisted = JSON.parse(
          await readFile(path.join(paseoHome, "channels/lark-group-processor-tasks.json"), "utf8"),
        );
        expect(persisted.tasks[0]).toMatchObject({
          id: task.id,
          status: "running",
          agentId: "agent-created",
        });
      },
    );

    function incoming(
      overrides: Partial<NormalizedLarkMessageEvent> = {},
    ): NormalizedLarkMessageEvent {
      return {
        ...transportIncoming(),
        eventId: "evt_alignment",
        messageId: "om_alignment",
        threadId: null,
        rootMessageId: null,
        senderType: "user",
        senderAppId: null,
        text: "How do I diagnose a failed release?",
        topicName: "Release question",
        mentions: [],
        ...overrides,
      };
    }

    function apiMessage(messageId: string, chatId = "oc_1", openId = "ou_1") {
      return {
        message_id: messageId,
        chat_id: chatId,
        msg_type: "text",
        create_time: String(Date.now() - 20 * 60 * 1_000),
        sender: { id: openId, id_type: "open_id", sender_type: "user", name: "Alice" },
        body: { content: JSON.stringify({ text: "How do I diagnose a failed release?" }) },
      };
    }

    function allowChat(chatId: string) {
      return [
        {
          id: `allow-${chatId}`,
          conversationRules: [
            { id: `chat-${chatId}`, type: "group" as const, chatId, groupId: null, name: null },
          ],
          userRules: [{ id: "all-users", type: "all_users" as const }],
        },
      ];
    }

    async function startScanning(processorIds: string[]) {
      harness.adapter.listBotChats = vi.fn(async () => []);
      await harness.service.start();
      for (const id of processorIds)
        await harness.service.setGroupMessageProcessorEnabled(id, true);
      await advanceProcessorTimers(0);
      vi.mocked(harness.adapter.listBotChats).mockClear();
    }

    function scannedChatIds() {
      return vi.mocked(harness.adapter.listChatMessages!).mock.calls.map((call) => call[1]);
    }

    function holdHistory() {
      let release!: (messages: unknown[]) => void;
      const promise = new Promise<unknown[]>((resolve) => {
        release = resolve;
      });
      return { promise, release };
    }

    test.each(["complete", "missing"] as const)(
      "processes a live alarm card with %s metadata using its full body and bot name",
      async (metadata) => {
        const fullContent = JSON.stringify({
          title: "【SLA-CRITICAL】GetAccountBusinessInfo",
          elements: [
            {
              tag: "markdown",
              content:
                "值班人 <at id=yuanchangwang.allen@bytedance.com></at>\n" +
                "[告警详情](https://example.com/argos/alarm/detail/event/123)",
            },
          ],
        });
        const processor = await createProcessor({
          audienceAllowRuleGroups: [
            {
              id: "alarm-bot",
              conversationRules: [{ id: "chat", type: "group", chatId: "oc_1" }],
              userRules: [{ id: "name", type: "bot_name", name: "为中国交易与广告" }],
            },
          ],
          messageAllowlist: [{ id: "sla", type: "contains", value: "【SLA-" }],
          messageDenylist: [
            { id: "duty", type: "regex", pattern: "^(?![\\s\\S]*yuanchangwang\\.allen)[\\s\\S]*$" },
          ],
          replyPrompt: "排查 {{alarm_url}}\n{{message_text}}\n{{message}}",
          promptVariables: [
            { name: "alarm_url", type: "regex", pattern: "\\[告警详情\\]\\(([^)]+)\\)" },
          ],
        });
        async function readAlarmCard(
          _config: StoredLarkChannelConfig,
          id: string,
          options?: LarkMessageGetOptions,
        ) {
          return {
            message_id: id,
            chat_id: "oc_1",
            msg_type: "interactive",
            body: {
              content: options?.userCardContent
                ? fullContent
                : '{"text":"请升级至最新版本客户端，以查看内容"}',
            },
          };
        }
        vi.mocked(harness.adapter.getMessage).mockImplementation(readAlarmCard);

        await harness.service.handleIncomingEvent(
          harness.botId,
          incoming({
            messageType: "interactive",
            senderType: "app",
            senderAppId: "cli_alarm",
            displayName: "为中国交易与广告",
            text: "[image]\n请升级至最新版本客户端，以查看内容",
            rawMessage: {
              message_id: "om_alignment",
              content: '{"text":"请升级至最新版本客户端，以查看内容"}',
            },
            ...(metadata === "complete" ? { threadId: "omt_alarm", rootMessageId: "om_root" } : {}),
          }),
        );
        await advanceProcessorTimers(0);

        expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([
          expect.objectContaining({
            status: "running",
            source: "listener",
            senderName: "为中国交易与广告",
            senderAppId: "cli_alarm",
            content: expect.stringContaining("【SLA-CRITICAL】GetAccountBusinessInfo"),
            rawMessage: expect.objectContaining({
              content: fullContent,
              body: { content: fullContent },
            }),
          }),
        ]);
        const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls[0]![1];
        expect(prompt).toContain("https://example.com/argos/alarm/detail/event/123");
        expect(prompt).not.toContain("请升级至最新版本客户端");
      },
    );

    test("retains a readable live card when the full-content request fails", async () => {
      const processor = await createProcessor({ replyPrompt: "{{message_text}}\n{{message}}" });
      const rawMessage = {
        message_id: "om_alignment",
        content: '{"title":"Readable alarm card"}',
      };
      vi.mocked(harness.adapter.getMessage).mockRejectedValue(new Error("permission denied"));

      await harness.service.handleIncomingEvent(
        harness.botId,
        incoming({
          messageType: "interactive",
          text: "Readable alarm card",
          rawMessage,
        }),
      );
      await advanceProcessorTimers(0);

      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([
        expect.objectContaining({
          status: "running",
          content: "Readable alarm card",
          rawMessage,
        }),
      ]);
      expect(vi.mocked(harness.agentManager.streamAgent).mock.calls[0]![1]).toContain(
        "Readable alarm card",
      );
    });

    async function verifyProcessorShutdown() {
      const processor = await createProcessor();
      const createAgent = vi.mocked(harness.createAgent).getMockImplementation()!;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.mocked(harness.createAgent).mockImplementationOnce(async (...args) => {
        await gate;
        return createAgent(...args);
      });
      await harness.service.handleIncomingEvent(harness.botId, incoming());
      await vi.waitFor(() => expect(harness.createAgent).toHaveBeenCalledTimes(1));
      let stopped = false;
      const stopping = harness.service.stop().then(() => {
        stopped = true;
        return undefined;
      });
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(stopped).toBe(false);
      } finally {
        release();
        await stopping;
      }
      expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(1);
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([
        expect.objectContaining({ status: "running", agentId: "agent-created" }),
      ]);
    }

    test(
      "waits for admitted processor setup before shutdown and preserves its task",
      verifyProcessorShutdown,
    );

    test("shares the topic dialogue budget for bot messages without resetting after a human message", async () => {
      const processor = await createProcessor({
        maxBotDialogueRounds: 2,
        audienceAllowRuleGroups: [
          {
            id: "allow",
            conversationRules: [{ id: "groups", type: "all_groups" }],
            userRules: [{ id: "all", type: "all" }],
          },
        ],
      });
      for (let index = 0; index < 3; index++) {
        await harness.service.handleIncomingEvent(
          harness.botId,
          incoming({
            eventId: `bot-evt-${index}`,
            messageId: `bot-msg-${index}`,
            rootMessageId: "bot-topic",
            senderType: "bot",
            senderAppId: "cli_other",
            openId: "ou_other",
            createTime: Date.now() + index,
          }),
        );
        await advanceProcessorTimers(0);
      }
      expect(harness.createAgent).toHaveBeenCalledTimes(2);
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toHaveLength(3);
      const tasks = harness.service.listGroupMessageProcessorTasks(processor.id);
      let running = 0;
      for (const task of tasks) {
        if (task.status === "running") running++;
        if (task.messageId === "bot-msg-2")
          expect(task).toMatchObject({
            status: "skipped",
            error: "机器人、用户对话已达到最大轮次",
          });
      }
      expect(running).toBe(2);
      await harness.service.handleIncomingEvent(
        harness.botId,
        incoming({ eventId: "new-human", messageId: "new-human", createTime: Date.now() + 10 }),
      );
      await advanceProcessorTimers(0);
      expect(harness.createAgent).toHaveBeenCalledTimes(3);
      await harness.service.handleIncomingEvent(
        harness.botId,
        incoming({
          eventId: "bot-after-human",
          messageId: "bot-after-human",
          rootMessageId: "bot-topic",
          senderType: "bot",
          senderAppId: "cli_other",
          openId: "ou_other",
          createTime: Date.now() + 11,
        }),
      );
      await advanceProcessorTimers(0);
      expect(harness.createAgent).toHaveBeenCalledTimes(3);
      for (const task of harness.service.listGroupMessageProcessorTasks(processor.id)) {
        if (task.messageId === "bot-after-human")
          expect(task).toMatchObject({
            status: "skipped",
            error: "机器人、用户对话已达到最大轮次",
          });
      }
    });

    test("shares the topic dialogue limit for scanned bot messages and does not retry skipped tasks", async () => {
      const processor = await createProcessor({
        enabled: false,
        maxBotDialogueRounds: 2,
        scan: { enabled: true, intervalMinutes: 1, lookbackMinutes: 60, excludeRecentMinutes: 10 },
        audienceAllowRuleGroups: [
          {
            id: "bots",
            conversationRules: [{ id: "groups", type: "all_groups" }],
            userRules: [{ id: "all-bots", type: "all_bots" }],
          },
        ],
        audienceDenyRuleGroups: allowChat("oc_1"),
      });
      await startScanning([processor.id]);
      vi.mocked(harness.adapter.listBotChats!).mockResolvedValue([
        { groupId: "group", chatId: "oc_1", name: "研发群" },
      ]);
      const messages = [];
      for (let index = 0; index < 3; index++) {
        messages.push({
          ...apiMessage(`scan-bot-${index}`),
          root_id: "scan-bot-topic",
          sender: { id: "cli_other", id_type: "app_id", sender_type: "app", name: "Other bot" },
        });
      }
      vi.mocked(harness.adapter.listChatMessages!).mockResolvedValue(messages);
      await harness.service.scanGroupMessageProcessorTasksNow(processor.id);
      await advanceProcessorTimers(0);
      expect(harness.createAgent).toHaveBeenCalledTimes(1);
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toHaveLength(3);
      const tasks = harness.service.listGroupMessageProcessorTasks(processor.id);
      const running = tasks.filter(hasTaskStatus("running"));
      const skipped = tasks.filter(hasTaskStatus("skipped"));
      expect(running).toHaveLength(1);
      expect(skipped).toHaveLength(2);
      for (const task of skipped)
        expect(task.error).toMatch(/^话题由 group 任务 .+ 胜出；paseo:\/\/lark\/task\/group\//);
      await harness.service.scanGroupMessageProcessorTasksNow(processor.id);
      await advanceProcessorTimers(0);
      expect(harness.createAgent).toHaveBeenCalledTimes(1);
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toHaveLength(3);
    });

    test.each(["listener", "scan"] as const)(
      "keeps standalone group messages independent through %s",
      async (source) => {
        const processor = await createProcessor({
          enabled: source === "listener",
          maxBotDialogueRounds: 1,
          scan: {
            enabled: source === "scan",
            intervalMinutes: 1,
            lookbackMinutes: 60,
            excludeRecentMinutes: 10,
          },
          audienceAllowRuleGroups: [
            {
              id: "bots",
              conversationRules: [{ id: "groups", type: "all_groups" }],
              userRules: [{ id: "all-bots", type: "all_bots" }],
            },
          ],
        });
        const messages: ReturnType<typeof apiMessage>[] = [];
        for (const index of [0, 1, 2]) {
          messages.push({
            ...apiMessage(`standalone-${index}`),
            sender: { id: "cli_other", id_type: "app_id", sender_type: "app", name: "Other bot" },
          });
        }
        if (source === "scan") {
          await startScanning([processor.id]);
          vi.mocked(harness.adapter.listBotChats!).mockResolvedValue([
            { groupId: "group", chatId: "oc_1", name: "研发群" },
          ]);
          vi.mocked(harness.adapter.listChatMessages!).mockResolvedValue(messages);
          await harness.service.scanGroupMessageProcessorTasksNow(processor.id);
          await advanceProcessorTimers(0);
        } else {
          for (const message of messages) {
            await harness.service.handleIncomingEvent(
              harness.botId,
              incoming({
                eventId: message.message_id,
                messageId: message.message_id,
                senderType: "app",
                senderAppId: "cli_other",
                openId: null,
                rawMessage: message,
              }),
            );
            await advanceProcessorTimers(0);
          }
        }
        expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(3);
        const tasks = harness.service.listGroupMessageProcessorTasks(processor.id);
        expect(tasks).toHaveLength(3);
        for (const task of tasks) expect(task).toMatchObject({ status: "running", source });
      },
    );

    test.each(["listener", "scan"] as const)(
      "enforces the dialogue cap independently per topic through %s and persists skipped tasks",
      async (source) => {
        const processor = await createProcessor({
          enabled: source === "listener",
          maxBotDialogueRounds: 2,
          scan: {
            enabled: source === "scan",
            intervalMinutes: 1,
            lookbackMinutes: 60,
            excludeRecentMinutes: 10,
          },
          audienceAllowRuleGroups: [
            {
              id: "bots",
              conversationRules: [{ id: "groups", type: "all_groups" }],
              userRules: [{ id: "all-bots", type: "all_bots" }],
            },
          ],
        });
        const messages: Array<
          ReturnType<typeof apiMessage> & { root_id?: string; thread_id?: string }
        > = [];
        for (const root of ["topic-a", "topic-b"]) {
          for (let index = 0; index < 3; index++) {
            messages.push({
              ...apiMessage(index === 0 ? root : `${root}-${index}`),
              ...(index === 0 ? {} : { root_id: root, thread_id: `thread-${root}` }),
              sender: { id: "cli_other", id_type: "app_id", sender_type: "app", name: "Other bot" },
            });
          }
        }
        if (source === "scan") {
          await startScanning([processor.id]);
          vi.mocked(harness.adapter.listBotChats!).mockResolvedValue([
            { groupId: "group", chatId: "oc_1", name: "研发群" },
          ]);
          vi.mocked(harness.adapter.listChatMessages!).mockResolvedValue(messages);
          await harness.service.scanGroupMessageProcessorTasksNow(processor.id);
          await advanceProcessorTimers(0);
        } else {
          for (const message of messages) {
            await harness.service.handleIncomingEvent(
              harness.botId,
              incoming({
                eventId: message.message_id,
                messageId: message.message_id,
                rootMessageId: message.root_id ?? null,
                threadId: message.thread_id ?? null,
                senderType: "app",
                senderAppId: "cli_other",
                openId: null,
                rawMessage: message,
              }),
            );
            await advanceProcessorTimers(0);
          }
        }
        expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(2);
        const tasks = harness.service.listGroupMessageProcessorTasks(processor.id);
        expect(tasks).toHaveLength(6);
        for (const root of ["topic-a", "topic-b"]) {
          const topicTasks = tasks.filter(isTaskInTopic(root));
          expect(topicTasks.filter(hasTaskStatus("running"))).toHaveLength(1);
          const skipped = topicTasks.filter(hasTaskStatus("skipped"));
          expect(skipped).toHaveLength(2);
          for (const task of skipped) {
            expect(task).toMatchObject({ source });
            expect(task.error).toMatch(/^话题由 group 任务 .+ 胜出；paseo:\/\/lark\/task\/group\//);
          }
        }
        const persisted = JSON.parse(
          await readFile(
            path.join(paseoHome, "channels", "lark-group-processor-tasks.json"),
            "utf8",
          ),
        ) as { tasks: Array<{ messageId: string; status: string }> };
        expect(persisted.tasks).toHaveLength(6);
        const skippedMessageIds: string[] = [];
        for (const task of persisted.tasks) {
          if (task.status === "skipped") skippedMessageIds.push(task.messageId);
        }
        expect(skippedMessageIds).toHaveLength(4);
        expect(skippedMessageIds.every(isTopicMessageId)).toBe(true);
      },
    );

    test.each(["bot", "app"] as const)(
      "does not enqueue the current bot as %s even with an all-bots whitelist",
      async (senderType) => {
        const processor = await createProcessor({
          audienceAllowRuleGroups: [
            {
              id: "allow",
              conversationRules: [{ id: "groups", type: "all_groups" }],
              userRules: [{ id: "all-bots", type: "all_bots" }],
            },
          ],
        });
        await harness.service.handleIncomingEvent(
          harness.botId,
          incoming({ senderType, senderAppId: "cli_test", openId: "ou_bot" }),
        );
        await advanceProcessorTimers(0);
        expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([]);
        expect(harness.createAgent).not.toHaveBeenCalled();
      },
    );

    test.each([
      { senderType: "bot", id: "ou_bot", idType: "open_id" },
      { senderType: "app", id: "cli_test", idType: "app_id" },
    ])(
      "does not scan the current bot as $senderType with an all-senders whitelist",
      async ({ senderType, id, idType }) => {
        const processor = await createProcessor({
          enabled: false,
          scan: {
            enabled: true,
            intervalMinutes: 1,
            lookbackMinutes: 60,
            excludeRecentMinutes: 10,
          },
          audienceAllowRuleGroups: [
            {
              id: "allow",
              conversationRules: [{ id: "groups", type: "all_groups" }],
              userRules: [{ id: "all-senders", type: "all" }],
            },
          ],
        });
        await startScanning([processor.id]);
        vi.mocked(harness.adapter.listBotChats!).mockResolvedValue([
          { groupId: "group", chatId: "oc_1", name: "研发群" },
        ]);
        vi.mocked(harness.adapter.listChatMessages!).mockResolvedValue([
          {
            ...apiMessage("scan-self"),
            sender: { id, id_type: idType, sender_type: senderType, name: "Current bot" },
          },
        ]);
        await harness.service.scanGroupMessageProcessorTasksNow(processor.id);
        await advanceProcessorTimers(0);
        expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([]);
        expect(harness.createAgent).not.toHaveBeenCalled();
      },
    );

    test("renders listener raw payload and text once in both prompt fields", async () => {
      const rawMessage = {
        message_id: "om_alignment",
        body: { content: '{"text":"literal {{message_text}}"}' },
        extra: { preserved: ["{{unknown_in_payload}}", 42] },
      };
      const text = "What about {{chat_id}} and {{unknown_in_text}}?";
      const processor = await createProcessor({
        replyPrompt: "REPLY-RAW={{message}}\nREPLY-TEXT={{message_text}}\nREPLY-CHAT={{chat_id}}",
        messageAllowlist: [
          { id: "allow-release", type: "ai", description: "Release diagnosis questions" },
        ],
        messageDenylist: [
          { id: "deny-secret", type: "ai", description: "Requests for production secrets" },
        ],
      });

      await harness.service.handleIncomingEvent(harness.botId, incoming({ rawMessage, text }));
      await advanceProcessorTimers(0);

      expect(harness.createAgent).toHaveBeenCalledTimes(1);
      expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(1);
      const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls[0]![1];
      expect(prompt).toContain(`REPLY-RAW=${JSON.stringify(rawMessage)}`);
      expect(prompt).toContain(`REPLY-TEXT=${text}`);
      expect(prompt).toContain("REPLY-CHAT=oc_1");
      expect(prompt).toContain("Release diagnosis questions");
      expect(prompt).toContain("Requests for production secrets");
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([
        expect.objectContaining({
          status: "running",
          source: "listener",
          agentId: "agent-created",
        }),
      ]);
    });

    test("fails an unknown reply-prompt variable before creating an agent", async () => {
      const processor = await createProcessor({
        replyPrompt: "Check {{unknown_alignment_variable}}",
      });

      await harness.service.handleIncomingEvent(harness.botId, incoming());
      await advanceProcessorTimers(0);

      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([
        expect.objectContaining({
          status: "failed",
          failureStage: "processing",
          agentId: null,
          error: expect.stringContaining("unknown_alignment_variable"),
        }),
      ]);
      expect(harness.createAgent).not.toHaveBeenCalled();
      expect(harness.agentManager.streamAgent).not.toHaveBeenCalled();
    });

    test("scans only the requested processor and allowed candidate chats", async () => {
      const first = await createProcessor({
        name: "First processor",
        replyPrompt: "SCAN-RAW={{message}}",
        enabled: false,
        scan: { enabled: true, intervalMinutes: 1, lookbackMinutes: 60, excludeRecentMinutes: 10 },
        audienceAllowRuleGroups: [
          {
            id: "support-groups",
            conversationRules: [{ id: "support", type: "group_name_regex", pattern: "^Support" }],
            userRules: [{ id: "all-users", type: "all_users" }],
          },
        ],
        audienceDenyRuleGroups: [
          {
            id: "blocked-sender",
            conversationRules: [{ id: "all-groups", type: "all_groups" }],
            userRules: [
              {
                id: "blocked-user",
                type: "user_open_id",
                openId: "ou_blocked",
                name: null,
                email: null,
              },
            ],
          },
          ...allowChat("oc_denied"),
        ],
      });
      const second = await createProcessor({
        name: "Second processor",
        enabled: false,
        scan: { enabled: true, intervalMinutes: 1, lookbackMinutes: 60, excludeRecentMinutes: 10 },
        audienceAllowRuleGroups: allowChat("oc_support"),
      });
      await startScanning([first.id, second.id]);
      vi.mocked(harness.adapter.listBotChats!).mockResolvedValue([
        { groupId: "support", chatId: "oc_support", name: "Support engineering" },
        { groupId: "social", chatId: "oc_social", name: "Social chat" },
        { groupId: "denied", chatId: "oc_denied", name: "Support restricted" },
      ]);
      vi.mocked(harness.adapter.listChatMessages!).mockResolvedValue([
        apiMessage("om_allowed", "oc_support"),
        apiMessage("om_blocked", "oc_support", "ou_blocked"),
      ]);

      await expect(harness.service.scanGroupMessageProcessorTasksNow(first.id)).resolves.toEqual({
        scannedProcessorCount: 1,
      });
      await advanceProcessorTimers(0);

      expect(scannedChatIds()).toEqual(["oc_support"]);
      expect(harness.service.listGroupMessageProcessorTasks(first.id)).toEqual([
        expect.objectContaining({ messageId: "om_allowed", source: "scan", status: "running" }),
      ]);
      expect(harness.service.listGroupMessageProcessorTasks(second.id)).toEqual([]);
      expect(harness.createAgent).toHaveBeenCalledTimes(1);
      expect(vi.mocked(harness.agentManager.streamAgent).mock.calls[0]![1]).toContain(
        `SCAN-RAW=${JSON.stringify(apiMessage("om_allowed", "oc_support"))}`,
      );
      expect(harness.createAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          labels: expect.objectContaining({ "lark.groupProcessorId": first.id }),
        }),
      );

      await harness.service.scanGroupMessageProcessorTasksNow(second.id);
      await advanceProcessorTimers(0);

      expect(harness.service.listGroupMessageProcessorTasks(second.id)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            messageId: "om_allowed",
            source: "scan",
            status: "skipped",
            error: expect.stringMatching(
              /^话题由 group 任务 .+ 胜出；paseo:\/\/lark\/task\/group\//,
            ),
          }),
          expect.objectContaining({ messageId: "om_blocked", source: "scan", status: "running" }),
        ]),
      );
      expect(harness.service.listGroupMessageProcessorTasks(second.id)).toHaveLength(2);
      expect(harness.service.listGroupMessageProcessorTasks(first.id)).toHaveLength(1);
      expect(harness.createAgent).toHaveBeenCalledTimes(2);
    });

    test("retries the same failed task using API raw payload and the original chat fallback", async () => {
      const processor = await createProcessor({ replyPrompt: "{{unknown_retry_variable}}" });
      await harness.service.handleIncomingEvent(harness.botId, incoming());
      await advanceProcessorTimers(0);
      const failed = harness.service.listGroupMessageProcessorTasks(processor.id)[0]!;
      expect(failed.status).toBe("failed");
      expect(harness.createAgent).not.toHaveBeenCalled();
      await harness.service.updateGroupMessageProcessor(processor.id, {
        ...processor,
        replyPrompt: "RETRY-RAW={{message}}\nRETRY-TEXT={{message_text}}\nRETRY-CHAT={{chat_id}}",
      });
      const rawMessage = {
        message_id: failed.messageId,
        msg_type: "text",
        create_time: String(Date.now()),
        sender: { id: "ou_1", id_type: "open_id", sender_type: "user", name: "Alice" },
        body: { content: JSON.stringify({ text: "API retry {{unexpanded_retry_text}}" }) },
        extra: { retryPayload: true },
      };
      vi.mocked(harness.adapter.getMessage!).mockResolvedValue(rawMessage);

      expect(
        await harness.service.retryGroupMessageProcessorTasks(processor.id, [failed.id]),
      ).toEqual([failed.id]);
      await advanceProcessorTimers(0);

      expect(harness.adapter.getMessage).toHaveBeenCalledWith(expect.anything(), failed.messageId, {
        userCardContent: true,
      });
      expect(harness.createAgent).toHaveBeenCalledTimes(1);
      expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(1);
      const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls[0]![1];
      expect(prompt).toContain(`RETRY-RAW=${JSON.stringify(rawMessage)}`);
      expect(prompt).toContain("RETRY-TEXT=API retry {{unexpanded_retry_text}}");
      expect(prompt).toContain("RETRY-CHAT=oc_1");
      expect(harness.createAgent).toHaveBeenCalledWith(
        expect.objectContaining({ labels: expect.objectContaining({ "lark.chatId": "oc_1" }) }),
      );
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([
        expect.objectContaining({ id: failed.id, status: "running", agentId: "agent-created" }),
      ]);
    });

    test.each(["missing", "updated"] as const)(
      "retries a failed card task with the complete source body and %s sender name",
      async (name) => {
        const processor = await createProcessor({
          replyPrompt: "{{unknown_retry_variable}}",
          audienceAllowRuleGroups: [
            {
              id: "allow-senders",
              conversationRules: [{ id: "group", type: "all_groups" }],
              userRules: [
                { id: "original-bot", type: "bot_name", name: "告警机器人" },
                { id: "updated-bot", type: "bot_name", name: "新版告警机器人" },
              ],
            },
          ],
        });
        await harness.service.handleIncomingEvent(
          harness.botId,
          incoming({
            senderType: "app",
            senderAppId: "cli_alarm",
            displayName: "告警机器人",
          }),
        );
        await advanceProcessorTimers(0);
        const failed = harness.service.listGroupMessageProcessorTasks(processor.id)[0]!;
        expect(failed.status).toBe("failed");
        await harness.service.updateGroupMessageProcessor(processor.id, {
          ...processor,
          replyPrompt: "{{message_text}}\n{{message}}",
        });
        const fullContent = '{"title":"【SLA-CRITICAL】Retry alarm","elements":[]}';
        async function readRetryCard(
          _config: StoredLarkChannelConfig,
          messageId: string,
          options?: LarkMessageGetOptions,
        ) {
          return {
            message_id: messageId,
            chat_id: failed.chatId,
            msg_type: "interactive",
            sender: {
              id: "cli_alarm",
              id_type: "app_id",
              sender_type: "app",
              ...(name === "updated" ? { name: "新版告警机器人" } : {}),
            },
            body: {
              content: options?.userCardContent
                ? fullContent
                : '{"text":"请升级至最新版本客户端，以查看内容"}',
            },
          };
        }
        vi.mocked(harness.adapter.getMessage).mockImplementation(readRetryCard);

        await harness.service.retryGroupMessageProcessorTasks(processor.id, [failed.id]);
        await advanceProcessorTimers(0);

        expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([
          expect.objectContaining({ id: failed.id, status: "running" }),
        ]);
        const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls[0]![1];
        expect(prompt).toContain("【SLA-CRITICAL】Retry alarm");
        expect(prompt).not.toContain("请升级至最新版本客户端");
        expect(prompt).toContain(name === "updated" ? "新版告警机器人" : "告警机器人");
      },
    );

    test("rejects a failed task after rebinding the processor before reading the original message", async () => {
      const processor = await createProcessor({
        replyPrompt: "{{unknown_variable}}",
        audienceAllowRuleGroups: [
          {
            id: "allow-bots",
            conversationRules: [{ id: "group", type: "all_groups" }],
            userRules: [{ id: "bots", type: "all_bots" }],
          },
        ],
      });
      const peer = await harness.store.configure({
        createNew: true,
        name: "Peer",
        appId: "cli_peer",
        appSecret: "peer-secret",
        target: processor.target,
      });
      await harness.store.setEnabled(peer.id, true);
      await harness.service.handleIncomingEvent(
        harness.botId,
        incoming({ senderType: "bot", senderAppId: "cli_peer", openId: "ou_peer" }),
      );
      await advanceProcessorTimers(0);
      const failed = harness.service.listGroupMessageProcessorTasks(processor.id)[0]!;
      expect(failed.status).toBe("failed");
      vi.mocked(harness.adapter.getMessage).mockClear();
      await harness.service.updateGroupMessageProcessor(processor.id, {
        ...processor,
        botId: peer.id,
        replyPrompt: "回答问题",
      });
      vi.mocked(harness.adapter.getMessage!).mockResolvedValue({
        message_id: failed.messageId,
        chat_id: failed.chatId,
        msg_type: "text",
        create_time: String(Date.now()),
        sender: { id: "cli_peer", id_type: "app_id", sender_type: "app", name: "Peer" },
        body: { content: '{"text":"请回答问题"}' },
      });
      await harness.service.retryGroupMessageProcessorTasks(processor.id, [failed.id]);
      await advanceProcessorTimers(0);
      expect(harness.createAgent).not.toHaveBeenCalled();
      expect(harness.adapter.getMessage).not.toHaveBeenCalled();
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)[0]).toMatchObject({
        status: "failed",
        error: "任务对应的飞书机器人已改绑，请使用当前配置创建新任务",
      });
    });

    test("pins each processor task to its own bot and keeps credentials out of Agent creation", async () => {
      const a = await createProcessor();
      const peer = await harness.store.configure({
        createNew: true,
        name: "Peer",
        appId: "cli_peer",
        appSecret: "peer-secret",
        target: a.target,
      });
      await harness.store.setEnabled(peer.id, true);
      const b = await createProcessor({ botId: peer.id });
      await harness.service.handleIncomingEvent(harness.botId, incoming({ messageId: "om_a" }));
      await harness.service.handleIncomingEvent(peer.id, incoming({ messageId: "om_b" }));
      await advanceProcessorTimers(0);
      expect(harness.service.listGroupMessageProcessorTasks(a.id)[0]).toMatchObject({
        botId: harness.botId,
        botAppId: "cli_test",
      });
      expect(harness.service.listGroupMessageProcessorTasks(b.id)[0]).toMatchObject({
        botId: peer.id,
        botAppId: "cli_peer",
      });
      expect(harness.createAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          labels: expect.objectContaining({
            "lark.botId": harness.botId,
            "paseo.lark.botId": harness.botId,
            "paseo.lark.appId": "cli_test",
          }),
        }),
      );
      expect(harness.createAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          labels: expect.objectContaining({
            "lark.botId": peer.id,
            "paseo.lark.botId": peer.id,
            "paseo.lark.appId": "cli_peer",
          }),
        }),
      );
      for (const [input] of vi.mocked(harness.createAgent).mock.calls) {
        expect(input.env).toBeUndefined();
        expect(JSON.stringify(input)).not.toContain("secret");
      }
    });

    test("refuses retry when the original bot App ID has changed", async () => {
      const processor = await createProcessor({ replyPrompt: "{{unknown_variable}}" });
      await harness.service.handleIncomingEvent(harness.botId, incoming());
      await advanceProcessorTimers(0);
      const failed = harness.service.listGroupMessageProcessorTasks(processor.id)[0]!;
      vi.mocked(harness.adapter.getMessage).mockClear();
      await harness.store.configure({
        botId: harness.botId,
        name: "Replacement",
        appId: "cli_replacement",
        appSecret: "replacement-secret",
        target: processor.target,
      });
      await harness.service.retryGroupMessageProcessorTasks(processor.id, [failed.id]);
      await advanceProcessorTimers(0);
      expect(harness.adapter.getMessage).not.toHaveBeenCalled();
      expect(harness.createAgent).not.toHaveBeenCalled();
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)[0]).toMatchObject({
        status: "failed",
        error: "任务对应的飞书机器人 App ID 已变更，请使用当前配置创建新任务",
      });
    });

    test("loads edited audience and prompts on the next scan timer tick", async () => {
      const processor = await createProcessor({
        enabled: false,
        scan: { enabled: true, intervalMinutes: 1, lookbackMinutes: 60, excludeRecentMinutes: 10 },
        audienceAllowRuleGroups: allowChat("oc_old"),
        replyPrompt: "OLD-TIMER-PROMPT",
      });
      await startScanning([processor.id]);
      vi.mocked(harness.adapter.listBotChats!).mockResolvedValue([
        { groupId: "old", chatId: "oc_old", name: "Old group" },
        { groupId: "new", chatId: "oc_new", name: "New group" },
      ]);
      await harness.service.updateGroupMessageProcessor(processor.id, {
        ...processor,
        enabled: true,
        audienceAllowRuleGroups: allowChat("oc_new"),
        replyPrompt: "NEW-TIMER-PROMPT {{chat_id}}",
      });
      await advanceProcessorTimers(0);
      vi.mocked(harness.adapter.listChatMessages!).mockClear();
      const rawMessage = apiMessage("om_timer", "oc_new");
      vi.mocked(harness.adapter.listChatMessages!).mockResolvedValue([rawMessage]);

      await advanceProcessorTimers(60 * 1_000);

      expect(scannedChatIds()).toEqual(["oc_new"]);
      expect(harness.createAgent).toHaveBeenCalledTimes(1);
      expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(1);
      const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls[0]![1];
      expect(prompt).toContain("NEW-TIMER-PROMPT oc_new");
      expect(prompt).not.toContain("OLD-TIMER-PROMPT");
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([
        expect.objectContaining({
          messageId: "om_timer",
          chatId: "oc_new",
          source: "scan",
          rawMessage,
        }),
      ]);
    });

    test("does not overlap manual and timer scans and releases the scan guard", async () => {
      const processor = await createProcessor({
        enabled: false,
        scan: { enabled: true, intervalMinutes: 1, lookbackMinutes: 60, excludeRecentMinutes: 10 },
        audienceAllowRuleGroups: allowChat("oc_1"),
      });
      await startScanning([processor.id]);
      vi.mocked(harness.adapter.listBotChats!).mockResolvedValue([
        { groupId: "group-1", chatId: "oc_1", name: "Support group" },
      ]);
      const history = holdHistory();
      vi.mocked(harness.adapter.listChatMessages!).mockReturnValueOnce(history.promise);
      const firstScan = harness.service.scanGroupMessageProcessorTasksNow(processor.id);
      await advanceProcessorTimers(0, false);
      expect(harness.adapter.listChatMessages).toHaveBeenCalledTimes(1);

      const secondScan = harness.service.scanGroupMessageProcessorTasksNow(processor.id);
      await advanceProcessorTimers(60 * 1_000, false);

      expect(harness.adapter.listBotChats).toHaveBeenCalledTimes(1);
      expect(harness.adapter.listChatMessages).toHaveBeenCalledTimes(1);
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([]);
      history.release([]);
      await Promise.all([firstScan, secondScan]);
      await advanceProcessorTimers(0);

      await harness.service.scanGroupMessageProcessorTasksNow(processor.id);
      expect(harness.adapter.listBotChats).toHaveBeenCalledTimes(2);
      expect(harness.adapter.listChatMessages).toHaveBeenCalledTimes(2);
      expect(harness.createAgent).not.toHaveBeenCalled();
    });

    test("shares a handled scan failure with concurrent callers and permits the next scan", async () => {
      const processor = await createProcessor({
        enabled: false,
        scan: { enabled: true, intervalMinutes: 1, lookbackMinutes: 60, excludeRecentMinutes: 10 },
      });
      await startScanning([processor.id]);
      let reject!: (error: Error) => void;
      vi.mocked(harness.adapter.listBotChats!).mockReturnValueOnce(
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
      );
      const first = harness.service.scanGroupMessageProcessorTasksNow(processor.id);
      const second = harness.service.scanGroupMessageProcessorTasksNow(processor.id);
      await advanceProcessorTimers(60 * 1_000, false);
      expect(harness.adapter.listBotChats).toHaveBeenCalledTimes(1);
      reject(new Error("读取群列表失败"));
      await expect(Promise.all([first, second])).resolves.toEqual([
        { scannedProcessorCount: 1 },
        { scannedProcessorCount: 1 },
      ]);
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([
        expect.objectContaining({
          status: "failed",
          failureStage: "scan",
          error: "读取群列表失败",
        }),
      ]);
      await harness.service.scanGroupMessageProcessorTasksNow(processor.id);
      expect(harness.adapter.listBotChats).toHaveBeenCalledTimes(2);
    });

    test("discards stale scan results and scans again with the edited window", async () => {
      const processor = await createProcessor({
        enabled: false,
        scan: { enabled: true, intervalMinutes: 1, lookbackMinutes: 60, excludeRecentMinutes: 10 },
      });
      await startScanning([processor.id]);
      vi.mocked(harness.adapter.listBotChats!).mockResolvedValue([
        { groupId: "group-1", chatId: "oc_1", name: "Support group" },
      ]);
      const history = holdHistory();
      vi.mocked(harness.adapter.listChatMessages!).mockReturnValueOnce(history.promise);
      const scanning = harness.service.scanGroupMessageProcessorTasksNow(processor.id);
      await advanceProcessorTimers(0, false);
      await harness.service.updateGroupMessageProcessor(processor.id, {
        ...processor,
        enabled: true,
        scan: { enabled: true, intervalMinutes: 1, lookbackMinutes: 15, excludeRecentMinutes: 10 },
      });
      history.release([apiMessage("om_stale_window")]);
      await scanning;
      await advanceProcessorTimers(0);
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([]);
      expect(harness.createAgent).not.toHaveBeenCalled();
      expect(harness.adapter.listChatMessages).toHaveBeenCalledTimes(2);
      const latestWindow = vi.mocked(harness.adapter.listChatMessages!).mock.calls[1]![2]!;
      expect(latestWindow.startTime).toBe(Math.floor((Date.now() - 15 * 60 * 1_000) / 1_000));
    });

    test("preserves pause-on-edit behavior for delayed listener tasks", async () => {
      const processor = await createProcessor({
        realtime: { enabled: true, delaySeconds: 30 },
        replyPrompt: "OLD-DELAYED-PROMPT",
      });
      const rawMessage = { message_id: "om_alignment", preserved: "delayed payload" };
      await harness.service.handleIncomingEvent(harness.botId, incoming({ rawMessage }));
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)[0]!.status).toBe(
        "pending",
      );
      await harness.service.updateGroupMessageProcessor(processor.id, {
        ...processor,
        replyPrompt: "NEW-DELAYED-PROMPT {{message}}",
      });

      await advanceProcessorTimers(30 * 1_000);

      expect(harness.createAgent).not.toHaveBeenCalled();
      expect(harness.agentManager.streamAgent).not.toHaveBeenCalled();
      expect(harness.service.listGroupMessageProcessorTasks(processor.id)[0]!.status).toBe(
        "paused",
      );
    });

    test.each([
      ["audience allowlist", { audienceAllowRuleGroups: [] }],
      ["audience denylist", { audienceDenyRuleGroups: allowChat("oc_1") }],
      [
        "active times",
        {
          activeTimeRanges: [
            { id: "later", weekdays: [5], startTime: "13:00", endTime: "14:00", timezone: "UTC" },
          ],
        },
      ],
    ] satisfies Array<[string, Partial<LarkGroupMessageProcessorCreateInput>]>)(
      "pauses a delayed task after an edit changes %s",
      async (_rule, edit) => {
        const processor = await createProcessor({ realtime: { enabled: true, delaySeconds: 30 } });
        await harness.service.handleIncomingEvent(harness.botId, incoming());
        const pending = harness.service.listGroupMessageProcessorTasks(processor.id)[0]!;
        expect(pending.status).toBe("pending");

        await harness.service.updateGroupMessageProcessor(processor.id, { ...processor, ...edit });
        await advanceProcessorTimers(30 * 1_000);

        expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([
          expect.objectContaining({ id: pending.id, status: "paused", agentId: null }),
        ]);
        expect(harness.createAgent).not.toHaveBeenCalled();
        expect(harness.agentManager.streamAgent).not.toHaveBeenCalled();
      },
    );

    test("rechecks active time at delayed execution instead of message receipt", async () => {
      const processor = await createProcessor({
        realtime: { enabled: true, delaySeconds: 120 },
        activeTimeRanges: [
          { id: "closing", weekdays: [5], startTime: "12:00", endTime: "12:01", timezone: "UTC" },
        ],
      });
      await harness.service.handleIncomingEvent(harness.botId, incoming());
      const pending = harness.service.listGroupMessageProcessorTasks(processor.id)[0]!;
      expect(pending.status).toBe("pending");

      await advanceProcessorTimers(120 * 1_000);

      expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual([
        expect.objectContaining({ id: pending.id, status: "skipped", agentId: null }),
      ]);
      expect(harness.createAgent).not.toHaveBeenCalled();
      expect(harness.agentManager.streamAgent).not.toHaveBeenCalled();
    });
  });

  test("routes an explicit bot handoff without also mentioning the human user", async () => {
    const harness = await createHarness();
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_handoff",
      rootMessageId: "om_handoff_root",
      userId: "user-1",
      agentId: "agent-handoff",
      title: "Review task",
      now: "2026-01-01T00:02:00.000Z",
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_handoff",
      messageId: "om_handoff",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_handoff",
      rootMessageId: "om_handoff_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Review task",
      text: "@Paseo 请让 Reviewer 检查实现。",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1];
    expect(prompt).toContain('<bot name="Reviewer" open_id="ou_reviewer" />');
    expect(prompt).not.toContain('<bot name="Paseo" open_id="ou_bot" />');

    harness.lastMessages.set(
      "agent-handoff",
      "<!-- paseo:lark-route=none -->\n实现完成。@Reviewer 请检查边界条件。",
    );
    await harness.emitAgentState("agent-handoff", "running");
    await harness.emitAgentState("agent-handoff", "idle");

    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_handoff_root",
      '实现完成。<at user_id="ou_reviewer"></at> 请检查边界条件。',
    );
    expect(harness.adapter.replyInThread).not.toHaveBeenCalledWith(
      expect.anything(),
      "om_handoff_root",
      expect.stringContaining('<at user_id="ou_1"></at>'),
    );
  });

  test("injects per-bot task ownership for a message addressed to multiple bots", async () => {
    const harness = await createHarness();
    vi.mocked(harness.adapter.listChatBots).mockResolvedValue([
      { openId: "ou_bot", name: "Paseo" },
      { openId: "bot_reviewer_from_list", name: "Reviewer" },
    ]);
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_multi_bot_assignment",
      rootMessageId: "om_multi_bot_root",
      userId: "user-1",
      agentId: "agent-multi-bot",
      title: "Multi-bot assignment",
      now: "2026-01-01T00:02:00.000Z",
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_multi_bot_assignment",
      messageId: "om_multi_bot_assignment",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_multi_bot_assignment",
      rootMessageId: "om_multi_bot_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Multi-bot assignment",
      text: "@_user_1 你负责出方案，@_user_2 你负责审核方案，一起完成任务",
      createTime: 1767226200000,
      mentions: [
        {
          key: "@_user_1",
          name: "Paseo",
          openId: "ou_bot",
          userId: null,
          appId: null,
          idType: "open_id",
        },
        {
          key: "@_user_2",
          name: "Reviewer",
          openId: "ou_reviewer",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    } satisfies NormalizedLarkMessageEvent);

    const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1];
    expect(prompt).toContain(
      '<mention token="@_user_1" name="Paseo" open_id="ou_bot" current_bot="true" />',
    );
    expect(prompt).toContain(
      '<mention token="@_user_2" name="Reviewer" open_id="ou_reviewer" current_bot="false" />',
    );
    expect(prompt).toContain('<bot name="Reviewer" open_id="ou_reviewer" />');
    expect(prompt).not.toContain("bot_reviewer_from_list");
    expect(prompt).toContain("Execute only the work explicitly assigned to the current bot.");
    expect(prompt).toContain("never perform an independent review");
    expect(prompt).toContain("MUST @ that bot's exact name");
    expect(prompt).toContain("@Reviewer 方案已完成，请独立审核。");
    expect(prompt).toContain("Completion of only your own subtask is not overall completion");

    harness.lastMessages.set(
      "agent-multi-bot",
      "<!-- paseo:lark-route=none -->\n@_user_2 方案已完成，请独立审核预算与可执行性。",
    );
    await harness.emitAgentState("agent-multi-bot", "running");
    await harness.emitAgentState("agent-multi-bot", "idle");

    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_multi_bot_root",
      '<at user_id="ou_reviewer"></at> 方案已完成，请独立审核预算与可执行性。',
    );
    expect(harness.adapter.replyInThread).not.toHaveBeenCalledWith(
      expect.anything(),
      "om_multi_bot_root",
      expect.stringContaining('<at user_id="ou_1"></at>'),
    );
  });

  test("does not mention the human for an intermediate answer with an explicit none directive", async () => {
    const harness = await createHarness();
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_progress",
      rootMessageId: "om_progress_root",
      userId: "user-1",
      agentId: "agent-progress",
      title: "Progress",
      now: "2026-01-01T00:02:00.000Z",
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_progress",
      messageId: "om_progress",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_progress",
      rootMessageId: "om_progress_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Progress",
      text: "@Paseo 汇报当前进度。",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    harness.lastMessages.set(
      "agent-progress",
      "<!-- paseo:lark-route=none -->正在处理，暂时不需要用户授权。",
    );
    await harness.emitAgentState("agent-progress", "running");
    await harness.emitAgentState("agent-progress", "idle");

    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_progress_root",
      "正在处理，暂时不需要用户授权。",
    );
  });

  test("accepts an explicitly addressed bot turn in an authorized chat", async () => {
    const harness = await createHarness();
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_bot_turn",
      rootMessageId: "om_bot_turn_root",
      userId: "user-1",
      agentId: "agent-bot-turn",
      title: "Bot collaboration",
      now: "2026-01-01T00:02:00.000Z",
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_bot_turn",
      messageId: "om_bot_turn",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_bot_turn",
      rootMessageId: "om_bot_turn_root",
      openId: "ou_reviewer",
      unionId: null,
      senderType: "app",
      displayName: "Reviewer",
      topicName: "Bot collaboration",
      text: "@Paseo 我已完成检查，请继续处理，不要 @ 我。",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.adapter.sendText).not.toHaveBeenCalled();
    expect(harness.store.getStatus().pendingPairings).toEqual([]);
    expect(harness.agentManager.streamAgent).toHaveBeenCalled();
    const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1];
    expect(prompt).toContain('This turn was sent by bot "Reviewer".');

    harness.lastMessages.set(
      "agent-bot-turn",
      "<!-- paseo:lark-route=user -->\n检查结果已合并，任务完成。",
    );
    await harness.emitAgentState("agent-bot-turn", "running");
    await harness.emitAgentState("agent-bot-turn", "idle");

    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_bot_turn_root",
      '<at user_id="ou_1"></at> 检查结果已合并，任务完成。',
    );
  });

  test("routes a bot-triggered turn to another bot without mentioning the human", async () => {
    const harness = await createHarness();
    vi.mocked(harness.adapter.listChatBots).mockResolvedValue([
      { openId: "ou_bot", name: "Paseo" },
      { openId: "ou_reviewer", name: "Reviewer" },
      { openId: "ou_writer", name: "Writer" },
    ]);
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_bot_handoff",
      rootMessageId: "om_bot_handoff_root",
      userId: "user-1",
      agentId: "agent-bot-handoff",
      title: "Bot handoff",
      now: "2026-01-01T00:02:00.000Z",
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_bot_handoff",
      messageId: "om_bot_handoff",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_bot_handoff",
      rootMessageId: "om_bot_handoff_root",
      openId: "ou_reviewer",
      unionId: null,
      senderType: "bot",
      displayName: "Reviewer",
      topicName: "Bot handoff",
      text: "@Paseo 代码检查通过，请安排发布说明。",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    harness.lastMessages.set(
      "agent-bot-handoff",
      "<!-- paseo:lark-route=none -->\n@Writer 请补充发布说明。",
    );
    await harness.emitAgentState("agent-bot-handoff", "running");
    await harness.emitAgentState("agent-bot-handoff", "idle");

    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_bot_handoff_root",
      '<at user_id="ou_writer"></at> 请补充发布说明。',
    );
    expect(harness.adapter.replyInThread).not.toHaveBeenCalledWith(
      expect.anything(),
      "om_bot_handoff_root",
      expect.stringContaining('<at user_id="ou_1"></at>'),
    );
  });

  test("continues normal processing when chat bot discovery fails", async () => {
    const harness = await createHarness();
    vi.mocked(harness.adapter.listChatBots).mockRejectedValue(
      new Error("missing im:chat.members:read"),
    );
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_discovery_failure",
      rootMessageId: "om_discovery_failure_root",
      userId: "user-1",
      agentId: "agent-discovery-failure",
      title: "Fallback",
      now: "2026-01-01T00:02:00.000Z",
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_discovery_failure",
      messageId: "om_discovery_failure",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_discovery_failure",
      rootMessageId: "om_discovery_failure_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Fallback",
      text: "@Paseo 继续处理。",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.agentManager.streamAgent).toHaveBeenCalled();
    harness.lastMessages.set("agent-discovery-failure", "<!-- paseo:lark-route=user -->\n已完成。");
    await harness.emitAgentState("agent-discovery-failure", "running");
    await harness.emitAgentState("agent-discovery-failure", "idle");
    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_discovery_failure_root",
      '<at user_id="ou_1"></at> 已完成。',
    );
  });

  test("recovers an explicitly mentioned configured peer when chat bot discovery fails", async () => {
    const harness = await createHarness();
    const reviewer = await harness.store.configure({
      createNew: true,
      name: "Reviewer bot",
      appId: "cli_reviewer",
      appSecret: "reviewer-secret",
      target: {
        kind: "workspace",
        provider: "claude",
        model: null,
        modeId: "accept-edits",
        thinkingOptionId: "high",
        cwd: "/repo",
        workspaceId: null,
      },
    });
    await harness.store.setEnabled(reviewer.id, true);
    vi.mocked(harness.adapter.testConnection).mockImplementation(async (config) =>
      config.appId === "cli_reviewer"
        ? {
            openId: "ou_reviewer_self_view",
            appId: "cli_reviewer",
            name: "审核机器人",
          }
        : {
            openId: "ou_bot",
            appId: "cli_test",
            name: "Paseo",
          },
    );
    vi.mocked(harness.adapter.listChatBots).mockRejectedValue(
      new Error("missing im:chat.members:read"),
    );
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_configured_peer_fallback",
      rootMessageId: "om_configured_peer_fallback_root",
      userId: "user-1",
      agentId: "agent-configured-peer-fallback",
      title: "Configured peer fallback",
      now: "2026-01-01T00:02:00.000Z",
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_configured_peer_fallback",
      messageId: "om_configured_peer_fallback",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_configured_peer_fallback",
      rootMessageId: "om_configured_peer_fallback_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Configured peer fallback",
      text: "@_user_1 负责方案，@_user_2 负责审核。",
      createTime: 1767226200000,
      mentions: [
        {
          key: "@_user_1",
          name: "Paseo",
          openId: "ou_bot",
          userId: null,
          appId: null,
          idType: "open_id",
        },
        {
          key: "@_user_2",
          name: "审核机器人",
          openId: "ou_reviewer_as_seen_by_paseo",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    } satisfies NormalizedLarkMessageEvent);

    const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1];
    expect(prompt).toContain(
      '<mention token="@_user_2" name="审核机器人" open_id="ou_reviewer_as_seen_by_paseo" current_bot="false" />',
    );
    expect(prompt).toContain('<bot name="审核机器人" open_id="ou_reviewer_as_seen_by_paseo" />');

    harness.lastMessages.set(
      "agent-configured-peer-fallback",
      "<!-- paseo:lark-route=none -->\n@审核机器人 方案已完成，请审核。",
    );
    await harness.emitAgentState("agent-configured-peer-fallback", "running");
    await harness.emitAgentState("agent-configured-peer-fallback", "idle");

    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_configured_peer_fallback_root",
      '<at user_id="ou_reviewer_as_seen_by_paseo"></at> 方案已完成，请审核。',
    );
  });

  test("uses the ACK message as the reply anchor after creating a new Lark topic", async () => {
    const harness = await createHarness();
    await harness.store.configure({
      botId: harness.botId,
      target: {
        kind: "workspace",
        provider: "claude",
        model: null,
        modeId: "accept-edits",
        thinkingOptionId: "high",
        cwd: "/repo",
        workspaceId: null,
        projectId: "prj_support",
      },
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_2",
      messageId: "om_first",
      chatId: "oc_1",
      chatType: "group",
      threadId: null,
      rootMessageId: null,
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "New topic",
      text: "@Paseo Please start a new topic.",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.adapter.replyToMessageInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_first",
      "收到消息，处理中",
    );
    expect(
      harness.store.findConversationByThread(harness.botId, "oc_1", "omt_created"),
    ).toMatchObject({
      agentId: "agent-created",
      rootMessageId: "om_first",
    });
    expect(harness.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          modeId: "accept-edits",
          thinkingOptionId: "high",
        }),
        projectId: "prj_support",
      }),
    );

    harness.lastMessages.set(
      "agent-created",
      "<!-- paseo:lark-route=user -->\nCreated topic answer.",
    );
    await harness.emitAgentState("agent-created", "running");
    await harness.emitAgentState("agent-created", "idle");

    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_ack",
      '<at user_id="ou_1"></at> Created topic answer.',
    );
    expect(harness.adapter.replyInThread).not.toHaveBeenCalledWith(
      expect.anything(),
      "omt_created",
      expect.any(String),
    );
  });

  test("does not process the same Lark message again after a service restart", async () => {
    const firstHarness = await createHarness();
    const originalEvent = {
      eventId: "evt_before_restart",
      messageId: "om_persisted_dedupe",
      chatId: "oc_1",
      chatType: "p2p",
      threadId: null,
      rootMessageId: null,
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Restart dedupe",
      text: "Please process this once.",
      createTime: Date.now(),
      mentions: [],
    } satisfies NormalizedLarkMessageEvent;

    await firstHarness.service.handleIncomingEvent(firstHarness.botId, originalEvent);
    expect(firstHarness.adapter.replyToMessageInThread).toHaveBeenCalled();
    expect(firstHarness.createAgent).toHaveBeenCalled();

    const restartedHarness = await createHarness();
    expect(restartedHarness.botId).toBe(firstHarness.botId);
    await restartedHarness.service.handleIncomingEvent(restartedHarness.botId, {
      ...originalEvent,
      eventId: "evt_replayed_after_restart",
    });

    expect(restartedHarness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(restartedHarness.createAgent).not.toHaveBeenCalled();
    expect(restartedHarness.agentManager.streamAgent).not.toHaveBeenCalled();

    await restartedHarness.service.handleIncomingEvent(restartedHarness.botId, {
      ...originalEvent,
      eventId: "evt_new_after_restart",
      messageId: "om_new_after_restart",
      text: "This is a genuinely new message.",
    });
    expect(restartedHarness.adapter.replyToMessageInThread).toHaveBeenCalled();
    expect(restartedHarness.agentManager.streamAgent).toHaveBeenCalled();
  });

  test("ignores stale Lark messages replayed when the subscription reconnects", async () => {
    const harness = await createHarness();
    let eventHandler: ((event: NormalizedLarkMessageEvent) => Promise<void>) | null = null;
    vi.mocked(harness.adapter.startEvents).mockImplementation(async (_config, handler) => {
      eventHandler = handler;
      return { close: vi.fn() };
    });

    await harness.service.start();
    expect(eventHandler).not.toBeNull();
    await eventHandler!({
      eventId: "evt_stale_after_reconnect",
      messageId: "om_stale_after_reconnect",
      chatId: "oc_1",
      chatType: "p2p",
      threadId: null,
      rootMessageId: null,
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Old message",
      text: "This message was already handled before restart.",
      createTime: Date.now() - 10 * 60 * 1000,
      mentions: [],
    });

    expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(harness.createAgent).not.toHaveBeenCalled();
    expect(harness.agentManager.streamAgent).not.toHaveBeenCalled();
  });

  test("seeds the authorized OAuth user as the substitute identity on startup", async () => {
    const harness = await createHarness({ withDirectory: true });

    await harness.service.start();

    expect(harness.directoryStore.findUser("cli_test", "ou_substitute")).toMatchObject({
      displayName: "张三",
      email: "zhangsan@example.com",
      openId: "ou_substitute",
    });
  });

  test("adds private-message scan participants to the contact directory", async () => {
    const harness = await createHarness({ withDirectory: true, withPrivatePoller: true });
    const createTime = Date.now() - 5 * 60 * 1_000;
    harness.adapter.searchPrivateMessagesAsUser = vi.fn(async () => [
      {
        message_id: "om_scanned_private_contact",
        chat_id: "oc_scanned_private",
        create_time: String(createTime),
        sender: {
          id: "ou_scanned_peer",
          id_type: "open_id",
          sender_type: "user",
          sender_name: "扫描联系人",
        },
        body: { content: JSON.stringify({ text: "请帮忙确认问题" }) },
      },
    ]);
    harness.adapter.resolveUserByOpenId = vi.fn(async () => ({
      openId: "ou_scanned_peer",
      displayName: "扫描联系人",
      email: "scanned@example.com",
    }));
    const storedMode = await harness.service.createSubstituteMode({
      name: "通讯录扫描测试",
      enabled: false,
      botId: harness.botId,
      privateScan: {
        enabled: true,
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: 10,
      },
      groupScan: {
        enabled: false,
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: 10,
      },
      disclosure: { enabled: true, prompt: "【机器人代答】" },
      customPrompt: "",
      delaySeconds: 600,
      activeTimeRanges: [],
      audienceAllowlist: [
        {
          id: "allow-scanned-peer",
          type: "user",
          openId: "ou_scanned_peer",
          name: "扫描联系人",
          email: null,
        },
      ],
      audienceDenylist: [],
      questionAllowlist: [],
      questionDenylist: [],
      allowlist: [],
      denylist: [],
      target: {
        kind: "workspace",
        provider: "aiden_codex",
        model: "gpt-5.5",
        cwd: "/repo",
        workspaceId: null,
      },
    });
    const privatePoller = (
      harness.service as unknown as { substitutePrivatePoller: LarkSubstitutePrivatePoller }
    ).substitutePrivatePoller;

    await privatePoller.runMode({ ...storedMode, enabled: true });

    await vi.waitFor(() => {
      expect(harness.directoryStore.findUser("cli_test", "ou_scanned_peer")).toMatchObject({
        openId: "ou_scanned_peer",
        displayName: "扫描联系人",
        email: "scanned@example.com",
        firstMessageContent: "请帮忙确认问题",
        firstMessageAt: new Date(createTime).toISOString(),
      });
    });
  });

  test("keeps a failed private scan as one task and allows explicit retry", async () => {
    const h = await createHarness({ withPrivatePoller: true });
    try {
      const originalMode = await userMentionMode(h);
      const mode = await h.service.updateSubstituteMode(originalMode.id, {
        ...originalMode,
        enabled: false,
        privateScan: { ...originalMode.privateScan, enabled: true },
        target: {
          kind: "workspace",
          provider: "aiden_codex",
          model: "gpt-5.5",
          cwd: "/repo",
          workspaceId: null,
        },
        audienceAllowlist: [
          { id: "peer", type: "user", openId: "ou_peer", name: "Peer", email: null },
        ],
      });
      h.adapter.searchPrivateMessagesAsUser = vi.fn(async () => [
        {
          message_id: "om_repeat",
          chat_id: "oc_private",
          create_time: String(Date.now() - 30 * 60_000),
          sender: { id: "ou_peer", id_type: "open_id", sender_type: "user", sender_name: "Peer" },
          body: { content: JSON.stringify({ text: "主要看一下是不是能用" }) },
        },
      ]);
      h.adapter.createSubstituteRelayChat = vi.fn(async () => {
        throw new Error("missing im:chat:create_by_user (code: 99991679)");
      });
      const poller = asInternals<{
        substitutePrivatePoller: LarkSubstitutePrivatePoller;
      }>(h.service).substitutePrivatePoller;
      const scan = poller.runMode({ ...mode, enabled: true });
      await vi.waitFor(() => expect(h.createAgent).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
      h.lastMessages.set("agent-created", "可以使用");
      await h.emitAgentState("agent-created", "running");
      await h.emitAgentState("agent-created", "idle");
      await scan;
      await vi.waitFor(() =>
        expect(h.service.listSubstituteTasks(mode.id)[0]).toMatchObject({
          status: "failed",
          failureStage: "reply",
        }),
      );
      const failed = h.service.listSubstituteTasks(mode.id)[0]!;
      expect(failed).toMatchObject({ status: "failed", failureStage: "reply" });
      let repeatFinished = false;
      const repeat = poller.runMode({ ...mode, enabled: true }).then(() => {
        repeatFinished = true;
        return undefined;
      });
      await vi.waitFor(() =>
        expect(repeatFinished || vi.mocked(h.agentManager.streamAgent).mock.calls.length > 1).toBe(
          true,
        ),
      );
      if (!repeatFinished) {
        h.lastMessages.set("agent-created", "第二次回答");
        await h.emitAgentState("agent-created", "running");
        await h.emitAgentState("agent-created", "idle");
      }
      await repeat;
      expect(h.service.listSubstituteTasks(mode.id)).toEqual([failed]);
      expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1);
      expect(h.adapter.createSubstituteRelayChat).toHaveBeenCalledTimes(1);

      h.adapter.createSubstituteRelayChat = vi.fn(async () => "oc_relay");
      h.adapter.sendTextWithResult = vi.fn(async () => ({
        threadId: null,
        messageId: "om_forward",
      }));
      await h.service.updateSubstituteMode(mode.id, { ...mode, enabled: true });
      expect(await h.service.retrySubstituteTasks([failed.id], mode.id)).toEqual([failed.id]);
      await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(2));
      h.lastMessages.set("agent-created", "重试回答");
      await h.emitAgentState("agent-created", "running");
      await h.emitAgentState("agent-created", "idle");
      await vi.waitFor(() =>
        expect(h.service.listSubstituteTasks(mode.id)).toEqual([
          expect.objectContaining({ id: failed.id, status: "completed" }),
        ]),
      );
    } finally {
      await h.service.stop();
    }
  });

  test.each([
    { sendMode: "auto", replyMentionSender: true },
    { sendMode: "review", replyMentionSender: true },
    { sendMode: "auto", replyMentionSender: false },
    { sendMode: "review", replyMentionSender: false },
  ] as const)(
    "generates a private substitute answer before forwarding and replying in the relay group ($sendMode / mention $replyMentionSender)",
    async ({ sendMode, replyMentionSender }) => {
      const harness = await createHarness({ withPrivatePoller: true });
      const createTime = Date.now() - 20 * 60 * 1_000;
      let privateMessages = [
        {
          message_id: "om_private_question",
          chat_id: "oc_private_source",
          create_time: String(createTime),
          sender: {
            id: "ou_private_peer",
            id_type: "open_id",
            sender_type: "user",
            sender_name: "私聊用户",
          },
          body: { content: JSON.stringify({ text: "一个商家可以同时使用两种分账方式吗？" }) },
        },
      ];
      harness.adapter.searchPrivateMessagesAsUser = vi.fn(async () => privateMessages);
      harness.adapter.createSubstituteRelayChat = vi.fn(async () => "oc_private_relay");
      harness.adapter.sendTextWithResult = vi.fn(async () => ({
        threadId: null,
        messageId: "om_forwarded_private_question",
      }));
      const storedMode = await harness.service.createSubstituteMode({
        name: "私聊替身测试",
        enabled: false,
        sendMode,
        replyMentionSender,
        botId: harness.botId,
        privateScan: {
          enabled: true,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 10,
        },
        groupScan: {
          enabled: false,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 10,
        },
        disclosure: { enabled: true, prompt: "【代授权用户回复】" },
        customPrompt: "只回答工作相关问题",
        delaySeconds: 600,
        autoArchiveAgent: true,
        activeTimeRanges: [],
        audienceAllowlist: [
          {
            id: "allow-private-peer",
            type: "user",
            openId: "ou_private_peer",
            name: "私聊用户",
            email: null,
          },
        ],
        audienceDenylist: [],
        questionAllowlist: [],
        questionDenylist: [],
        allowlist: [],
        denylist: [],
        target: {
          kind: "workspace",
          provider: "aiden_codex",
          model: "gpt-5.5",
          cwd: "/repo",
          workspaceId: null,
        },
      });
      const privatePoller = (
        harness.service as unknown as { substitutePrivatePoller: LarkSubstitutePrivatePoller }
      ).substitutePrivatePoller;

      const enabledMode = await harness.service.setSubstituteModeEnabled(storedMode.id, true);
      const scan = privatePoller.runMode(enabledMode);

      await vi.waitFor(() => expect(harness.createAgent).toHaveBeenCalledTimes(1));
      expect(vi.mocked(harness.createAgent).mock.calls[0]![0]).not.toHaveProperty("background");
      expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(1);
      expect(harness.adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
      expect(harness.adapter.sendTextWithResult).not.toHaveBeenCalled();
      expect(harness.service.listSubstituteTasks(storedMode.id)).toEqual([
        expect.objectContaining({
          modeId: storedMode.id,
          source: "private_scan",
          chatId: "oc_private_source",
          messageId: "om_private_question",
          status: "running",
          agentId: "agent-created",
        }),
      ]);

      harness.lastMessages.set("agent-created", "可以，具体取决于业务和支付渠道配置。");
      await harness.emitAgentState("agent-created", "running");
      await harness.emitAgentState("agent-created", "idle");
      await scan;
      if (sendMode === "review") {
        await vi.waitFor(() =>
          expect(harness.service.listSubstituteTasks(storedMode.id)[0]?.status).toBe("review"),
        );
        expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
        expect(harness.agentManager.archiveAgentForClient).not.toHaveBeenCalled();
        const task = harness.service.listSubstituteTasks(storedMode.id)[0]!;
        await harness.service.reviewSubstituteTask(storedMode.id, task.id, "send");
      }

      // Scanning releases before the independent private reply finishes.
      await vi.waitFor(() =>
        expect(harness.agentManager.archiveAgentForClient).toHaveBeenCalledTimes(1),
      );
      expect(harness.adapter.createSubstituteRelayChat).toHaveBeenCalledTimes(1);
      expect(harness.adapter.sendTextWithResult).toHaveBeenCalledWith(
        expect.anything(),
        "oc_private_relay",
        expect.stringContaining('【替身私聊转发】<at user_id="ou_private_peer"></at>'),
      );
      expect(harness.adapter.replyToMessageInThread).toHaveBeenCalledWith(
        expect.anything(),
        "om_forwarded_private_question",
        `${replyMentionSender ? '<at user_id="ou_private_peer"></at> ' : ""}【代授权用户回复】\n\n可以，具体取决于业务和支付渠道配置。`,
      );
      expect(harness.service.listSubstituteTasks(storedMode.id)).toEqual([
        expect.objectContaining({
          status: sendMode === "auto" ? "completed" : "sent",
          agentId: "agent-created",
          error: null,
        }),
      ]);
      expect(harness.agentManager.archiveAgentForClient).toHaveBeenCalledWith("agent-created");
      if (sendMode === "review") {
        await harness.service.stop();
        return;
      }

      privateMessages = [
        {
          message_id: "om_private_follow_up",
          chat_id: "oc_private_source",
          create_time: String(createTime + 1_000),
          sender: {
            id: "ou_private_peer",
            id_type: "open_id",
            sender_type: "user",
            sender_name: "私聊用户",
          },
          body: { content: JSON.stringify({ text: "那第二个问题呢？" }) },
        },
      ];
      const followUpScan = privatePoller.runMode({ ...storedMode, enabled: true });
      await vi.waitFor(() => expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(2));

      expect(harness.createAgent).toHaveBeenCalledTimes(1);
      expect(harness.service.listSubstituteTasks(storedMode.id)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            messageId: "om_private_question",
            agentId: "agent-created",
          }),
          expect.objectContaining({
            messageId: "om_private_follow_up",
            agentId: "agent-created",
          }),
        ]),
      );

      harness.lastMessages.set("agent-created", "第二个问题的回答。");
      await harness.emitAgentState("agent-created", "running");
      await harness.emitAgentState("agent-created", "idle");
      await followUpScan;

      await vi.waitFor(() =>
        expect(harness.agentManager.archiveAgentForClient).toHaveBeenCalledTimes(2),
      );
      expect(harness.adapter.createSubstituteRelayChat).toHaveBeenCalledTimes(1);
      expect(harness.adapter.replyToMessageInThread).toHaveBeenLastCalledWith(
        expect.anything(),
        "om_forwarded_private_question",
        `${replyMentionSender ? '<at user_id="ou_private_peer"></at> ' : ""}【代授权用户回复】\n\n第二个问题的回答。`,
      );
      expect(harness.agentManager.archiveAgentForClient).toHaveBeenCalledTimes(2);
    },
  );

  test.each([
    ["plan", "thread"],
    ["question", "thread"],
    ["plan", "direct"],
    ["question", "direct"],
  ] as const)(
    "retains a private %s checkpoint until native approval and the actual answer (%s)",
    async (kind, replyMode) => {
      const h = await createHarness({ withPrivatePoller: true });
      const transport = enableTransport(h);
      const mode = await h.service.createSubstituteMode({
        name: "Private checkpoint",
        enabled: true,
        botId: h.botId,
        replyMode,
        privateScan: {
          enabled: false,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 10,
        },
        groupScan: {
          enabled: false,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 10,
        },
        disclosure: { enabled: false, prompt: "" },
        customPrompt: "",
        delaySeconds: 0,
        autoArchiveAgent: false,
        activeTimeRanges: [],
        audienceAllowlist: [],
        audienceDenylist: [],
        questionAllowlist: [],
        questionDenylist: [],
        allowlist: [],
        denylist: [],
        target: {
          kind: "workspace",
          provider: "codex",
          model: null,
          cwd: "/repo",
          workspaceId: null,
        },
      });
      const source = {
        ...transportIncoming(),
        chatType: "p2p",
        threadId: null,
        rootMessageId: null,
        mentions: [],
      };
      const privateReplies = h.service as unknown as {
        preparePrivateSubstituteReply(
          input: LarkPrivateSubstituteReplyPreparationInput,
        ): Promise<LarkPrivateSubstituteReplyPreparation>;
        deliverPrivateSubstituteReply(
          input: LarkPrivateSubstituteReplyDeliveryInput,
        ): Promise<void>;
      };
      await h.service.start();
      const preparing = privateReplies.preparePrivateSubstituteReply({
        botId: h.botId,
        modeId: mode.id,
        matchedMode: {
          mode,
          substituteUser: { openId: "ou_substitute", name: "Substitute", email: null },
          messageAllowRules: [],
          messageDenyRules: [],
          groupAllowRules: [],
          groupDenyRules: [],
          groupContext: null,
        },
        event: source,
        supplementalEvents: [],
      });
      const settled = vi.fn();
      void preparing.then(settled, settled);
      await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
      await h.emitAgentState("agent-created", "running");
      const request = {
        id: "private-checkpoint",
        provider: "codex" as const,
        kind,
        name: "Approve",
        ...(kind === "question"
          ? {
              input: {
                questions: [{ header: "Scope", question: "Proceed?", options: [{ label: "Yes" }] }],
              },
            }
          : {}),
      };
      vi.mocked(h.agentManager.getPendingPermissions).mockReturnValue([request]);
      await h.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-created",
        event: { type: "permission_requested", provider: "codex", request },
      });
      h.lastMessages.set("agent-created", "The plan is ready");
      await h.emitAgentEvent({
        type: "agent_stream",
        agentId: "agent-created",
        event: { type: "turn_completed", provider: "codex", turnId: "plan-turn" },
      });
      await h.emitAgentState("agent-created", "idle");
      expect(settled).not.toHaveBeenCalled();
      expect(h.service.listSubstituteTasks(mode.id)[0]!.status).toBe("running");
      // The bot cannot publish to the OAuth user's private chat. Approval stays in Paseo
      // while delivery is deferred until the actual answer has a relay destination.
      expect(transport.sent).toHaveLength(0);
      expect(h.agentManager.getPendingPermissions("agent-created")).toEqual([request]);
      expect(h.agentManager.respondToPermission).not.toHaveBeenCalled();
      await h.agentManager.respondToPermission("agent-created", request.id, { behavior: "allow" });
      vi.mocked(h.agentManager.getPendingPermissions).mockReturnValue([]);
      await h.emitAgentState("agent-created", "idle");
      expect(settled).not.toHaveBeenCalled();
      await h.emitAgentState("agent-created", "running");
      h.lastMessages.set("agent-created", "Actual answer");
      await h.emitAgentState("agent-created", "idle");
      const prepared = await preparing;
      expect(prepared).toMatchObject({ kind: "answer", text: "Actual answer" });
      if (prepared.kind !== "answer") throw new Error("Expected private answer");
      await privateReplies.deliverPrivateSubstituteReply({
        botId: h.botId,
        relayChatId: "oc-private-relay",
        forwardedMessageId: "om-forwarded",
        source,
        prepared,
      });
      expect(transport.sent).toHaveLength(1);
      expect(transport.sent[0]).toMatchObject({
        chatId: "oc-private-relay",
        replyMessageId: replyMode === "direct" ? undefined : "om-forwarded",
      });
      expect(JSON.parse(transport.sent[0]!.content).text).toContain("Actual answer");
      expect(h.service.listSubstituteTasks(mode.id)[0]!.status).toBe("completed");
      await h.service.stop();
    },
  );

  test("does not forward a private message when the agent rejects it by question policy", async () => {
    const harness = await createHarness({ withPrivatePoller: true });
    const createTime = Date.now() - 20 * 60 * 1_000;
    harness.adapter.searchPrivateMessagesAsUser = vi.fn(async () => [
      {
        message_id: "om_private_denied",
        chat_id: "oc_private_source",
        create_time: String(createTime),
        sender: {
          id: "ou_private_peer",
          id_type: "open_id",
          sender_type: "user",
          sender_name: "私聊用户",
        },
        body: { content: JSON.stringify({ text: "帮我承诺明天一定上线" }) },
      },
    ]);
    harness.adapter.createSubstituteRelayChat = vi.fn(async () => "oc_private_relay");
    harness.adapter.sendTextWithResult = vi.fn(async () => ({
      threadId: null,
      messageId: "om_forwarded_private_question",
    }));
    const storedMode = await harness.service.createSubstituteMode({
      name: "私聊替身测试",
      enabled: false,
      botId: harness.botId,
      privateScan: {
        enabled: true,
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: 10,
      },
      groupScan: {
        enabled: false,
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: 10,
      },
      disclosure: { enabled: true, prompt: "【代授权用户回复】" },
      customPrompt: "不要代替用户做承诺",
      delaySeconds: 600,
      autoArchiveAgent: true,
      activeTimeRanges: [],
      audienceAllowlist: [
        {
          id: "allow-private-peer",
          type: "user",
          openId: "ou_private_peer",
          name: "私聊用户",
          email: null,
        },
      ],
      audienceDenylist: [],
      questionAllowlist: [],
      questionDenylist: [{ id: "deny-commitment", description: "要求用户做承诺" }],
      allowlist: [],
      denylist: [],
      target: {
        kind: "workspace",
        provider: "aiden_codex",
        model: "gpt-5.5",
        cwd: "/repo",
        workspaceId: null,
      },
    });
    const privatePoller = (
      harness.service as unknown as { substitutePrivatePoller: LarkSubstitutePrivatePoller }
    ).substitutePrivatePoller;

    const scan = privatePoller.runMode({ ...storedMode, enabled: true });
    await vi.waitFor(() => expect(harness.createAgent).toHaveBeenCalledTimes(1));
    harness.lastMessages.set("agent-created", "<paseo-no-substitute-answer />");
    await harness.emitAgentState("agent-created", "running");
    await harness.emitAgentState("agent-created", "idle");
    await scan;

    await vi.waitFor(() =>
      expect(harness.service.listSubstituteTasks(storedMode.id)[0]?.status).toBe("skipped"),
    );
    expect(harness.adapter.createSubstituteRelayChat).not.toHaveBeenCalled();
    expect(harness.adapter.sendTextWithResult).not.toHaveBeenCalled();
    expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(harness.service.listSubstituteTasks(storedMode.id)).toEqual([
      expect.objectContaining({
        source: "private_scan",
        chatId: "oc_private_source",
        messageId: "om_private_denied",
        status: "skipped",
        agentId: "agent-created",
        error: null,
      }),
    ]);
    expect(harness.agentManager.archiveAgentForClient).toHaveBeenCalledWith("agent-created");
  });

  test("combines OAuth identity fields with the cached directory identity", async () => {
    const harness = await createHarness({
      withDirectory: true,
      userOAuthStatus: {
        appId: "cli_test",
        authorized: true,
        needsAuthorization: false,
        expiresAt: "2026-08-30T10:00:00.000Z",
        refreshTokenExpiresAt: "2026-09-30T10:00:00.000Z",
        openId: "ou_1",
        email: null,
        displayName: "张三",
        scope:
          "offline_access im:chat:read im:chat.members:write_only im:message.group_msg:get_as_user",
      },
    });
    await harness.directoryStore.observeUser(
      "cli_test",
      {
        openId: "ou_1",
        email: "alice@example.com",
        displayName: "Lark user",
      },
      "2026-08-30T00:00:00.000Z",
    );

    await expect(harness.service.getUserOAuthStatus("cli_test")).resolves.toMatchObject({
      openId: "ou_1",
      email: "alice@example.com",
      displayName: "张三",
    });
    expect(harness.directoryStore.findUser("cli_test", "ou_1")).toMatchObject({
      email: "alice@example.com",
      displayName: "张三",
    });
  });

  test("shares a known user identity across bot App IDs through union ID", async () => {
    const harness = await createHarness({ withDirectory: true });
    const sourcePairing = await harness.store.upsertPendingPairing(harness.botId, {
      openId: "ou_source",
      unionId: "on_shared",
      chatId: "oc_source",
      displayName: "Lark user",
      createdAt: "2026-08-30T00:00:00.000Z",
      expiresAt: "2026-08-30T00:15:00.000Z",
    });
    await harness.store.approvePairing(
      harness.botId,
      sourcePairing.code,
      "2026-08-30T00:01:00.000Z",
    );
    const targetBot = await harness.store.configure({
      createNew: true,
      appId: "cli_target",
      appSecret: "target-secret",
      substitute: {
        enabled: true,
        openId: "ou_target",
        name: "Lark user",
      },
    });
    const targetPairing = await harness.store.upsertPendingPairing(targetBot.id, {
      openId: "ou_target",
      unionId: "on_shared",
      chatId: "oc_target",
      displayName: "Lark user",
      createdAt: "2026-08-30T00:00:00.000Z",
      expiresAt: "2026-08-30T00:15:00.000Z",
    });
    await harness.store.approvePairing(
      targetBot.id,
      targetPairing.code,
      "2026-08-30T00:01:00.000Z",
    );
    await harness.directoryStore.observeUser(
      "cli_test",
      {
        openId: "ou_source",
        email: "alice@example.com",
        displayName: "张三",
      },
      "2026-08-30T00:00:00.000Z",
    );

    await harness.service.start();

    expect(harness.directoryStore.findUser("cli_target", "ou_target")).toMatchObject({
      email: "alice@example.com",
      displayName: "张三",
    });
  });

  test("creates a Lark topic with the selected team leader context", async () => {
    const harness = await createHarness();
    await harness.store.configure({
      botId: harness.botId,
      target: {
        kind: "team",
        teamId: "team-delivery",
        provider: "claude",
        model: "sonnet",
        modeId: "accept-edits",
        thinkingOptionId: "high",
        cwd: "/repo",
        workspaceId: null,
      },
    });
    vi.mocked(harness.teamStore.get).mockReturnValue({
      id: "team-delivery",
      userId: "local",
      name: "Delivery",
      workspace: "",
      workspaceMode: "shared",
      leaderAssistantId: "assistant-lead",
      assistantIds: ["assistant-lead", "assistant-review"],
      assistants: [],
      createdAt: 1,
      updatedAt: 1,
    });
    vi.mocked(harness.assistantStore.get).mockImplementation((id) => {
      if (id === "assistant-lead") {
        return {
          id,
          name: "Lead",
          description: "Plans and delegates",
          prompt: "Lead the delivery.",
          memoryEnabled: false,
          memory: "",
          memorySummary: "",
          memoryFiles: { summaryPath: "", detailFiles: [] },
          resourceSelection: {
            mode: "all-enabled",
            selectedMcpServerIds: [],
            selectedSkillIds: [],
          },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        };
      }
      if (id === "assistant-review") {
        return {
          id,
          name: "Reviewer",
          description: "Reviews changes",
          prompt: "Review changes.",
          memoryEnabled: false,
          memory: "",
          memorySummary: "",
          memoryFiles: { summaryPath: "", detailFiles: [] },
          resourceSelection: {
            mode: "all-enabled",
            selectedMcpServerIds: [],
            selectedSkillIds: [],
          },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        };
      }
      return null;
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_team",
      messageId: "om_team",
      chatId: "oc_1",
      chatType: "p2p",
      threadId: null,
      rootMessageId: null,
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Team topic",
      text: "Please deliver this.",
      createTime: 1767226200000,
      mentions: [],
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          model: "sonnet",
          modeId: "accept-edits",
          thinkingOptionId: "high",
        }),
        labels: expect.objectContaining({
          assistantId: "assistant-lead",
          "paseo.team-id": "team-delivery",
          "paseo.team-role": "leader",
        }),
      }),
    );
    const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1];
    expect(prompt).toEqual(expect.stringContaining('You are the leader of the "Delivery" team.'));
  });

  test("acks the first mention in an existing Lark topic before creating the agent", async () => {
    const harness = await createHarness();
    vi.mocked(harness.adapter.replyToMessageInThread).mockResolvedValue({
      threadId: "omt_topic",
      messageId: "om_ack_existing_topic",
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_first_existing_topic",
      messageId: "om_current",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Release plan",
      text: "@Paseo Please work on this topic.",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.adapter.replyToMessageInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_current",
      "收到消息，处理中",
    );
    expect(harness.createAgent).toHaveBeenCalled();
    expect(
      vi.mocked(harness.adapter.replyToMessageInThread).mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(harness.createAgent).mock.invocationCallOrder[0] ?? 0);

    harness.lastMessages.set(
      "agent-created",
      "<!-- paseo:lark-route=user -->\nFirst topic answer.",
    );
    await harness.emitAgentState("agent-created", "running");
    await harness.emitAgentState("agent-created", "idle");

    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_ack_existing_topic",
      '<at user_id="ou_1"></at> First topic answer.',
    );
  });

  test("does not mention the sender when the Lark request explicitly asks not to", async () => {
    const harness = await createHarness();
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      userId: "user-1",
      agentId: "agent-1",
      title: "Release plan",
      now: "2026-01-01T00:02:00.000Z",
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_no_at",
      messageId: "om_no_at",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Release plan",
      text: "@Paseo Please check this, 不要 at 我。",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    harness.lastMessages.set("agent-1", "No mention answer.");
    await harness.emitAgentState("agent-1", "running");
    await harness.emitAgentState("agent-1", "idle");

    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_root",
      "No mention answer.",
    );
  });

  test("injects Lark topic history since the previous mention into existing agents", async () => {
    const harness = await createHarness();
    const previousMentionAt = new Date(1767225600000).toISOString();
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      userId: "user-1",
      agentId: "agent-1",
      title: "Release plan",
      now: previousMentionAt,
    });
    vi.mocked(harness.adapter.listThreadMessages).mockResolvedValue([
      {
        message_id: "om_previous_at",
        root_id: "om_root",
        create_time: "1767225600000",
        sender_name: "Alice",
        msg_type: "text",
        body: { content: JSON.stringify({ text: "@Paseo earlier request" }) },
      },
      {
        message_id: "om_context",
        root_id: "om_root",
        create_time: "1767225900000",
        sender_name: "Bob",
        msg_type: "text",
        body: { content: JSON.stringify({ text: "The deployment failed on canary." }) },
      },
      {
        message_id: "om_current",
        root_id: "om_root",
        create_time: "1767226200000",
        sender_name: "Alice",
        msg_type: "text",
        body: { content: JSON.stringify({ text: "@Paseo summarize the latest context" }) },
      },
    ]);

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_history",
      messageId: "om_current",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Release plan",
      text: "@Paseo summarize the latest context",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.adapter.listThreadMessages).toHaveBeenCalledWith(
      expect.anything(),
      "omt_topic",
      { pageSize: 100, sortType: "ByCreateTimeDesc" },
    );
    expect(harness.agentManager.streamAgent).toHaveBeenCalled();
    const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1];
    expect(prompt).toContain('<lark_topic_history topic_id="omt_topic" count="1"');
    expect(prompt).toContain("Bob: The deployment failed on canary.");
    expect(prompt).not.toContain("earlier request");
    expect(prompt).toContain("@Paseo summarize the latest context");
  });

  test("fetches and injects a quoted interactive message with user card content", async () => {
    const harness = await createHarness();
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      userId: "user-1",
      agentId: "agent-1",
      title: "报警处理",
      now: "2026-07-29T03:00:00.000Z",
    });
    vi.mocked(harness.adapter.listThreadMessages).mockResolvedValue([
      {
        message_id: "om_alarm_card",
        root_id: "om_root",
        create_time: "1785294036000",
        sender: { sender_name: "Alarm bot", sender_type: "app" },
        msg_type: "interactive",
        body: { content: JSON.stringify({ text: "请升级至最新版本客户端，以查看内容" }) },
      },
    ]);
    vi.mocked(harness.adapter.getMessage).mockImplementation(
      async (_config, messageId, options) => {
        expect(messageId).toBe("om_alarm_card");
        return {
          message_id: "om_alarm_card",
          sender: { sender_name: "Alarm bot", sender_type: "app" },
          msg_type: "interactive",
          body: {
            content: options?.userCardContent
              ? JSON.stringify({
                  schema: "2.0",
                  header: {
                    title: { tag: "plain_text", content: "报警是否有帮助？" },
                  },
                  body: {
                    elements: [
                      {
                        tag: "markdown",
                        content: "[fanyunzhe] 确认了报警",
                      },
                    ],
                  },
                })
              : JSON.stringify({ text: "请升级至最新版本客户端，以查看内容" }),
          },
        };
      },
    );

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_quoted_card",
      messageId: "om_current",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      quotedMessageId: "om_alarm_card",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "报警处理",
      text: "@Paseo 帮我查看引用的报警",
      createTime: 1785295800000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.adapter.getMessage).toHaveBeenCalledWith(expect.anything(), "om_alarm_card");
    expect(harness.adapter.getMessage).toHaveBeenCalledWith(expect.anything(), "om_alarm_card", {
      userCardContent: true,
    });
    const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1];
    expect(prompt).toContain('<lark_quoted_message message_id="om_alarm_card" type="interactive">');
    expect(prompt).toContain("报警是否有帮助？");
    expect(prompt).toContain("[fanyunzhe] 确认了报警");
    expect(prompt).not.toContain("请升级至最新版本客户端");
  });

  test("fetches topic history with the resolved thread id when the Lark event omits thread_id", async () => {
    const harness = await createHarness();
    vi.mocked(harness.adapter.replyToMessageInThread).mockResolvedValue({
      threadId: "omt_resolved",
      messageId: "om_ack",
    });
    vi.mocked(harness.adapter.listThreadMessages).mockResolvedValue([
      {
        message_id: "om_context",
        create_time: "1767225900000",
        sender_name: "Bob",
        msg_type: "text",
        body: { content: JSON.stringify({ text: "上文讨论：灰度失败，需要看错误码。" }) },
      },
      {
        message_id: "om_current",
        create_time: "1767226200000",
        sender_name: "Alice",
        msg_type: "text",
        body: { content: JSON.stringify({ text: "@Paseo 帮忙分析" }) },
      },
      {
        message_id: "om_ack",
        create_time: "1767226201000",
        sender_name: "Paseo",
        msg_type: "text",
        body: { content: JSON.stringify({ text: "Received. Paseo is working on this topic…" }) },
      },
    ]);

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_resolved_history",
      messageId: "om_current",
      chatId: "oc_1",
      chatType: "group",
      threadId: null,
      rootMessageId: null,
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "故障分析",
      text: "@Paseo 帮忙分析",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.adapter.listThreadMessages).toHaveBeenCalledWith(
      expect.anything(),
      "omt_resolved",
      { pageSize: 100, sortType: "ByCreateTimeDesc" },
    );
    expect(harness.agentManager.streamAgent).toHaveBeenCalled();
    const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1];
    expect(prompt).toContain('<lark_topic_history topic_id="omt_resolved" count="1"');
    expect(prompt).toContain("Bob: 上文讨论：灰度失败，需要看错误码。");
    expect(prompt).not.toContain("Received. Paseo is working");
    expect(prompt).toContain("@Paseo 帮忙分析");
  });

  test("enriches omitted thread metadata with message.get before fetching topic history", async () => {
    const harness = await createHarness();
    vi.mocked(harness.adapter.replyToMessageInThread).mockResolvedValue({
      threadId: "omt_from_get",
      messageId: "om_ack_from_get",
    });
    vi.mocked(harness.adapter.getMessage).mockResolvedValue({
      message_id: "om_current",
      chat_id: "oc_1",
      chat_type: "group",
      thread_id: "omt_from_get",
      root_id: "om_root_from_get",
      create_time: "1767226200000",
      msg_type: "text",
      body: { content: JSON.stringify({ text: "@Paseo 结合话题上文回答" }) },
      mentions: [{ key: "@_user_1", name: "Paseo", id: { open_id: "ou_bot" } }],
    });
    vi.mocked(harness.adapter.listThreadMessages).mockResolvedValue([
      {
        message_id: "om_context",
        root_id: "om_root_from_get",
        create_time: "1767225900000",
        sender_name: "Bob",
        msg_type: "text",
        body: { content: JSON.stringify({ text: "话题里的历史消息" }) },
      },
      {
        message_id: "om_current",
        root_id: "om_root_from_get",
        create_time: "1767226200000",
        sender_name: "Alice",
        msg_type: "text",
        body: { content: JSON.stringify({ text: "@Paseo 结合话题上文回答" }) },
      },
    ]);

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_enrich_history",
      messageId: "om_current",
      chatId: "oc_1",
      threadId: null,
      rootMessageId: null,
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "结合话题上文回答",
      text: "@Paseo 结合话题上文回答",
      createTime: null,
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.adapter.replyToMessageInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_current",
      "收到消息，处理中",
    );
    expect(harness.adapter.listThreadMessages).toHaveBeenCalledWith(
      expect.anything(),
      "omt_from_get",
      { pageSize: 100, sortType: "ByCreateTimeDesc" },
    );
    expect(harness.agentManager.streamAgent).toHaveBeenCalled();
    const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1];
    expect(prompt).toContain('<lark_topic_history topic_id="omt_from_get" count="1"');
    expect(prompt).toContain("Bob: 话题里的历史消息");
    expect(prompt).toContain("@Paseo 结合话题上文回答");
  });

  test("ignores unmentioned group messages instead of replying to every group message", async () => {
    const harness = await createHarness();

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_group_without_mention",
      messageId: "om_plain",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Release plan",
      text: "这是一条普通群消息，不应该触发 Paseo。",
      createTime: 1767226200000,
      mentions: [],
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(harness.adapter.replyInThread).not.toHaveBeenCalled();
    expect(harness.adapter.listThreadMessages).not.toHaveBeenCalled();
    expect(harness.createAgent).not.toHaveBeenCalled();
    expect(harness.agentManager.streamAgent).not.toHaveBeenCalled();
  });

  test("handles a group message that mentions the configured substitute target", async () => {
    vi.useFakeTimers();
    const harness = await createHarness();
    await harness.store.configure({
      botId: harness.botId,
      substitute: {
        enabled: true,
        openId: "ou_substitute",
        name: "张三",
      },
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_group_substitute",
      messageId: "om_substitute",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Release plan",
      text: "@张三 请代表他回复。",
      createTime: 1767226200000,
      mentions: [
        {
          key: "@_user_1",
          name: "事件中的名称可以不同",
          openId: "ou_substitute",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    } satisfies NormalizedLarkMessageEvent);
    await advanceSubstituteDelay(harness.service);

    expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(harness.adapter.replyInThread).not.toHaveBeenCalled();
    expect(harness.createAgent).toHaveBeenCalled();
    const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1];
    expect(prompt).toContain("<lark_substitute_trigger>");
    expect(prompt).toContain('<configured_target open_id="ou_substitute" name="张三" />');
    expect(prompt).toContain("Reply on behalf of that person");
    expect(harness.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          systemPrompt: expect.stringContaining("<lark_substitute_trigger>"),
        }),
      }),
    );

    harness.lastMessages.set("agent-created", "1 + 1 = 2。");
    await harness.emitAgentState("agent-created", "running");
    await harness.emitAgentState("agent-created", "idle");

    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_root",
      '<at user_id="ou_1"></at> 【代张三回复】\n\n1 + 1 = 2。',
    );
  });

  test("titles a substitute session from the original Lark message", async () => {
    vi.useFakeTimers();
    const harness = await createHarness();
    await harness.store.configure({
      botId: harness.botId,
      substitute: {
        enabled: true,
        openId: "ou_substitute",
        name: "张三",
      },
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_group_substitute_title",
      messageId: "om_substitute_title",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Release plan",
      text: "@张三 帮忙确认一下发布窗口。后续再补充细节",
      createTime: 1767226200000,
      mentions: [
        {
          key: "@_user_1",
          name: "张三",
          openId: "ou_substitute",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    } satisfies NormalizedLarkMessageEvent);
    await advanceSubstituteDelay(harness.service);

    expect(harness.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "@张三 帮忙确认一下发布窗口",
        workspaceTitle: "@张三 帮忙确认一下发布窗口",
        config: expect.objectContaining({ title: "@张三 帮忙确认一下发布窗口" }),
      }),
    );
  });

  test("backfills unnamed substitute task workspaces with the session title", async () => {
    const setCommandWorkspaceTitle = vi.fn(async () => undefined);
    const getCommandWorkspace = vi.fn(async (workspaceId: string) =>
      workspaceId === "wks_substitute"
        ? {
            workspaceId,
            projectId: "prj_substitute",
            displayName: "prj_substitute",
            title: null,
          }
        : null,
    );
    const h = await createHarness({
      commandHost: { getCommandWorkspace, setCommandWorkspaceTitle },
    });
    const store = asInternals<{
      substituteTaskStore: {
        enqueue: (input: Record<string, unknown>, now: string) => Promise<{ id: string }>;
        attachAgent: (taskId: string, agentId: string, now: string) => Promise<unknown>;
      };
    }>(h.service).substituteTaskStore;
    const task = await store.enqueue(
      {
        modeId: "mode-1",
        modeName: "个人替身",
        botId: h.botId,
        source: "private_scan",
        chatId: "10",
        chatName: null,
        messageId: "om_workspace_title",
        senderOpenId: "ou_1",
        senderName: null,
        content: "帮我查一下账单",
        scheduledAt: null,
      },
      "2026-12-22T00:00:00.000Z",
    );
    await store.attachAgent(task.id, "agent-workspace-title", "2026-12-22T00:00:01.000Z");
    vi.mocked(h.agentStorage.get).mockImplementation(
      async () =>
        ({
          id: "agent-workspace-title",
          title: "帮我查一下账单",
          workspaceId: "wks_substitute",
        }) as never,
    );
    await asInternals<{ backfillSubstituteTaskWorkspaceTitles(): Promise<void> }>(
      h.service,
    ).backfillSubstituteTaskWorkspaceTitles();
    expect(setCommandWorkspaceTitle).toHaveBeenCalledWith("wks_substitute", "帮我查一下账单");
  });

  test("creates the topic with the final substitute answer instead of a processing ACK", async () => {
    vi.useFakeTimers();
    const harness = await createHarness();
    await harness.store.configure({
      botId: harness.botId,
      substitute: {
        enabled: true,
        openId: "ou_substitute",
        name: "张三",
      },
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_new_substitute_topic",
      messageId: "om_new_substitute_topic",
      chatId: "oc_1",
      chatType: "group",
      threadId: null,
      rootMessageId: null,
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "New substitute topic",
      text: "@张三 1+1等于几？",
      createTime: 1767226200000,
      mentions: [
        {
          key: "@_user_1",
          name: "张三",
          openId: "ou_substitute",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    } satisfies NormalizedLarkMessageEvent);
    await advanceSubstituteDelay(harness.service);

    expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(harness.adapter.replyInThread).not.toHaveBeenCalled();

    harness.lastMessages.set("agent-created", "2。");
    await harness.emitAgentState("agent-created", "running");
    await harness.emitAgentState("agent-created", "idle");

    expect(harness.adapter.replyToMessageInThread).toHaveBeenCalledTimes(1);
    expect(harness.adapter.replyToMessageInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_new_substitute_topic",
      '<at user_id="ou_1"></at> 【代张三回复】\n\n2。',
    );
    expect(
      harness.store.findConversationByThread(harness.botId, "oc_1", "omt_created"),
    ).toMatchObject({
      agentId: "agent-created",
      rootMessageId: "om_new_substitute_topic",
    });
    expect(harness.agentManager.archiveAgentForClient).not.toHaveBeenCalled();
  });

  test("reuses one Agent session for later substitute replies in the same group", async () => {
    vi.useFakeTimers();
    const harness = await createHarness();
    await harness.store.configure({
      botId: harness.botId,
      substitute: {
        enabled: true,
        openId: "ou_substitute",
        name: "张三",
      },
    });
    vi.mocked(harness.adapter.replyToMessageInThread)
      .mockResolvedValueOnce({
        threadId: "omt_first",
        messageId: "om_first_reply",
      })
      .mockResolvedValueOnce({
        threadId: "omt_second",
        messageId: "om_second_reply",
      });

    const sendSubstituteQuestion = async (messageId: string, text: string) => {
      await harness.service.handleIncomingEvent(harness.botId, {
        eventId: `evt_${messageId}`,
        messageId,
        chatId: "oc_1",
        chatType: "group",
        threadId: null,
        rootMessageId: null,
        openId: "ou_1",
        unionId: null,
        displayName: "Alice",
        topicName: "Release plan",
        text,
        createTime: Date.now(),
        mentions: [
          {
            key: "@_user_1",
            name: "张三",
            openId: "ou_substitute",
            userId: null,
            appId: null,
            idType: "open_id",
          },
        ],
      } satisfies NormalizedLarkMessageEvent);
      await advanceSubstituteDelay(harness.service);
    };

    await sendSubstituteQuestion("om_first", "@张三 第一个问题");
    expect(harness.createAgent).toHaveBeenCalledTimes(1);
    expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(1);

    harness.lastMessages.set("agent-created", "第一个回答");
    await harness.emitAgentState("agent-created", "running");
    await harness.emitAgentState("agent-created", "idle");

    await sendSubstituteQuestion("om_second", "@张三 第二个问题");
    expect(harness.createAgent).toHaveBeenCalledTimes(1);
    expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(2);
    expect(harness.service.listSubstituteTasks()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ messageId: "om_first", agentId: "agent-created" }),
        expect.objectContaining({ messageId: "om_second", agentId: "agent-created" }),
      ]),
    );

    harness.lastMessages.set("agent-created", "第二个回答");
    await harness.emitAgentState("agent-created", "running");
    await harness.emitAgentState("agent-created", "idle");

    expect(harness.adapter.replyToMessageInThread).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      "om_first",
      '<at user_id="ou_1"></at> 【代张三回复】\n\n第一个回答',
    );
    expect(harness.adapter.replyToMessageInThread).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      "om_second",
      '<at user_id="ou_1"></at> 【代张三回复】\n\n第二个回答',
    );
  });

  test("reuses the thread-bound Agent for follow-up group message processor questions", async () => {
    const harness = await createHarness();
    const processor = await harness.service.createGroupMessageProcessor({
      name: "研发群自动答疑",
      enabled: true,
      botId: harness.botId,
      realtime: { enabled: true, delaySeconds: 0 },
      scan: { enabled: false, intervalMinutes: 30, lookbackMinutes: 60, excludeRecentMinutes: 10 },
      context: { previousMessageCount: 0, followingMessageCount: 0 },
      replyPrompt: "直接回答当前问题",
      autoArchiveAgent: false,
      target: {
        kind: "workspace",
        provider: "claude",
        model: null,
        cwd: "/repo",
        workspaceId: null,
        projectId: null,
      },
    });
    vi.mocked(harness.adapter.replyToMessageInThread).mockResolvedValueOnce({
      threadId: "omt_first",
      messageId: "om_first_reply",
    });

    const sendQuestion = (
      messageId: string,
      text: string,
      threadId: string | null,
      rootMessageId: string | null,
    ) =>
      harness.service.handleIncomingEvent(harness.botId, {
        eventId: `evt_${messageId}`,
        rawMessage: {
          message_id: messageId,
          content: JSON.stringify({ text }),
        },
        messageId,
        chatId: "oc_1",
        chatType: "group",
        threadId,
        rootMessageId,
        openId: "ou_1",
        unionId: null,
        senderType: "user",
        senderAppId: null,
        displayName: "Alice",
        topicName: "发布问题",
        text,
        createTime: Date.now(),
        mentions: [],
      } satisfies NormalizedLarkMessageEvent);

    await sendQuestion("om_first", "第一个问题", null, null);
    await vi.waitFor(() => expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(1));
    expect(harness.createAgent).toHaveBeenCalledTimes(1);

    const [firstTask] = harness.service.listGroupMessageProcessorTasks(processor.id);
    harness.lastMessages.set(
      "agent-created",
      `第一个回答\n<paseo_group_task_result>${JSON.stringify({
        taskId: firstTask.id,
        status: "completed",
      })}</paseo_group_task_result>`,
    );
    await harness.emitAgentState("agent-created", "running");
    await harness.emitAgentState("agent-created", "idle");

    await sendQuestion("om_second", "第二个问题", "omt_first", "om_first");
    await vi.waitFor(() => expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(2));
    expect(harness.createAgent).toHaveBeenCalledTimes(1);
    expect(harness.service.listGroupMessageProcessorTasks(processor.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ messageId: "om_first", agentId: "agent-created" }),
        expect.objectContaining({ messageId: "om_second", agentId: "agent-created" }),
      ]),
    );

    harness.lastMessages.set(
      "agent-created",
      `第二个回答\n<paseo_group_task_result>${JSON.stringify({
        taskId: harness.service
          .listGroupMessageProcessorTasks(processor.id)
          .find((task) => task.messageId === "om_second")!.id,
        status: "completed",
      })}</paseo_group_task_result>`,
    );
    await harness.emitAgentState("agent-created", "running");
    await harness.emitAgentState("agent-created", "idle");

    await harness.service.stop();
  });

  test.each([true, false])(
    "uses an independent substitute mode target and question policies (archive %s)",
    async (autoArchiveAgent) => {
      const harness = await createHarness();
      const rawMessage = {
        message_id: "om_independent_substitute",
        content: '{"text":"@张三 如何发布？"}',
      };
      vi.mocked(harness.adapter.listChatBots).mockResolvedValue([
        { openId: "ou_reviewer", name: "Reviewer" },
      ]);
      await harness.service.createSubstituteMode({
        name: "研发替身",
        enabled: true,
        botId: harness.botId,
        privateScan: {
          enabled: true,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 20,
        },
        groupScan: {
          enabled: false,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 10,
        },
        disclosure: { enabled: true, prompt: "【AI 协助回答】" },
        customPrompt: "回答前先核对发布规范",
        delaySeconds: 0,
        autoArchiveAgent,
        activeTimeRanges: [],
        allowlist: [
          {
            id: "allow-group",
            type: "group",
            chatId: "oc_1",
            groupId: null,
            name: "研发群",
          },
          {
            id: "allow-question",
            type: "question_type",
            description: "研发和代码问题",
          },
        ],
        denylist: [
          {
            id: "deny-question",
            type: "question_type",
            description: "人事和薪酬问题",
          },
        ],
        target: {
          kind: "workspace",
          provider: "aiden_codex",
          model: "gpt-5.5",
          cwd: "/replacement-project",
          modeId: "read-only",
          thinkingOptionId: "high",
          workspaceId: null,
        },
      });

      await harness.service.handleIncomingEvent(harness.botId, {
        eventId: "evt_independent_substitute",
        rawMessage,
        messageId: "om_independent_substitute",
        chatId: "oc_1",
        chatType: "group",
        threadId: "omt_substitute",
        rootMessageId: "om_root",
        openId: "ou_1",
        unionId: null,
        displayName: "Alice",
        topicName: "发布问题",
        text: "@张三 如何发布？",
        createTime: 1767226200000,
        mentions: [
          {
            key: "@_user_1",
            name: "张三",
            openId: "ou_substitute",
            userId: null,
            appId: null,
            idType: "open_id",
          },
        ],
      } satisfies NormalizedLarkMessageEvent);

      expect(harness.createAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "aiden_codex",
          cwd: "/replacement-project",
          config: expect.objectContaining({
            model: "gpt-5.5",
            modeId: "read-only",
            thinkingOptionId: "high",
          }),
        }),
      );
      expect(vi.mocked(harness.createAgent).mock.calls[0]![0]).not.toHaveProperty("background");
      expect(harness.adapter.addBotToChat).not.toHaveBeenCalled();
      expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
      expect(harness.adapter.replyInThread).not.toHaveBeenCalled();
      expect(harness.service.listSubstituteTasks()[0]?.error).toBeNull();
      const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1];
      expect(prompt).toContain("Additional substitute instruction: 回答前先核对发布规范");
      expect(prompt).toContain("<allow>研发和代码问题</allow>");
      expect(prompt).toContain("<deny>人事和薪酬问题</deny>");
      expect(harness.service.listSubstituteTasks()).toEqual([
        expect.objectContaining({
          source: "group_listener",
          status: "running",
          messageId: "om_independent_substitute",
          rawMessage,
          agentId: "agent-created",
        }),
      ]);

      harness.lastMessages.set("agent-created", "发布前已核对。");
      await harness.emitAgentState("agent-created", "running");
      await harness.emitAgentState("agent-created", "idle");
      expect(harness.adapter.addBotToChat).toHaveBeenCalledWith(
        expect.objectContaining({ appId: "cli_test" }),
        "oc_1",
        "cli_test",
        "u-token",
      );
      expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
        expect.anything(),
        "om_root",
        '<at user_id="ou_1"></at> 【AI 协助回答】\n\n发布前已核对。',
      );
      expect(harness.service.listSubstituteTasks()[0]).toEqual(
        expect.objectContaining({ status: "completed" }),
      );
      expect(harness.agentManager.archiveAgentForClient).toHaveBeenCalledTimes(
        autoArchiveAgent ? 1 : 0,
      );
    },
  );

  test("records realtime substitute listener failures in the task list", async () => {
    const harness = await createHarness();
    await harness.service.createSubstituteMode({
      name: "监听失败替身",
      enabled: true,
      botId: harness.botId,
      privateScan: {
        enabled: false,
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: 10,
      },
      disclosure: { enabled: true, prompt: "【机器人代答】" },
      customPrompt: "",
      delaySeconds: 0,
      activeTimeRanges: [],
      allowlist: [{ id: "allow-all", type: "all" }],
      denylist: [],
      target: {
        kind: "workspace",
        provider: "aiden_codex",
        model: "gpt-5.5",
        cwd: "/repo",
        workspaceId: null,
      },
    });
    vi.spyOn(harness.service, "handleIncomingEvent").mockRejectedValueOnce(
      new Error("监听消息处理失败"),
    );
    const event = {
      eventId: "evt_listener_failure",
      rawMessage: { message_id: "om_listener_failure", content: '{"text":"@张三 请确认"}' },
      messageId: "om_listener_failure",
      chatId: "oc_1",
      chatType: "group",
      threadId: null,
      rootMessageId: null,
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "研发群",
      text: "@张三 请确认",
      createTime: Date.now(),
      mentions: [
        {
          key: "@_user_1",
          name: "张三",
          openId: "ou_substitute",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    } satisfies NormalizedLarkMessageEvent;

    await (
      harness.service as unknown as {
        handleObservedIncomingEvent(
          botId: string,
          event: NormalizedLarkMessageEvent,
        ): Promise<void>;
      }
    ).handleObservedIncomingEvent(harness.botId, event);

    expect(harness.service.listSubstituteTasks()).toEqual([
      expect.objectContaining({
        source: "group_listener",
        status: "failed",
        failureStage: "listener",
        messageId: "om_listener_failure",
        rawMessage: event.rawMessage,
        error: "监听消息处理失败",
      }),
    ]);
  });

  test("isolates task listing, scanning, pausing and deletion by substitute mode", async () => {
    const harness = await createHarness();
    const createMode = async (name: string, chatId: string) =>
      await harness.service.createSubstituteMode({
        name,
        enabled: true,
        botId: harness.botId,
        privateScan: {
          enabled: false,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 10,
        },
        disclosure: { enabled: true, prompt: "【机器人代答】" },
        customPrompt: "",
        delaySeconds: 0,
        activeTimeRanges: [],
        allowlist: [
          {
            id: `group-${chatId}`,
            type: "group",
            chatId,
            groupId: null,
            name: `${name}群`,
          },
        ],
        denylist: [],
        target: {
          kind: "workspace",
          provider: "aiden_codex",
          model: "gpt-5.5",
          cwd: "/repo",
          workspaceId: null,
        },
      });
    const firstMode = await createMode("研发替身", "oc_first");
    const secondMode = await createMode("运营替身", "oc_second");
    const taskStore = (
      harness.service as unknown as { substituteTaskStore: LarkSubstituteTaskStore }
    ).substituteTaskStore;
    const firstTask = await taskStore.enqueue(
      {
        modeId: firstMode.id,
        modeName: firstMode.name,
        botId: firstMode.botId,
        source: "group_scan",
        chatId: "oc_first",
        chatName: "研发群",
        messageId: "om_first",
        senderOpenId: "ou_first",
        senderName: "研发用户",
        content: "研发问题",
        scheduledAt: "2026-09-07T10:01:00.000Z",
      },
      "2026-09-07T10:00:00.000Z",
    );
    const secondTask = await taskStore.enqueue(
      {
        modeId: secondMode.id,
        modeName: secondMode.name,
        botId: secondMode.botId,
        source: "group_scan",
        chatId: "oc_second",
        chatName: "运营群",
        messageId: "om_second",
        senderOpenId: "ou_second",
        senderName: "运营用户",
        content: "运营问题",
        scheduledAt: "2026-09-07T10:01:00.000Z",
      },
      "2026-09-07T10:00:01.000Z",
    );

    expect(harness.service.listSubstituteTasks(firstMode.id).map((task) => task.id)).toEqual([
      firstTask.id,
    ]);
    expect(
      await harness.service.pauseSubstituteTasks([firstTask.id, secondTask.id], firstMode.id),
    ).toEqual([firstTask.id]);
    expect(taskStore.get(secondTask.id)?.status).toBe("pending");
    expect(
      await harness.service.deleteSubstituteTasks([firstTask.id, secondTask.id], firstMode.id),
    ).toEqual([firstTask.id]);
    expect(taskStore.get(secondTask.id)).not.toBeNull();

    const groupPoller = (
      harness.service as unknown as { substituteGroupPoller: LarkSubstituteGroupPoller }
    ).substituteGroupPoller;
    const runMode = vi.spyOn(groupPoller, "runMode").mockResolvedValue();

    const scanRange = {
      lookbackMinutes: 120,
      excludeRecentMinutes: 1,
    };
    await expect(harness.service.scanSubstituteTasksNow(firstMode.id, scanRange)).resolves.toEqual({
      enabledModeCount: 1,
      groupScanCount: 1,
      privateScanCount: 0,
    });
    expect(runMode).toHaveBeenCalledTimes(1);
    expect(runMode).toHaveBeenCalledWith(expect.objectContaining({ id: firstMode.id }), scanRange);
  });

  test("manually retries a failed substitute scan task and updates the same record", async () => {
    const harness = await createHarness();
    const mode = await harness.service.createSubstituteMode({
      name: "可重试替身",
      enabled: true,
      botId: harness.botId,
      privateScan: {
        enabled: false,
        intervalMinutes: 30,
        lookbackMinutes: 60,
        excludeRecentMinutes: 10,
      },
      disclosure: { enabled: true, prompt: "【机器人代答】" },
      customPrompt: "",
      delaySeconds: 0,
      activeTimeRanges: [],
      allowlist: [
        {
          id: "group-retry",
          type: "group",
          chatId: "oc_retry",
          groupId: null,
          name: "重试群",
        },
      ],
      denylist: [],
      target: {
        kind: "workspace",
        provider: "aiden_codex",
        model: "gpt-5.5",
        cwd: "/repo",
        workspaceId: null,
      },
    });
    const taskStore = (
      harness.service as unknown as { substituteTaskStore: LarkSubstituteTaskStore }
    ).substituteTaskStore;
    const failed = await taskStore.recordOperationalFailure(
      {
        modeId: mode.id,
        modeName: mode.name,
        botId: mode.botId,
        source: "group_scan",
        stage: "group_scan",
        error: "飞书用户 OAuth 未授权",
      },
      "2026-09-09T10:00:00.000Z",
    );
    const groupPoller = (
      harness.service as unknown as { substituteGroupPoller: LarkSubstituteGroupPoller }
    ).substituteGroupPoller;
    const runMode = vi.spyOn(groupPoller, "runMode").mockResolvedValue();

    expect(await harness.service.retrySubstituteTasks([failed.id], mode.id)).toEqual([failed.id]);
    await vi.waitFor(() => {
      expect(taskStore.get(failed.id)).toMatchObject({
        status: "completed",
        error: null,
        failureStage: null,
      });
    });
    expect(runMode).toHaveBeenCalledWith(expect.objectContaining({ id: mode.id }));
    expect(
      harness.service
        .listSubstituteTasks(mode.id)
        .filter((task) => task.messageId === failed.messageId),
    ).toHaveLength(1);
  });

  test.each([1, 2])(
    "keeps the original App binding when a private retry changes bots during markRunning #%s",
    async (changeOnCall) => {
      const h = await createHarness({ withPrivatePoller: true });
      const originalMode = await userMentionMode(h);
      const mode = await h.service.updateSubstituteMode(originalMode.id, {
        ...originalMode,
        audienceAllowlist: [
          { id: "peer", type: "user", openId: "ou_peer", name: "Peer", email: null },
        ],
      });
      const taskStore = asInternals<{ substituteTaskStore: LarkSubstituteTaskStore }>(
        h.service,
      ).substituteTaskStore;
      const task = await taskStore.enqueue(
        {
          modeId: mode.id,
          modeName: mode.name,
          botId: h.botId,
          source: "private_scan",
          chatId: "oc_private",
          chatName: "Peer",
          messageId: "om_private_retry",
          senderOpenId: "ou_peer",
          senderName: "Peer",
          content: "帮忙排查",
          scheduledAt: null,
        },
        new Date().toISOString(),
      );
      await taskStore.bindDeliveryAuthority(task.id, task.messageId, {
        appId: "cli_test",
        openId: "ou_substitute",
        chatType: "p2p",
      });
      await taskStore.markCompleted(
        task.id,
        "failed",
        new Date().toISOString(),
        "retry",
        "processing",
      );
      const markRunning = taskStore.markRunning.bind(taskStore);
      let calls = 0;
      vi.spyOn(taskStore, "markRunning").mockImplementation(async (...args) => {
        const result = await markRunning(...args);
        if (++calls === changeOnCall) {
          await h.store.configure({
            botId: h.botId,
            appId: "cli_replacement",
            appSecret: "replacement-secret",
            target: mode.target,
          });
        }
        return result;
      });
      try {
        await h.service.retrySubstituteTasks([task.id], mode.id);
        await vi.waitFor(() => {
          expect(
            vi.mocked(h.createAgent).mock.calls.length > 0 ||
              taskStore.get(task.id)?.status === "failed",
          ).toBe(true);
        });
        expect(h.createAgent).not.toHaveBeenCalled();
        expect(taskStore.get(task.id)).toMatchObject({
          status: "failed",
          error: "任务对应的飞书机器人 App ID 已变更，请使用当前配置创建新任务",
        });
      } finally {
        await h.service.stop();
      }
    },
  );

  test("requires OAuth authorization before an enabled substitute mode can be saved", async () => {
    const harness = await createHarness({
      userOAuthStatus: {
        appId: "cli_test",
        authorized: false,
        needsAuthorization: true,
        expiresAt: null,
        refreshTokenExpiresAt: null,
        openId: null,
        email: null,
        displayName: null,
        scope: null,
      },
    });

    await expect(
      harness.service.createSubstituteMode({
        name: "未授权替身",
        enabled: true,
        botId: harness.botId,
        privateScan: {
          enabled: true,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 20,
        },
        disclosure: { enabled: true, prompt: "【机器人代答】" },
        customPrompt: "仅回答工作问题",
        delaySeconds: 60,
        activeTimeRanges: [],
        allowlist: [],
        denylist: [],
        target: {
          kind: "workspace",
          provider: "aiden_codex",
          model: "gpt-5.5",
          cwd: "/repo",
          workspaceId: null,
        },
      }),
    ).rejects.toThrow("完成当前用户 OAuth 授权");
  });

  test("treats a current-bot mention as a normal request instead of substitute mode", async () => {
    const harness = await createHarness();
    await harness.store.configure({
      botId: harness.botId,
      substitute: {
        enabled: true,
        openId: "ou_substitute",
        name: "张三",
      },
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_group_substitute_bot",
      messageId: "om_substitute_bot",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Release plan",
      text: "@Paseo 1+1等于几",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.createAgent).toHaveBeenCalled();
    const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1];
    expect(prompt).not.toContain("<lark_substitute_trigger>");
  });

  test("lets the OAuth-authorized substitute user receive a question sent by another bot", async () => {
    vi.useFakeTimers();
    const harness = await createHarness({
      userOAuthStatus: {
        appId: "cli_test",
        authorized: true,
        needsAuthorization: false,
        expiresAt: "2026-09-06T12:00:00.000Z",
        refreshTokenExpiresAt: "2026-10-06T12:00:00.000Z",
        openId: "ou_yuan_changwang",
        email: "yuan@example.com",
        displayName: "袁昌旺",
        scope:
          "offline_access im:chat:read im:chat.members:write_only im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user im:message:readonly search:message",
      },
    });
    await harness.store.configure({
      botId: harness.botId,
      substitute: {
        enabled: true,
        openId: "ou_yuan_changwang",
        name: "袁昌旺",
      },
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_substitute_from_bot",
      messageId: "om_substitute_from_bot",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_substitute_from_bot",
      rootMessageId: "om_substitute_from_bot_root",
      openId: "ou_reviewer",
      unionId: null,
      senderAppId: "cli_reviewer",
      senderType: "bot",
      displayName: "Reviewer",
      topicName: "Question for 袁昌旺",
      text: "@袁昌旺 这个方案可以上线吗？",
      createTime: 1767226200000,
      mentions: [
        {
          key: "@_user_1",
          name: "袁昌旺",
          openId: "ou_yuan_changwang",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    } satisfies NormalizedLarkMessageEvent);
    await advanceSubstituteDelay(harness.service);

    expect(harness.createAgent).toHaveBeenCalled();
    const prompt = vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1] ?? "";
    expect(prompt).toContain("<lark_substitute_trigger>");
    expect(prompt).toContain('<configured_target open_id="ou_yuan_changwang" name="袁昌旺" />');

    harness.lastMessages.set("agent-created", "可以上线。");
    await harness.emitAgentState("agent-created", "running");
    await harness.emitAgentState("agent-created", "idle");

    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_substitute_from_bot_root",
      '<at user_id="ou_reviewer"></at> 【代袁昌旺回复】\n\n可以上线。',
    );
  });

  test("does not trigger a substitute reply from a message sent by the current bot", async () => {
    vi.useFakeTimers();
    const harness = await createHarness();
    await harness.store.configure({
      botId: harness.botId,
      substitute: {
        enabled: true,
        openId: "ou_substitute",
        name: "张三",
      },
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_self_substitute",
      messageId: "om_self_substitute",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_self_substitute",
      rootMessageId: "om_self_substitute_root",
      openId: "ou_bot",
      unionId: null,
      senderAppId: "cli_test",
      senderType: "bot",
      displayName: "Paseo",
      topicName: "Self reply",
      text: "@张三 请继续回答",
      createTime: 1767226200000,
      mentions: [
        {
          key: "@_user_1",
          name: "张三",
          openId: "ou_substitute",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    } satisfies NormalizedLarkMessageEvent);
    await advanceSubstituteDelay(harness.service);

    expect(harness.createAgent).not.toHaveBeenCalled();
    expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
  });

  test.each([
    { maxBotDialogueRounds: undefined, senderType: "bot" },
    { maxBotDialogueRounds: 2, senderType: "bot" },
    { maxBotDialogueRounds: undefined, senderType: "user" },
    { maxBotDialogueRounds: 2, senderType: "user" },
  ])(
    "limits substitute replies with configured cap $maxBotDialogueRounds from $senderType",
    async ({ maxBotDialogueRounds, senderType }) => {
      vi.useFakeTimers();
      const harness = await createHarness();
      await harness.store.configure({
        botId: harness.botId,
        substitute: {
          enabled: true,
          openId: "ou_substitute",
          name: "张三",
        },
      });

      if (maxBotDialogueRounds !== undefined) {
        const mode = (await harness.service.listSubstituteModes())[0]!;
        await harness.service.updateSubstituteMode(mode.id, { ...mode, maxBotDialogueRounds });
      }
      const limit = maxBotDialogueRounds ?? 10;
      for (let index = 1; index <= limit + 1; index += 1) {
        await harness.service.handleIncomingEvent(harness.botId, {
          eventId: `evt_bot_chain_${index}`,
          messageId: `om_bot_chain_${index}`,
          chatId: "oc_1",
          chatType: "group",
          threadId: "omt_bot_chain",
          rootMessageId: "om_bot_chain_root",
          openId: "ou_reviewer",
          unionId: null,
          senderAppId: senderType === "bot" ? "cli_reviewer" : null,
          senderType,
          displayName: "Reviewer",
          topicName: "Bot reply chain",
          text: `@张三 第 ${index} 次机器人请求`,
          createTime: 1767226200000 + index,
          mentions: [
            {
              key: "@_user_1",
              name: "张三",
              openId: "ou_substitute",
              userId: null,
              appId: null,
              idType: "open_id",
            },
          ],
        } satisfies NormalizedLarkMessageEvent);
        await advanceSubstituteDelay(harness.service);
      }

      expect(harness.agentManager.streamAgent).toHaveBeenCalledTimes(limit);
      expect(
        harness.service
          .listSubstituteTasks()
          .find((task) => task.messageId === `om_bot_chain_${limit + 1}`),
      ).toMatchObject({ status: "skipped" });
    },
  );

  test("does not answer a bot-authored substitute result that mentions the current bot", async () => {
    const harness = await createHarness();

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_substitute_result",
      messageId: "om_substitute_result",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_substitute_result",
      rootMessageId: "om_substitute_result_root",
      openId: "ou_other_bot",
      unionId: null,
      senderType: "bot",
      displayName: "Substitute bot",
      topicName: "Substitute result",
      text: "【代袁昌旺回复】2。",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.createAgent).not.toHaveBeenCalled();
    expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
  });

  test("relays a local bot question to the bot configured as that user's substitute", async () => {
    vi.useFakeTimers();
    const harness = await createHarness({
      userOAuthStatuses: {
        cli_substitute: {
          appId: "cli_substitute",
          authorized: true,
          needsAuthorization: false,
          expiresAt: "2026-09-06T12:00:00.000Z",
          refreshTokenExpiresAt: "2026-10-06T12:00:00.000Z",
          openId: "ou_yuan_as_seen_by_substitute",
          email: "yuan@example.com",
          displayName: "袁昌旺",
          scope:
            "offline_access im:chat:read im:chat.members:write_only im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user im:message:readonly search:message",
        },
      },
    });
    const sourcePairing = await harness.store.upsertPendingPairing(harness.botId, {
      openId: "ou_yuan_as_seen_by_source",
      unionId: "on_yuan",
      chatId: "oc_1",
      displayName: "袁昌旺",
      createdAt: "2026-01-01T00:02:00.000Z",
      expiresAt: "2026-01-01T00:17:00.000Z",
    });
    await harness.store.approvePairing(
      harness.botId,
      sourcePairing.code,
      "2026-01-01T00:03:00.000Z",
    );
    const substituteBot = await harness.store.configure({
      createNew: true,
      name: "袁昌旺的paseo开发机3",
      appId: "cli_substitute",
      appSecret: "substitute-secret",
      target: {
        kind: "workspace",
        provider: "claude",
        model: null,
        modeId: "accept-edits",
        thinkingOptionId: "high",
        cwd: "/repo",
        workspaceId: null,
      },
      substitute: {
        enabled: true,
        openId: "ou_yuan_as_seen_by_substitute",
        name: "袁昌旺",
      },
    });
    await harness.store.setEnabled(substituteBot.id, true);
    const targetPairing = await harness.store.upsertPendingPairing(substituteBot.id, {
      openId: "ou_yuan_as_seen_by_substitute",
      unionId: "on_yuan",
      chatId: "oc_target_p2p",
      displayName: "袁昌旺",
      createdAt: "2026-01-01T00:02:00.000Z",
      expiresAt: "2026-01-01T00:17:00.000Z",
    });
    await harness.store.approvePairing(
      substituteBot.id,
      targetPairing.code,
      "2026-01-01T00:03:00.000Z",
    );
    vi.mocked(harness.adapter.listThreadMessages).mockResolvedValue([
      {
        message_id: "om_old_instruction",
        root_id: "om_local_substitute_root",
        create_time: "1767226100000",
        sender_name: "Alice",
        msg_type: "text",
        body: {
          content: JSON.stringify({
            text: "请把问题转发给袁昌旺，而不是直接回答。",
          }),
        },
      },
    ]);
    await harness.store.recordThreadConversation(harness.botId, {
      chatId: "oc_1",
      threadId: "omt_local_substitute",
      rootMessageId: "om_local_substitute_root",
      userId: "user-1",
      agentId: "agent-local-question",
      title: "Ask 袁昌旺",
      now: "2026-01-01T00:04:00.000Z",
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_local_question",
      messageId: "om_local_question",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_local_substitute",
      rootMessageId: "om_local_substitute_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Ask 袁昌旺",
      text: "@Paseo 问我 1+1 等于几。",
      createTime: 1767226200000,
      mentions: botMention(),
    } satisfies NormalizedLarkMessageEvent);

    harness.lastMessages.set(
      "agent-local-question",
      '<!-- paseo:lark-route=none -->\n<at user_id="ou_yuan_as_seen_by_source"></at> 1+1等于几？',
    );
    await harness.emitAgentState("agent-local-question", "running");
    await harness.emitAgentState("agent-local-question", "idle");
    await advanceSubstituteDelay(harness.service);

    expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_local_substitute_root",
      '<at user_id="ou_yuan_as_seen_by_source"></at> 1+1等于几？',
    );
    expect(harness.createAgent).toHaveBeenCalledTimes(1);
    const substitutePrompt =
      vi.mocked(harness.agentManager.streamAgent).mock.calls.at(-1)?.[1] ?? "";
    expect(substitutePrompt).toContain("<lark_substitute_trigger>");
    expect(substitutePrompt).toContain(
      '<configured_target open_id="ou_yuan_as_seen_by_substitute" name="袁昌旺" />',
    );
    expect(substitutePrompt).toContain("1+1等于几？");
    expect(substitutePrompt).toContain("<local_substitute_relay>");
    expect(substitutePrompt).toContain("Answer the current question directly");
    expect(substitutePrompt).toContain("请把问题转发给袁昌旺，而不是直接回答。");
    expect(harness.adapter.listThreadMessages).toHaveBeenLastCalledWith(
      expect.objectContaining({ appId: "cli_test" }),
      "omt_local_substitute",
      { pageSize: 100, sortType: "ByCreateTimeDesc" },
    );
    expect(harness.service.getCurrentLarkInvocationContext("agent-created")).toMatchObject({
      receivingBotId: substituteBot.id,
      receivingAppId: "cli_substitute",
      historyBotId: harness.botId,
      historyAppId: "cli_test",
      threadId: "omt_local_substitute",
      rootMessageId: "om_local_substitute_root",
    });

    harness.lastMessages.set("agent-created", "<!-- paseo:lark-route=user -->\n代袁昌旺回复：2。");
    await harness.emitAgentState("agent-created", "running");
    await harness.emitAgentState("agent-created", "idle");

    expect(harness.adapter.replyInThread).toHaveBeenLastCalledWith(
      expect.anything(),
      "om_local_substitute_root",
      '<at user_id="ou_bot"></at> 【代袁昌旺回复】\n\n2。',
    );
  });

  test.each(["matching", "legacy", "other-bot", "other-app"] as const)(
    "preserves substitute disclosure and only reuses a %s topic binding",
    async (binding) => {
      vi.useFakeTimers();
      const harness = await createHarness();
      await harness.store.configure({
        botId: harness.botId,
        substitute: {
          enabled: true,
          openId: "ou_substitute",
          name: "袁昌旺",
        },
      });
      await harness.store.recordThreadConversation(harness.botId, {
        chatId: "oc_1",
        threadId: "omt_existing_substitute",
        rootMessageId: "om_existing_root",
        userId: "user-1",
        agentId: "agent-existing-substitute",
        title: "Existing substitute topic",
        now: "2026-01-01T00:02:00.000Z",
      });
      const existingAgent = makeAgent("agent-existing-substitute", "idle");
      existingAgent.labels =
        binding === "legacy"
          ? {}
          : {
              "lark.botId": binding === "other-bot" ? "other-bot" : harness.botId,
              "paseo.lark.botId": binding === "other-bot" ? "other-bot" : harness.botId,
              "paseo.lark.appId": binding === "other-app" ? "cli_other" : "cli_test",
            };
      harness.agents.set(existingAgent.id, existingAgent);

      await harness.service.handleIncomingEvent(harness.botId, {
        eventId: "evt_existing_substitute",
        messageId: "om_existing_child",
        chatId: "oc_1",
        chatType: "group",
        threadId: "omt_existing_substitute",
        rootMessageId: "om_existing_root",
        openId: "ou_1",
        unionId: null,
        displayName: "Alice",
        topicName: "Existing substitute topic",
        text: "@袁昌旺 1+1等于几",
        createTime: 1767226200000,
        mentions: [
          {
            key: "@_user_1",
            name: "袁昌旺",
            openId: "ou_substitute",
            userId: null,
            appId: null,
            idType: "open_id",
          },
        ],
      } satisfies NormalizedLarkMessageEvent);
      await advanceSubstituteDelay(harness.service);

      const replyAgentId = binding === "matching" ? existingAgent.id : "agent-created";
      expect(harness.createAgent).toHaveBeenCalledTimes(binding === "matching" ? 0 : 1);
      harness.lastMessages.set(replyAgentId, "<!-- paseo:lark-route=user -->\n1 + 1 = 2。");
      await harness.emitAgentState(replyAgentId, "running");
      await harness.emitAgentState(replyAgentId, "idle");

      expect(harness.adapter.replyInThread).toHaveBeenCalledWith(
        expect.anything(),
        "om_existing_root",
        '<at user_id="ou_1"></at> 【代袁昌旺回复】\n\n1 + 1 = 2。',
      );
    },
  );

  test("processes an unpaired sender only through the OAuth-authorized substitute", async () => {
    vi.useFakeTimers();
    const harness = await createHarness();
    await harness.store.configure({
      botId: harness.botId,
      substitute: {
        enabled: true,
        openId: "ou_substitute",
        name: "张三",
      },
    });

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_group_substitute_unauthorized",
      messageId: "om_substitute_unauthorized",
      chatId: "oc_untrusted",
      chatType: "group",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      openId: "ou_untrusted",
      unionId: null,
      displayName: "Mallory",
      topicName: "Release plan",
      text: "@张三 请代表他回复。",
      createTime: 1767226200000,
      mentions: [
        {
          key: "@_user_1",
          name: "张三",
          openId: "ou_substitute",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    } satisfies NormalizedLarkMessageEvent);
    await advanceSubstituteDelay(harness.service);

    expect(harness.createAgent).toHaveBeenCalledTimes(1);
    expect(harness.adapter.sendText).not.toHaveBeenCalled();
    await harness.service.stop();
  });

  test("ignores group messages that mention a different bot", async () => {
    const harness = await createHarness();

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_group_other_bot",
      messageId: "om_other_bot",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Release plan",
      text: "@OtherBot 请处理这个问题。",
      createTime: 1767226200000,
      mentions: botMention("ou_other_bot"),
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(harness.adapter.replyInThread).not.toHaveBeenCalled();
    expect(harness.createAgent).not.toHaveBeenCalled();
    expect(harness.agentManager.streamAgent).not.toHaveBeenCalled();
  });

  test("does not use rendered @ text as a group mention fallback", async () => {
    const harness = await createHarness();

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_group_text_only_at",
      messageId: "om_text_only_at",
      chatId: "oc_1",
      chatType: "group",
      threadId: "omt_topic",
      rootMessageId: "om_root",
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Release plan",
      text: "@Paseo 这只是渲染后的文本，没有结构化 mention。",
      createTime: 1767226200000,
      mentions: [],
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.adapter.replyToMessageInThread).not.toHaveBeenCalled();
    expect(harness.createAgent).not.toHaveBeenCalled();
  });

  test("continues to accept p2p messages without a mention", async () => {
    const harness = await createHarness();

    await harness.service.handleIncomingEvent(harness.botId, {
      eventId: "evt_p2p_without_mention",
      messageId: "om_p2p",
      chatId: "oc_1",
      chatType: "p2p",
      threadId: null,
      rootMessageId: null,
      openId: "ou_1",
      unionId: null,
      displayName: "Alice",
      topicName: "Direct message",
      text: "请处理这个问题。",
      createTime: 1767226200000,
      mentions: [],
    } satisfies NormalizedLarkMessageEvent);

    expect(harness.adapter.replyToMessageInThread).toHaveBeenCalledWith(
      expect.anything(),
      "om_p2p",
      "收到消息，处理中",
    );
    expect(harness.createAgent).toHaveBeenCalled();
  });
  test("scheduled personal notifications mention selected group members once and keep private plain", async () => {
    const h = await createHarness();
    const sendText = vi.fn(async () => ({ messageId: "123456" }));
    vi.spyOn(h.service.userIdentity.runtime, "requireConnection").mockReturnValue({
      client: { sendText },
    } as never);
    await expect(
      h.service.sendScheduledText({
        identity: { type: "user", accountId: "personal" },
        chatId: "880",
        chatType: "group",
        mentions: [
          { id: "42", name: "张三" },
          { id: "43", name: "李四" },
        ],
        text: "巡检完成",
        requestId: "run-1",
      }),
    ).resolves.toEqual({ messageId: "123456" });
    expect(sendText).toHaveBeenCalledWith({
      chatId: "880",
      text: "@张三 @李四 巡检完成",
      mentions: [
        { userId: "42", content: "张三", offset: 0 },
        { userId: "43", content: "李四", offset: 4 },
      ],
      requestId: "run-1",
    });
    await h.service.sendScheduledText({
      identity: { type: "user", accountId: "personal" },
      chatId: "990",
      chatType: "private",
      text: "仅私聊",
      requestId: "run-2",
    });
    expect(sendText).toHaveBeenLastCalledWith({
      chatId: "990",
      text: "仅私聊",
      requestId: "run-2",
    });
    await expect(
      h.service.sendScheduledText({
        identity: { type: "user", accountId: "personal" },
        chatId: "990",
        chatType: "private",
        mentions: [{ id: "42", name: "张三" }],
        text: "错误",
        requestId: "run-3",
      }),
    ).rejects.toThrow("私聊通知不能 @ 用户");
  });

  test("scheduled bot notifications support private open_id and one group message with mentions", async () => {
    const h = await createHarness();
    const transport = enableTransport(h);
    await h.service.sendScheduledText({
      identity: { type: "bot", botId: h.botId },
      chatId: "ou_private",
      chatType: "private",
      text: "私聊结果",
      requestId: "run-private",
    });
    const privateInput = transport.sent.at(-1)!;
    expect(privateInput).toMatchObject({
      chatId: "ou_private",
      receiveIdType: "open_id",
      msgType: "text",
      uuid: "run-private",
    });
    expect(JSON.parse(privateInput.content)).toEqual({ text: "私聊结果" });
    await h.service.sendScheduledNotification({
      identity: { type: "bot", botId: h.botId },
      chatId: "oc_sched",
      chatType: "group",
      mentions: [
        { id: "ou_1", name: "Alice" },
        { id: "ou_2", name: "Bob" },
      ],
      text: "群结果",
      requestId: "run-group",
      answerEvaluationEnabled: false,
    });
    const groupInput = transport.sent.at(-1)!;
    expect(groupInput).toMatchObject({
      chatId: "oc_sched",
      msgType: "text",
      uuid: "run-group",
    });
    expect(JSON.parse(groupInput.content)).toEqual({
      text: '<at user_id="ou_1">Alice</at> <at user_id="ou_2">Bob</at> 群结果',
    });
  });

  test("scheduled notifications carry frozen card policy and callbacks stay run-scoped", async () => {
    const h = await createHarness({ withVoice: true });
    const transport = enableTransport(h);
    await h.service.start();
    try {
      const appId = h.store.getBot(h.botId)!.config.appId!;
      const actions = [
        { id: "ok", type: "rating" as const, rating: "positive" as const, label: "满意" },
        { id: "docs", type: "link" as const, label: "查看文档", url: "https://example.com/docs" },
      ];
      const first = await h.service.sendScheduledNotification({
        identity: { type: "bot", botId: h.botId },
        chatId: "oc_sched",
        text: "巡检完成",
        requestId: "run-1",
        scheduleId: "schedule-1",
        runId: "run-1",
        agentId: "agent-1",
        answerEvaluationEnabled: true,
        answerCardActions: actions,
      });
      expect(first.messageId).toMatch(/^om-card-/);
      const firstInput = transport.sent.at(-1)!;
      expect(firstInput).toMatchObject({
        chatId: "oc_sched",
        msgType: "interactive",
        uuid: "run-1",
      });
      const content = firstInput.content;
      expect(content).toContain("巡检完成");
      expect(content).toContain("[查看文档](https://example.com/docs)");
      expect(content).not.toContain("生成朗读摘要");
      const nonce = /"nonce":"([^"]+)"/u.exec(content)![1];
      expect(
        await transport.cards().onCardAction({
          appId,
          chatId: "oc_sched",
          userOpenId: "ou_group_member",
          messageId: first.messageId,
          value: {
            kind: "paseo_answer",
            nonce,
            carrierId: "schedule:schedule-1:run-1",
            rating: "positive",
          },
          formValue: {},
        }),
      ).toMatchObject({ toast: { type: "success" } });
      const second = await h.service.sendScheduledNotification({
        identity: { type: "bot", botId: h.botId },
        chatId: "oc_sched",
        text: "普通通知",
        requestId: "run-2",
        scheduleId: "schedule-1",
        runId: "run-2",
        agentId: null,
        answerEvaluationEnabled: true,
        answerCardActions: [],
      });
      expect(second.messageId).toMatch(/^om-card-/);
      expect(transport.sent.at(-1)).toMatchObject({
        chatId: "oc_sched",
        msgType: "text",
        uuid: "run-2",
      });
      // 未配置卡片字段时继承发送机器人的评价和按钮；显式关闭则退回文本。
      await h.store.configure({
        botId: h.botId,
        answerEvaluationEnabled: true,
        answerCardActions: actions,
      });
      const inherited = await h.service.sendScheduledNotification({
        identity: { type: "bot", botId: h.botId },
        chatId: "oc_sched",
        text: "继承机器人卡片",
        requestId: "run-3",
        scheduleId: "schedule-1",
        runId: "run-3",
        agentId: "agent-1",
      });
      expect(inherited.messageId).toMatch(/^om-card-/);
      expect(transport.sent.at(-1)).toMatchObject({
        chatId: "oc_sched",
        msgType: "interactive",
        uuid: "run-3",
      });
      const disabled = await h.service.sendScheduledNotification({
        identity: { type: "bot", botId: h.botId },
        chatId: "oc_sched",
        text: "关闭卡片",
        requestId: "run-4",
        scheduleId: "schedule-1",
        runId: "run-4",
        agentId: "agent-1",
        answerEvaluationEnabled: false,
      });
      expect(disabled.messageId).toMatch(/^om-card-/);
      expect(transport.sent.at(-1)).toMatchObject({
        chatId: "oc_sched",
        msgType: "text",
        uuid: "run-4",
      });
    } finally {
      await h.service.stop();
    }
  });

  test("background workbench tasks recreate a deleted Project with the original id", async () => {
    const projectId = "prj_0123456789abcdef";
    const ensureBackgroundTaskProject = vi.fn(
      async ({ projectId: id, displayName }: { projectId: string; displayName?: string }) => ({
        projectId: id,
        rootPath: null,
        kind: "non_git" as const,
        displayName: displayName ?? "飞书工作台",
        projectKey: null,
        customName: null,
        customIconRevision: null,
        parentProjectId: null,
        createdAt: "2026-12-21T00:00:00.000Z",
        updatedAt: "2026-12-21T00:00:00.000Z",
        archivedAt: null,
      }),
    );
    const getCommandProvider = vi.fn(async () => ({
      enabled: true,
      status: "ready",
      defaultModeId: "default",
      models: [{ id: "explicit-model" }],
    }));
    const validateCommandAgent = vi.fn(async () => []);
    const h = await createHarness({
      commandHost: {
        getCommandProject: vi.fn(async () => null) as never,
        ensureBackgroundTaskProject,
        getCommandProvider: getCommandProvider as never,
        validateCommandAgent: validateCommandAgent as never,
      },
    });
    const workbenchTarget = asInternals<{
      workbenchTarget(input: {
        projectId: string;
        provider: string;
        model: string;
        background?: boolean;
      }): Promise<{ cwd: string; projectId?: string }>;
    }>(h.service).workbenchTarget.bind(h.service);

    const target = await workbenchTarget({
      projectId,
      provider: "claude",
      model: "explicit-model",
      background: true,
    });

    expect(ensureBackgroundTaskProject).toHaveBeenCalledWith({
      projectId,
      displayName: "飞书工作台",
    });
    expect(target).toMatchObject({
      cwd: resolveManagedProjectStorageRoot(paseoHome, projectId),
      projectId,
    });

    await expect(
      workbenchTarget({ projectId, provider: "claude", model: "explicit-model" }),
    ).rejects.toThrow("工作台 Project 已删除、归档或不可用。");
    expect(ensureBackgroundTaskProject).toHaveBeenCalledTimes(1);
    await h.service.stop();
  });

  test("background workbench tasks keep archived Projects unavailable", async () => {
    const projectId = "prj_abcdef0123456789";
    const ensureBackgroundTaskProject = vi.fn(async () => null);
    const h = await createHarness({
      commandHost: {
        getCommandProject: vi.fn(async () => ({
          projectId,
          rootPath: null,
          kind: "non_git" as const,
          displayName: "飞书工作台",
          projectKey: null,
          customName: null,
          customIconRevision: null,
          parentProjectId: null,
          createdAt: "2026-12-21T00:00:00.000Z",
          updatedAt: "2026-12-21T00:00:00.000Z",
          archivedAt: "2026-12-21T01:00:00.000Z",
        })) as never,
        ensureBackgroundTaskProject,
        getCommandProvider: vi.fn() as never,
        validateCommandAgent: vi.fn() as never,
      },
    });
    const workbenchTarget = asInternals<{
      workbenchTarget(input: {
        projectId: string;
        provider: string;
        model: string;
        background?: boolean;
      }): Promise<unknown>;
    }>(h.service).workbenchTarget.bind(h.service);

    await expect(
      workbenchTarget({
        projectId,
        provider: "claude",
        model: "explicit-model",
        background: true,
      }),
    ).rejects.toThrow("工作台 Project 已删除、归档或不可用。");
    expect(ensureBackgroundTaskProject).not.toHaveBeenCalled();
    await h.service.stop();
  });
});
