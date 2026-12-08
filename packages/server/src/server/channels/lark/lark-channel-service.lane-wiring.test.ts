import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentManager, ManagedAgent } from "../../agent/agent-manager.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import type { AssistantStore } from "../../assistants/assistant-store.js";
import type { TeamStore } from "../../team/team-store.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import type { LarkUserOAuthService } from "./lark-user-oauth-service.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type { LarkUserOAuthStatus } from "@getpaseo/protocol/messages";
import { LarkLaneService, type LarkLanePolicy } from "./lark-lane-service.js";

function makeAgent(id: string, lifecycle: ManagedAgent["lifecycle"]): ManagedAgent {
  return {
    id,
    lifecycle,
    provider: "claude",
    cwd: "/repo",
    activeForegroundTurnId: null,
    persistence: null,
    config: { provider: "claude", cwd: "/repo" },
  } as ManagedAgent;
}

async function* emptyAgentStream(): AsyncGenerator<never, void, unknown> {
  // 测试只需要 run 被接受；状态流转在测试中显式驱动。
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

function makeEvent(
  overrides: Partial<NormalizedLarkMessageEvent> = {},
): NormalizedLarkMessageEvent {
  return {
    eventId: "ev-1",
    messageId: "om-1",
    chatId: "oc_1",
    chatType: "group",
    threadId: "omt_1",
    rootMessageId: "om-root",
    openId: "ou_1",
    unionId: null,
    senderType: "user",
    text: "@Paseo help",
    topicName: "help",
    mentions: botMention(),
    createTime: Date.now(),
    displayName: "Alice",
    ...overrides,
  } as NormalizedLarkMessageEvent;
}

describe("LarkChannelService lane wiring", () => {
  let paseoHome: string;

  beforeEach(async () => {
    paseoHome = await mkdtemp(path.join(tmpdir(), "paseo-lark-lane-"));
  });

  afterEach(async () => {
    vi.useRealTimers();
    await rm(paseoHome, { recursive: true, force: true });
  });

  function createHarness(options: { lanesPath?: string; seedPolicy?: LarkLanePolicy } = {}) {
    const logger = pino({ level: "silent" });
    const store = new LarkChannelStore({ paseoHome, logger });
    const bot = store.configure({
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
    store.setEnabled(bot.id, true);
    // 构造 channel service 之前，用同一账本文件预置群级策略（per-person 测试用）。
    if (options.lanesPath && options.seedPolicy) {
      const seeder = new LarkLaneService({ filePath: options.lanesPath });
      seeder.setPolicy(bot.id, "oc_1", options.seedPolicy, "isolated");
    }

    const agents = new Map<string, ManagedAgent>();
    const agentManager = {
      getPendingPermissions: vi.fn(() => []),
      respondToPermission: vi.fn(async () => undefined),
      cancelAgentRun: vi.fn(async () => undefined),
      subscribe: vi.fn(() => () => undefined),
      getLastAssistantMessage: vi.fn(async () => null),
      getAgent: vi.fn((agentId: string) => agents.get(agentId) ?? makeAgent(agentId, "idle")),
      tryRunOutOfBand: vi.fn(() => false),
      hasInFlightRun: vi.fn(() => false),
      clearAgentAttention: vi.fn(async () => undefined),
      archiveAgent: vi.fn(async () => ({ archivedAt: "2026-09-09T00:00:00.000Z" })),
      replaceAgentRun: vi.fn(() => emptyAgentStream()),
      steerOrReplaceActiveTurn: vi.fn(),
      streamAgent: vi.fn(() => emptyAgentStream()),
      waitForAgentClose: vi.fn(async () => undefined),
    } as unknown as AgentManager;
    const agentStorage = {
      get: vi.fn(async (agentId: string) => {
        const activeAgent = agents.get(agentId);
        if (!activeAgent) return null;
        return {
          id: agentId,
          provider: activeAgent.provider,
          cwd: activeAgent.cwd,
          createdAt: "2026-09-09T00:00:00.000Z",
          updatedAt: "2026-09-09T00:00:01.000Z",
          archivedAt: null,
          labels: {},
          lastStatus: activeAgent.lifecycle,
          config: activeAgent.config,
        } as const;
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
      listChatMessages: vi.fn(async () => []),
      listThreadMessages: vi.fn(async () => []),
    };
    const userOAuthService = {
      getStatus: vi.fn(
        () =>
          ({
            appId: "cli_test",
            authorized: true,
            needsAuthorization: false,
            expiresAt: "2026-09-06T12:00:00.000Z",
            refreshTokenExpiresAt: "2026-10-06T12:00:00.000Z",
            openId: "ou_substitute",
            email: "zhangsan@example.com",
            displayName: "张三",
            scope: "",
          }) satisfies LarkUserOAuthStatus,
      ),
      getValidUserAccessToken: vi.fn(async () => "u-token"),
    } as unknown as LarkUserOAuthService;
    let agentCounter = 0;
    const createAgent = vi.fn(async () => {
      agentCounter += 1;
      const snapshot = makeAgent(`agent-${agentCounter}`, "idle");
      agents.set(snapshot.id, snapshot);
      return {
        snapshot,
        liveSnapshot: snapshot,
        background: true,
        initialPromptStarted: false,
        initialPromptError: null,
      };
    }) as unknown as BoundCreateAgentCommand;
    const assistantStore = {
      get: vi.fn(() => null),
    } as unknown as AssistantStore;
    const teamStore = {
      get: vi.fn(() => null),
    } as unknown as TeamStore;
    const service = new LarkChannelService({
      paseoHome,
      store,
      adapter,
      agentManager,
      agentStorage,
      createAgent,
      assistantStore,
      teamStore,
      logger,
      host: { emitStatusChanged: vi.fn() },
      directoryService: null,
      userOAuthService,
      ...(options.lanesPath ? { lanesPath: options.lanesPath } : {}),
    });
    // 以可信替身中继身份入站，绕过单人授权，让 principal 直接由事件 openId 决定。
    const send = (event: NormalizedLarkMessageEvent) =>
      service.handleIncomingEvent(bot.id, event, { trustedSubstituteRelay: true });
    return {
      service,
      store,
      botId: bot.id,
      createAgent,
      agentManager,
      agentStorage,
      agents,
      lanesPath: options.lanesPath ?? null,
      send,
    };
  }

  test("默认 shared 策略下同 thread 第二个真人消息复用同一 agent", async () => {
    const h = createHarness({ lanesPath: path.join(paseoHome, "lanes.json") });
    await h.send(makeEvent({ eventId: "ev-1", messageId: "om-1", openId: "ou_1" }));
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
    await h.send(makeEvent({ eventId: "ev-2", messageId: "om-2", openId: "ou_1" }));
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(2));
    expect(h.createAgent).toHaveBeenCalledTimes(1);
    const agentIds = vi.mocked(h.agentManager.streamAgent).mock.calls.map((call) => call[0]);
    expect(agentIds[0]).toBe(agentIds[1]);
  });

  test("per-person 策略下不同 principal 各自创建 agent，同一 principal 复用其 agent", async () => {
    const h = createHarness({
      lanesPath: path.join(paseoHome, "lanes.json"),
      seedPolicy: "per-person",
    });
    await h.send(makeEvent({ eventId: "ev-1", messageId: "om-1", openId: "ou_1" }));
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
    await h.send(
      makeEvent({ eventId: "ev-2", messageId: "om-2", openId: "ou_2", displayName: "Bob" }),
    );
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(2));
    expect(h.createAgent).toHaveBeenCalledTimes(2);
    await h.send(makeEvent({ eventId: "ev-3", messageId: "om-3", openId: "ou_1" }));
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(3));
    expect(h.createAgent).toHaveBeenCalledTimes(2);
    const agentIds = vi.mocked(h.agentManager.streamAgent).mock.calls.map((call) => call[0]);
    expect(agentIds[0]).toBe(agentIds[2]);
    expect(agentIds[0]).not.toBe(agentIds[1]);
  });

  test("未提供 lanesPath 时 lane 逻辑不生效，行为与现状一致", async () => {
    const h = createHarness();
    await h.send(makeEvent({ eventId: "ev-1", messageId: "om-1", openId: "ou_1" }));
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
    await h.send(makeEvent({ eventId: "ev-2", messageId: "om-2", openId: "ou_1" }));
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(2));
    expect(h.createAgent).toHaveBeenCalledTimes(1);
    const agentIds = vi.mocked(h.agentManager.streamAgent).mock.calls.map((call) => call[0]);
    expect(agentIds[0]).toBe(agentIds[1]);
  });

  test("创建 agent 后 lane 账本里已绑定 agentId", async () => {
    const lanesPath = path.join(paseoHome, "lanes.json");
    const h = createHarness({ lanesPath });
    await h.send(makeEvent({ eventId: "ev-1", messageId: "om-1", openId: "ou_1" }));
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
    const ledger = new LarkLaneService({ filePath: lanesPath });
    const bindings = ledger.listBindings(h.botId, "oc_1");
    expect(bindings).toHaveLength(1);
    expect(bindings[0]!.agentId).toBe("agent-1");
  });
});
