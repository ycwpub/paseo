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
import type { LarkChannelTransport } from "./lark-channel-transport.js";
import type { LarkInvocationContext } from "./lark-invocation-context.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type { LarkSendMessageInput } from "./lark-transport-types.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "lark-context-preparation-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test.each(["history", "dispatch"] as const)(
  "concurrent public entries preserve both relay owners across deferred A %s",
  async (boundary) => {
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
      threadId: `omt_${turn}`,
      rootMessageId: `om_root_${turn}`,
      parentMessageId: `om_parent_${turn}`,
      quotedMessageId: `om_quote_${turn}`,
      openId: "ou_user",
      unionId: null,
      displayName: "User",
      topicName: `Question ${turn}`,
      text: `Question ${turn}`,
      createTime: 1796126400000 + (turn === "a" ? 0 : 1000),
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
    for (const turn of ["a", "b"]) {
      await store.recordThreadConversation(bot.id, {
        chatId: "oc_chat",
        threadId: `omt_${turn}`,
        rootMessageId: `om_root_${turn}`,
        agentId: "agent-shared",
        userId: user.id,
        title: `Question ${turn}`,
        now: new Date().toISOString(),
      });
    }
    const aStarted = deferred();
    const aGate = deferred();
    const bGate = deferred();
    const histories: string[] = [];
    const listThreadMessages = vi.fn(async (_config: unknown, threadId: string) => {
      histories.push(threadId);
      if (threadId === "omt_a" && boundary === "history") {
        aStarted.resolve();
        await aGate.promise;
      }
      if (threadId === "omt_b") await bGate.promise;
      const turn = threadId === "omt_a" ? "a" : "b";
      return [
        {
          message_id: `om_evidence_${turn}`,
          chat_id: "oc_chat",
          root_id: `om_root_${turn}`,
          create_time: "1796126399000",
          sender_name: "Earlier author",
          body: { content: JSON.stringify({ text: `Evidence ${turn}` }) },
        },
      ];
    });
    const sendMessage = vi.fn(async (_config: unknown, input: LarkSendMessageInput) => ({
      messageId: `${input.replyMessageId}_delivered`,
      threadId: input.replyMessageId === "om_root_a" ? "omt_a" : "omt_b",
    }));
    const adapter = {
      testConnection: vi.fn(async () => ({ appId: "cli_source", openId: "ou_bot" })),
      listChatBots: vi.fn(async () => []),
      listThreadMessages,
      getMessage: vi.fn(async (_config: unknown, id: string) => ({
        message_id: id,
        chat_id: "oc_chat",
        create_time: "1796126399000",
        sender_name: "Quoted author",
        body: { content: JSON.stringify({ text: `Quote ${id}` }) },
      })),
      sendMessage,
    } as unknown as LarkChannelClientAdapter;
    const agent = {
      id: "agent-shared",
      lifecycle: "idle",
      provider: "claude",
      cwd: home,
      config: { provider: "claude", cwd: home },
      activeForegroundTurnId: null,
    } as ManagedAgent;
    let service: LarkChannelService;
    const dispatches: {
      pendingSource: string;
      capturedHistorySource: string;
      transportReplyAnchor: string;
      context: LarkInvocationContext;
      prompt: string;
      attributedSource: string;
    }[] = [];
    const streamAgent = vi.fn(
      (
        id: string,
        prompt: string,
        options?: { invocationAttribution?: { messageId: string } },
        start?: ForegroundPromptStart,
      ) => {
        if (start) {
          const runs = new AgentRunState();
          const run = runs.createPendingRun(id);
          start.bind(run);
          runs.settleForegroundStart(run, { status: "started", turnId: "fixture-turn" });
        }
        const context = service.getCurrentLarkInvocationContext(agent.id)!;
        dispatches.push({
          pendingSource: internals.pendingRelays.get(agent.id)!.sourceMessageId,
          capturedHistorySource: context.messageId,
          transportReplyAnchor: register.mock.calls.at(-1)![1],
          context,
          prompt,
          attributedSource: options!.invocationAttribution!.messageId,
        });
        return (async function* () {})();
      },
    );
    let storageReads = 0;
    service = await LarkChannelService.open({
      agentMessages: createAgentMessageDeliveryStub(),
      store,
      adapter,
      logger,
      host: { emitStatusChanged() {} },
      agentManager: {
        subscribe: () => () => undefined,
        getAgent: () => agent,
        getLastAssistantMessage: async () => null,
        hasInFlightRun: () => false,
        tryRunOutOfBand: async () => false,
        reloadAgentSession: async () => undefined,
        reloadStalePluginSession: async () => undefined,
        streamAgent,
      } as unknown as AgentManager,
      agentStorage: {
        get: async (id: string) => {
          if (++storageReads === 1 && boundary === "dispatch") {
            aStarted.resolve();
            await aGate.promise;
          }
          return id === "agent-shared"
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
            : null;
        },
      } as unknown as AgentStorage,
      createAgent: vi.fn() as unknown as BoundCreateAgentCommand,
      assistantStore: { initialize: async () => {}, get: () => null } as unknown as AssistantStore,
      teamStore: { initialize: async () => {}, get: () => null } as unknown as TeamStore,
    });
    const internals = service as unknown as {
      transport: LarkChannelTransport;
      pendingRelays: Map<string, { sourceMessageId: string }>;
    };
    const register = vi.spyOn(internals.transport, "stage");
    const entryA = service.handleIncomingEvent(bot.id, event("a"));
    await aStarted.promise;
    const entryB = service.handleIncomingEvent(bot.id, event("b"));
    // Drain public-entry routing awaits while A is still held at the selected boundary.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const historyWhileABlocked = [...histories];
    aGate.resolve();
    await entryA;
    const deliveredA = await internals.transport.complete(agent.id, "Answer a", "om_a");
    bGate.resolve();
    await entryB;
    const deliveredB = await internals.transport.complete(agent.id, "Answer b", "om_b");

    expect(dispatches.map(({ context: _context, prompt: _prompt, ...anchors }) => anchors)).toEqual(
      [
        {
          pendingSource: "om_a",
          capturedHistorySource: "om_a",
          transportReplyAnchor: "om_root_a",
          attributedSource: "om_a",
        },
        {
          pendingSource: "om_b",
          capturedHistorySource: "om_b",
          transportReplyAnchor: "om_root_b",
          attributedSource: "om_b",
        },
      ],
    );
    expect(historyWhileABlocked).toEqual(boundary === "history" ? ["omt_a"] : []);
    for (const [index, turn] of ["a", "b"].entries()) {
      const { context, prompt } = dispatches[index]!;
      expect(Object.isFrozen(context)).toBe(true);
      expect(context).toMatchObject({
        messageId: `om_${turn}`,
        threadId: `omt_${turn}`,
        rootMessageId: `om_root_${turn}`,
        parentMessageId: `om_parent_${turn}`,
        quotedMessageId: `om_quote_${turn}`,
        beforeTime: event(turn).createTime,
      });
      expect(prompt).toContain(`Quote om_quote_${turn}`);
      expect(prompt).not.toContain(`Quote om_quote_${turn === "a" ? "b" : "a"}`);
      expect(register.mock.calls[index]![0]).toBe(context);
    }
    expect([deliveredA, deliveredB]).toEqual([
      expect.objectContaining({
        status: "sent",
        sourceMessageId: "om_a",
        messageId: "om_root_a_delivered",
        threadId: "omt_a",
      }),
      expect.objectContaining({
        status: "sent",
        sourceMessageId: "om_b",
        messageId: "om_root_b_delivered",
        threadId: "omt_b",
      }),
    ]);
    expect(sendMessage.mock.calls.map(([, input]) => input.replyMessageId)).toEqual([
      "om_root_a",
      "om_root_b",
    ]);
    expect(service.getCurrentLarkInvocationContext(agent.id)).toBe(dispatches[1]!.context);
  },
);
