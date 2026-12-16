import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import type { AgentManager, ManagedAgent } from "../../agent/agent-manager.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkInvocationContext } from "./lark-invocation-context.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelTransport } from "./lark-channel-transport.js";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("duplicate relay completion cannot cancel or revoke the in-flight answer card", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "lark-final-race-"));
  const storageStarted = gate();
  const storageReady = gate();
  const duplicateStorageReady = gate();
  const sendStarted = gate();
  const sendReady = gate();
  const logger = pino({ level: "silent" });
  const warn = vi.spyOn(logger, "warn");
  const config = { appId: "app", appSecret: "secret", enabled: true } as StoredLarkChannelConfig;
  const context: LarkInvocationContext = {
    invocationId: "invocation",
    agentId: "agent",
    receivingBotId: "bot",
    receivingAppId: "app",
    historyBotId: "bot",
    historyAppId: "app",
    userId: "user",
    userOpenId: "ou-user",
    chatId: "chat",
    threadId: "thread",
    rootMessageId: "root",
    messageId: "source",
    quotedMessageId: null,
    beforeTime: null,
    expiresAt: Date.now() + 60_000,
  };
  const adapter = {
    startEvents: vi.fn(async () => ({ close() {} })),
    sendMessage: vi.fn(async () => {
      sendStarted.resolve();
      await sendReady.promise;
      return { messageId: "answer", threadId: "thread" };
    }),
    deleteMessage: vi.fn(async () => {}),
  };
  const transport = await LarkChannelTransport.open({
    paseoHome: home,
    answersPath: path.join(home, "answers.json"),
    adapter: adapter as unknown as LarkChannelClientAdapter,
    agentManager: { getAgent: () => null } as unknown as AgentManager,
    logger,
    currentContext: () => context,
    config: () => config,
    authorizedOpenId: () => "ou-user",
    onCancelled: () => {},
  });
  const relay = {
    botId: "bot",
    agentId: "agent",
    sourceMessageId: "source",
    replyMessageId: "root",
    chatId: "chat",
    hasSeenRunning: true,
    lastAssistantMessage: null,
  };
  let writes = 0;
  const setLarkReplyFailed = vi.fn(async (_id: string, failed: boolean) => {
    if (failed) {
      writes += 1;
      storageStarted.resolve();
      await (writes === 1 ? storageReady.promise : duplicateStorageReady.promise);
    }
  });
  const finish = vi.fn(async (...args: unknown[]) => Boolean(args[4]));
  const service = Object.assign(Object.create(LarkChannelService.prototype), {
    pendingRelays: new Map([["agent", relay]]),
    replyDeliveries: new Map<string, number>(),
    projectArchiveSettings: {},
    agentStorage: { setLarkReplyFailed },
    agentManager: { getLastAssistantMessage: async () => "4" },
    store: { getBot: () => ({ config }) },
    transport,
    formatRelayReply: () => ({ substituteReply: "4", mentionUserOpenId: null }),
    beginBotTaskDelivery: async () => undefined,
    finishBotTaskDelivery: async () => {},
    relayAnswerEvaluationEnabled: () => true,
    relayVoiceMessageEnabled: () => false,
    completeDeliveredAgentRelay: finish,
  }) as {
    handleCompletedAgentRelay(agent: ManagedAgent, pending: typeof relay): Promise<void>;
  };
  const agent = { id: "agent", lifecycle: "idle" } as ManagedAgent;
  try {
    await transport.conversation.startBotEvents("bot", config, async () => {});
    const registration = transport.stage(context, "root", "sender")!;
    await registration.commit({ acceptSameTurn: false });
    await transport.handleAgentEvent({
      type: "agent_stream",
      agentId: "agent",
      event: { type: "turn_started", provider: "claude", turnId: "turn" },
    });
    const first = service.handleCompletedAgentRelay(agent, relay);
    await storageStarted.promise;
    const duplicate = service.handleCompletedAgentRelay(agent, relay);
    storageReady.resolve();
    await sendStarted.promise;
    duplicateStorageReady.resolve();
    sendReady.resolve();
    await Promise.all([first, duplicate]);

    expect(adapter.sendMessage).toHaveBeenCalledTimes(1);
    expect(adapter.deleteMessage).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledTimes(1);
    expect(finish.mock.calls[0]![4]).toEqual({
      messageId: "answer",
      cardId: null,
      threadId: "thread",
    });
    expect(warn).not.toHaveBeenCalled();
    expect(setLarkReplyFailed.mock.calls.map((call) => call[1])).toEqual([true, false]);
    expect(
      transport.getAnswerEvaluation("answer:agent:invocation:turn")?.policySnapshot,
    ).toMatchObject({ larkEvaluationCard: { status: "sent", messageId: "answer" } });
  } finally {
    storageReady.resolve();
    duplicateStorageReady.resolve();
    sendReady.resolve();
    await transport.close();
    await rm(home, { recursive: true, force: true });
  }
});
