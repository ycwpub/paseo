import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { AgentManager } from "../../agent/agent-manager.js";
import { AgentStorage } from "../../agent/agent-storage.js";
import {
  createAgentMessageDelivery,
  createMemoryAgentMessageQueueStore,
} from "../../agent/agent-messages/index.js";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import { AssistantStore } from "../../assistants/assistant-store.js";
import { TeamStore } from "../../team/team-store.js";
import { createTestAgentClient } from "../../test-utils/fake-agent-client.js";
import { createPersistedProjectRecord } from "../../workspace-registry.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type {
  LarkCardAction,
  LarkCardEventHandlers,
  LarkSendMessageInput,
} from "./lark-transport-types.js";

export async function commandQualityFixture(
  options: {
    send?: (input: LarkSendMessageInput) => Promise<void>;
    client?: Parameters<typeof createTestAgentClient>[1];
    userClient?: ConstructorParameters<typeof LarkChannelService>[0]["userClient"];
    history?: NonNullable<
      ConstructorParameters<typeof LarkChannelService>[0]["host"]["createCommandHistoryTransport"]
    >;
    resolveTts?: ConstructorParameters<typeof LarkChannelService>[0]["resolveTts"];
    resolveVoicePreparation?: ConstructorParameters<
      typeof LarkChannelService
    >[0]["resolveVoicePreparation"];
    uploadFile?: LarkChannelClientAdapter["uploadFile"];
  } = {},
) {
  const home = await mkdtemp(path.join(tmpdir(), "command-quality-"));
  const logger = pino({ level: "silent" });
  const store = await LarkChannelStore.open({ paseoHome: home, logger });
  const bot = await store.configure({
    appId: "cli_quality",
    appSecret: "secret",
    domain: "feishu",
  });
  await store.setEnabled(bot.id, true);
  const pairing = await store.upsertPendingPairing(bot.id, {
    openId: "ou_1",
    unionId: null,
    chatId: "oc_1",
    displayName: "Self",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  await store.approvePairing(bot.id, pairing.code, new Date().toISOString());
  const sends: LarkSendMessageInput[] = [];
  const successfulSends: LarkSendMessageInput[] = [];
  const deleted: string[] = [];
  let cardHandlers: LarkCardEventHandlers | undefined;
  const adapter: LarkChannelClientAdapter = {
    testConnection: async () => ({ appId: "cli_quality", openId: "ou_bot" }),
    startEvents: async (_config, _handler, handlers) => {
      cardHandlers = handlers;
      return { close: () => {} };
    },
    sendText: async () => {},
    replyToMessageInThread: async () => ({ messageId: "fallback", threadId: null }),
    replyInThread: async () => ({ messageId: "fallback", threadId: null }),
    listChatBots: async () => [],
    getMessage: async () => null,
    listThreadMessages: async () => [],
    sendMessage: async (_config, input) => {
      sends.push(input);
      const id = `sent-${sends.length}`;
      await options.send?.(input);
      successfulSends.push(input);
      return { messageId: id, threadId: null };
    },
    deleteMessage: async (_config, id) => {
      deleted.push(id);
    },
    uploadFile: options.uploadFile,
  };
  const storage = new AgentStorage(path.join(home, "agents"), logger);
  const manager = new AgentManager({
    clients: { claude: createTestAgentClient("claude", options.client) },
    registry: storage,
    logger,
  });
  const created: string[] = [];
  const createAgent: BoundCreateAgentCommand = async (input) => {
    if (input.kind !== "mcp") throw new Error("Expected MCP creation");
    const agent = await manager.createAgent(
      { ...input.config, provider: input.provider, cwd: input.cwd! },
      undefined,
      {
        labels: input.labels,
        background: input.background,
        workspaceId: input.workspaceId ?? "workspace",
      },
    );
    created.push(agent.id);
    return {
      snapshot: agent,
      liveSnapshot: agent,
      initialPromptStarted: false,
      initialPromptError: null,
    };
  };
  const assistantStore = await AssistantStore.open({ paseoHome: home, logger });
  const service = new LarkChannelService({
    paseoHome: home,
    store,
    adapter,
    agentManager: manager,
    agentStorage: storage,
    createAgent,
    agentMessages: createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      isRunning: (id) => manager.hasInFlightRun(id),
      dispatch: async () => {
        throw new Error("Unexpected queued agent message");
      },
      onError: (error) => {
        throw error;
      },
    }),
    assistantStore,
    teamStore: await TeamStore.open({ paseoHome: home, logger, assistantStore }),
    logger,
    answersPath: path.join(home, "answers.json"),
    voiceSummariesPath: path.join(home, "voice.json"),
    userClient: options.userClient,
    resolveTts: options.resolveTts,
    resolveVoicePreparation: options.resolveVoicePreparation,
    host: {
      createCommandHistoryTransport:
        options.history ??
        (() => ({
          list: async () => ({ items: [], nextToken: null }),
          get: async () => null,
          resource: async () => {
            throw new Error("No history attachments in fixture");
          },
        })),
      emitStatusChanged: () => {},
      getCommandProject: async () =>
        createPersistedProjectRecord({
          projectId: "project",
          rootPath: home,
          kind: "non_git",
          displayName: "Quality",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }),
      validateCommandAgent: async () => [],
    },
  });
  await service.start();
  return {
    home,
    botId: bot.id,
    service,
    store,
    manager,
    sends,
    successfulSends,
    deleted,
    created,
    cardAction: (action: LarkCardAction) => {
      if (!cardHandlers) throw new Error("Card handlers not registered");
      return cardHandlers.onCardAction(action);
    },
    create: (prompt: string) =>
      service.commandTasks.create({
        botId: bot.id,
        command: "quality",
        name: "Quality",
        description: "",
        prompt,
        enabled: true,
        target: {
          kind: "workspace",
          cwd: home,
          projectId: "project",
          workspaceId: null,
          provider: "claude",
          model: "sonnet",
          modeId: "default",
          thinkingOptionId: "high",
        },
        answerEvaluationEnabled: true,
        voiceMessageEnabled: true,
      }),
    incoming: (messageId = "source", request = "request"): NormalizedLarkMessageEvent => ({
      eventId: messageId,
      messageId,
      chatId: "oc_1",
      openId: "ou_1",
      unionId: null,
      displayName: "Self",
      topicName: "",
      text: `/quality ${request}`,
      threadId: null,
      rootMessageId: null,
      createTime: Date.now(),
      chatType: "group",
      mentions: [
        {
          key: "@bot",
          name: "Bot",
          openId: "ou_bot",
          appId: "cli_quality",
          userId: null,
          idType: "open_id",
        },
      ],
    }),
    close: async () => {
      try {
        await service.stop();
      } finally {
        await Promise.all(created.map((id) => manager.closeAgent(id)));
        await manager.flush();
        await rm(home, { recursive: true, force: true });
      }
    },
  };
}
