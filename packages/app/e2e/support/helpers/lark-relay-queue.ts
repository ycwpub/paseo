import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pino from "pino";
import type { LarkUserOAuthStatus, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type {
  AgentManager,
  AgentManagerEvent,
  ManagedAgent,
} from "../../../../server/dist/server/server/agent/agent-manager";
import type { AgentStorage } from "../../../../server/dist/server/server/agent/agent-storage";
import type { BoundCreateAgentCommand } from "../../../../server/dist/server/server/agent/create-agent/create";
import type { LarkChannelClientAdapter } from "../../../../server/dist/server/server/channels/lark/lark-client-adapter";
import type { NormalizedLarkMessageEvent } from "../../../../server/dist/server/server/channels/lark/lark-message-format";
import type { LarkChannelSessionRequest } from "../../../../server/dist/server/server/channels/lark/lark-channel-session";
import type { LarkUserOAuthService } from "../../../../server/dist/server/server/channels/lark/lark-user-oauth-service";
import type { AgentMessageDelivery } from "../../../../server/dist/server/server/agent/agent-messages/delivery";

// Exercise the shipped service and session router. Only the provider and Lark API
// boundaries are doubles; the full app connects to the normal isolated daemon.
export async function createLarkRelayQueueHarness(agentId: string) {
  const serverRoot = path.resolve(__dirname, "../../../../server/dist/server/server");
  const [
    { LarkChannelService },
    { LarkChannelStore },
    { LarkChannelSession },
    { AssistantStore },
    { TeamStore },
  ] = await Promise.all([
    import(
      pathToFileURL(path.join(serverRoot, "channels/lark/lark-channel-service.js")).href
    ) as Promise<
      typeof import("../../../../server/dist/server/server/channels/lark/lark-channel-service")
    >,
    import(
      pathToFileURL(path.join(serverRoot, "channels/lark/lark-channel-store.js")).href
    ) as Promise<
      typeof import("../../../../server/dist/server/server/channels/lark/lark-channel-store")
    >,
    import(
      pathToFileURL(path.join(serverRoot, "channels/lark/lark-channel-session.js")).href
    ) as Promise<
      typeof import("../../../../server/dist/server/server/channels/lark/lark-channel-session")
    >,
    import(pathToFileURL(path.join(serverRoot, "assistants/assistant-store.js")).href) as Promise<
      typeof import("../../../../server/dist/server/server/assistants/assistant-store")
    >,
    import(pathToFileURL(path.join(serverRoot, "team/team-store.js")).href) as Promise<
      typeof import("../../../../server/dist/server/server/team/team-store")
    >,
  ]);
  const home = await mkdtemp(path.join(tmpdir(), "paseo-lark-queue-browser-"));
  const logger = pino({ level: "silent" });
  const store = await LarkChannelStore.open({ paseoHome: home, logger });
  const assistantStore = await AssistantStore.open({ paseoHome: home, logger });
  const teamStore = await TeamStore.open({ paseoHome: home, logger, assistantStore });
  const bot = await store.configure({
    appId: "cli_queue_fixture",
    appSecret: "fixture-secret",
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
    openId: "ou_queue_user",
    unionId: null,
    chatId: "oc_queue",
    displayName: "Queue user",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const user = await store.approvePairing(bot.id, pairing.code, new Date().toISOString());
  if (!user) throw new Error("Queue fixture pairing was not approved");
  await store.recordThreadConversation(bot.id, {
    chatId: "oc_queue",
    threadId: "omt_queue",
    rootMessageId: "om_queue_root",
    agentId,
    userId: user.id,
    title: "Queue",
    now: new Date().toISOString(),
  });
  const agent = {
    id: agentId,
    lifecycle: "idle",
    provider: "claude",
    cwd: home,
    config: { provider: "claude", cwd: home },
    activeForegroundTurnId: null,
    waitState: null,
    pendingPermissions: new Set(),
  } as unknown as ManagedAgent;
  let busy = false;
  let emit = (_message: SessionOutboundMessage): void => {};
  const subscribers = new Set<(event: AgentManagerEvent) => void>();
  const prompts: Array<{ text: string; behavior: "start" | "steer"; sourceMessageId?: string }> =
    [];
  const replies: string[] = [];
  const manager = {
    subscribe: (callback: (event: AgentManagerEvent) => void) => {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
    getAgent: () => agent,
    getLastAssistantMessage: async () => (busy ? null : "Queue fixture answer"),
    getPendingPermissions: () => [],
    hasInFlightRun: () => busy,
    tryRunOutOfBand: () => false,
    streamAgent: (
      _id: string,
      text: string,
      options?: { invocationAttribution?: { messageId: string } },
    ) => {
      return (async function* () {
        busy = true;
        agent.lifecycle = "running";
        const turnId = `turn-${prompts.length}`;
        agent.activeForegroundTurnId = turnId;
        prompts.push({
          text,
          behavior: "start",
          sourceMessageId: options?.invocationAttribution?.messageId,
        });
        const event = { type: "turn_started", provider: "claude", turnId } as const;
        for (const subscriber of subscribers) {
          subscriber({ type: "agent_stream", agentId, event });
          subscriber({ type: "agent_state", agent: { ...agent } });
        }
        yield event;
      })();
    },
    steerOrReplaceActiveTurn: async (
      _id: string,
      text: string,
      options?: { invocationAttribution?: { messageId: string } },
    ) => {
      prompts.push({
        text,
        behavior: "steer",
        sourceMessageId: options?.invocationAttribution?.messageId,
      });
      return { status: "steered" };
    },
  } as unknown as AgentManager;
  const oauthStatus: LarkUserOAuthStatus = {
    appId: "cli_queue_fixture",
    authorized: true,
    needsAuthorization: false,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    refreshTokenExpiresAt: null,
    openId: "ou_queue_user",
    email: null,
    displayName: "Queue user",
    scope: null,
  };
  const agentMessages: Pick<AgentMessageDelivery, "sendDirect"> = {
    async sendDirect(direct, send) {
      return send({
        prompt: direct.prompt,
        uploadedImages: direct.uploadedImages ?? [],
        messageId: direct.messageId,
        sessionMode: direct.sessionMode,
        unarchive: direct.unarchive !== false,
      });
    },
  };
  const service = await LarkChannelService.open({
    paseoHome: home,
    store,
    logger,
    agentManager: manager,
    agentMessages,
    agentStorage: { get: async () => null } as unknown as AgentStorage,
    createAgent: (() => {
      throw new Error("Unexpected Agent creation");
    }) as unknown as BoundCreateAgentCommand,
    assistantStore,
    teamStore,
    userOAuthService: {
      getStatus: () => oauthStatus,
      verifyAuthorization: async () => oauthStatus,
    } as unknown as LarkUserOAuthService,
    host: {
      emitStatusChanged: (status) =>
        emit({ type: "channel.lark.status_changed", payload: { status } }),
    },
    adapter: {
      testConnection: async () => ({ appId: "cli_queue_fixture", openId: "ou_queue_bot" }),
      listChatBots: async () => [],
      listThreadMessages: async () => [],
      getMessage: async (_config: unknown, id: string) => ({
        message_id: id,
        chat_id: "oc_queue",
        sender_name: "Queue user",
        body: { content: JSON.stringify({ text: "Queue history" }) },
      }),
      sendMessage: async (_config: unknown, input: { replyMessageId: string }) => {
        replies.push(input.replyMessageId);
        return { messageId: `${input.replyMessageId}_reply`, threadId: "omt_queue" };
      },
    } as unknown as LarkChannelClientAdapter,
  });
  const session = new LarkChannelSession({
    service,
    logger,
    host: { emit: (message) => emit(message) },
  });
  return {
    botId: bot.id,
    prompts,
    replies,
    setEmitter(next: typeof emit) {
      emit = next;
    },
    status: () => service.getStatus(),
    currentSourceMessageId: () => service.getCurrentLarkInvocationContext(agentId)?.messageId,
    request: (message: LarkChannelSessionRequest) => session.handleRequest(message),
    async enqueue(messageId: string, text: string) {
      const event: NormalizedLarkMessageEvent = {
        eventId: `event_${messageId}`,
        messageId,
        chatId: "oc_queue",
        chatType: "group",
        threadId: "omt_queue",
        rootMessageId: "om_queue_root",
        parentMessageId: null,
        quotedMessageId: null,
        openId: "ou_queue_user",
        unionId: null,
        displayName: "Queue user",
        topicName: text,
        text,
        createTime: Date.now(),
        mentions: [
          {
            key: "@_user_1",
            name: "Bot",
            openId: "ou_queue_bot",
            userId: null,
            appId: null,
            idType: "open_id",
          },
        ],
      };
      await service.handleIncomingEvent(bot.id, event);
    },
    async finish() {
      await service["handleAgentManagerEvent"]({
        type: "agent_state",
        agent: { ...agent, lifecycle: "running" },
      });
      busy = false;
      agent.lifecycle = "idle";
      await service["handleAgentManagerEvent"]({ type: "agent_state", agent: { ...agent } });
    },
    async close() {
      await service.stop();
      await rm(home, { recursive: true, force: true });
    },
  };
}
