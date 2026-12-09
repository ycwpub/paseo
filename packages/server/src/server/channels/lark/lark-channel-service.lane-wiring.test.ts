import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentManager, ManagedAgent } from "../../agent/agent-manager.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import { AgentRunState, type ForegroundPromptStart } from "../../agent/agent-run-state.js";
import { createAgentMessageDeliveryStub } from "../../test-utils/session-stubs.js";
import { asInternals } from "../../test-utils/class-mocks.js";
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
import type { MatchedLarkSubstituteMode } from "./lark-substitute-rule-matcher.js";
import { LARK_RELAY_DISPATCH_TIMEOUT_MS } from "@getpaseo/client";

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

async function* emptyAgentStream(agentId: string, start?: ForegroundPromptStart) {
  const runs = new AgentRunState();
  const run = runs.createPendingRun(agentId);
  start?.bind(run);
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

  async function createHarness(options: { lanesPath?: string; seedPolicy?: LarkLanePolicy } = {}) {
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
      tryRunOutOfBand: vi.fn(async () => false),
      hasInFlightRun: vi.fn(() => false),
      withWorkspaceActivity: vi.fn(async (_workspaceId: string, run: () => Promise<unknown>) =>
        run(),
      ),
      reloadStalePluginSession: vi.fn(async () => undefined),
      clearAgentAttention: vi.fn(async () => undefined),
      archiveAgent: vi.fn(async () => ({ archivedAt: "2026-09-09T00:00:00.000Z" })),
      unarchiveSnapshot: vi.fn(async () => true),
      notifyAgentState: vi.fn(),
      replaceAgentRun: vi.fn(
        (...[id, _prompt, _options, start]: Parameters<AgentManager["replaceAgentRun"]>) =>
          emptyAgentStream(id, start),
      ),
      steerOrReplaceActiveTurn: vi.fn(),
      streamAgent: vi.fn(
        (...[id, _prompt, _options, start]: Parameters<AgentManager["streamAgent"]>) =>
          emptyAgentStream(id, start),
      ),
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
          labels: activeAgent.labels ?? {},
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
    const createAgent = vi.fn(async (...[input]: Parameters<BoundCreateAgentCommand>) => {
      agentCounter += 1;
      const snapshot = makeAgent(`agent-${agentCounter}`, "idle");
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
    const assistantStore = {
      initialize: vi.fn(async () => undefined),
      get: vi.fn(() => null),
    } as unknown as AssistantStore;
    const teamStore = {
      initialize: vi.fn(async () => undefined),
      get: vi.fn(() => null),
    } as unknown as TeamStore;
    const service = new LarkChannelService({
      agentMessages: createAgentMessageDeliveryStub(),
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
    await service.initialize();
    // 以可信替身中继身份入站，绕过单人授权，让 principal 直接由事件 openId 决定。
    const send = async (event: NormalizedLarkMessageEvent) => {
      await service.handleIncomingEvent(bot.id, event, { trustedSubstituteRelay: true });
      expect((await service.getStatus()).bots.find((item) => item.id === bot.id)?.error).toBeNull();
    };
    return {
      service,
      store,
      botId: bot.id,
      createAgent,
      agentManager,
      agentStorage,
      adapter,
      agents,
      lanesPath: options.lanesPath ?? null,
      send,
    };
  }

  test("默认 shared 策略下同 thread 第二个真人消息复用同一 agent", async () => {
    const h = await createHarness({ lanesPath: path.join(paseoHome, "lanes.json") });
    await h.send(makeEvent({ eventId: "ev-1", messageId: "om-1", openId: "ou_1" }));
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
    await h.send(makeEvent({ eventId: "ev-2", messageId: "om-2", openId: "ou_1" }));
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(2));
    expect(h.createAgent).toHaveBeenCalledTimes(1);
    const agentIds = vi.mocked(h.agentManager.streamAgent).mock.calls.map((call) => call[0]);
    expect(agentIds[0]).toBe(agentIds[1]);
  });

  test("per-person 策略下不同 principal 各自创建 agent，同一 principal 复用其 agent", async () => {
    const h = await createHarness({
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
    const h = await createHarness();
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
    const h = await createHarness({ lanesPath });
    await h.send(makeEvent({ eventId: "ev-1", messageId: "om-1", openId: "ou_1" }));
    await vi.waitFor(() => expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1));
    const ledger = new LarkLaneService({ filePath: lanesPath });
    const bindings = ledger.listBindings(h.botId, "oc_1");
    expect(bindings).toHaveLength(1);
    expect(bindings[0]!.agentId).toBe("agent-1");
  });

  for (const policy of ["shared", "per-person", "no-lane"] as const) {
    test.each(["legacy", "partial", "other-bot", "other-app", "matching"] as const)(
      `${policy} topic replaces incompatible bindings and preserves history: %s`,
      async (binding) => {
        const lanesPath = policy === "no-lane" ? undefined : path.join(paseoHome, "lanes.json");
        const h = await createHarness({
          lanesPath,
          seedPolicy: policy === "per-person" ? policy : "shared",
        });
        await h.send(makeEvent());
        const oldAgent = h.agents.get("agent-1")!;
        const labels =
          binding === "legacy"
            ? { "lark.botId": h.botId }
            : {
                "lark.botId": h.botId,
                "paseo.lark.botId": binding === "other-bot" ? "other-bot" : h.botId,
                ...(binding === "partial"
                  ? {}
                  : { "paseo.lark.appId": binding === "other-app" ? "other-app" : "cli_test" }),
              };
        oldAgent.labels = labels;
        await h.send(makeEvent({ eventId: "ev-2", messageId: "om-2" }));
        const expectedId = binding === "matching" ? "agent-1" : "agent-2";
        expect(h.createAgent).toHaveBeenCalledTimes(binding === "matching" ? 1 : 2);
        expect(h.store.findConversationByThread(h.botId, "oc_1", "omt_1")?.agentId).toBe(
          expectedId,
        );
        expect(h.agents.get("agent-1")).toBe(oldAgent);
        expect(oldAgent.labels).toEqual(labels);
        expect(h.agents.get(expectedId)?.labels).toMatchObject({
          "paseo.lark.botId": h.botId,
          "paseo.lark.appId": "cli_test",
        });
        if (lanesPath) {
          const ledger = new LarkLaneService({ filePath: lanesPath });
          expect(ledger.listBindings(h.botId, "oc_1")[0]?.agentId).toBe(expectedId);
        }
        await h.send(makeEvent({ eventId: "ev-3", messageId: "om-3" }));
        expect(h.createAgent).toHaveBeenCalledTimes(binding === "matching" ? 1 : 2);
        expect(vi.mocked(h.agentManager.streamAgent).mock.calls.at(-1)?.[0]).toBe(expectedId);
      },
    );
  }

  test("a stale shared lane switches to the already migrated topic Agent", async () => {
    const h = await createHarness({ lanesPath: path.join(paseoHome, "lanes.json") });
    await h.send(makeEvent());
    const laneService = asInternals<{ laneService: LarkLaneService }>(h.service).laneService;
    const lane = laneService.listBindings(h.botId, "oc_1")[0]!;
    const stale = makeAgent("stale", "idle");
    stale.labels = { "lark.botId": h.botId };
    h.agents.set(stale.id, stale);
    laneService.bindAgent(lane.laneId, stale.id);
    await h.send(makeEvent({ eventId: "ev-2", messageId: "om-2" }));
    expect(h.createAgent).toHaveBeenCalledTimes(1);
    expect(laneService.getBinding(lane.laneId)?.agentId).toBe("agent-1");
    expect(vi.mocked(h.agentManager.streamAgent).mock.calls.at(-1)?.[0]).toBe("agent-1");
  });

  for (const policy of ["shared", "per-person", "no-lane"] as const) {
    test.each([true, false])(
      `${policy} topic checks archive ownership before reusing a correctly bound Agent: owned=%s`,
      async (owned) => {
        const lanesPath = policy === "no-lane" ? undefined : path.join(paseoHome, "lanes.json");
        const h = await createHarness({
          lanesPath,
          seedPolicy: policy === "per-person" ? policy : "shared",
        });
        await h.send(makeEvent());
        const originalGet = vi.mocked(h.agentStorage.get).getMockImplementation()!;
        vi.mocked(h.agentStorage.get).mockImplementation(async (agentId) => {
          const record = await originalGet(agentId);
          if (!record || agentId !== "agent-1") return record;
          return {
            ...record,
            workspaceId: "ws-original",
            archivedAt: "2026-12-09T00:00:00.000Z",
            labels: {
              ...record.labels,
              ...(owned ? { "lark.taskWorkspaceId": "ws-original" } : {}),
            },
          };
        });
        await h.send(makeEvent({ eventId: "ev-2", messageId: "om-2" }));
        const expectedId = owned ? "agent-2" : "agent-1";
        expect(h.createAgent).toHaveBeenCalledTimes(owned ? 2 : 1);
        expect(vi.mocked(h.agentManager.streamAgent).mock.calls.at(-1)?.[0]).toBe(expectedId);
        expect(h.agents.has("agent-1")).toBe(true);
        if (lanesPath) {
          const ledger = new LarkLaneService({ filePath: lanesPath });
          expect(ledger.listBindings(h.botId, "oc_1")[0]?.agentId).toBe(expectedId);
        }
      },
    );
  }

  test.each([true, false])(
    "concurrent legacy continuations create one replacement, lane=%s",
    async (withLane) => {
      const h = await createHarness(
        withLane ? { lanesPath: path.join(paseoHome, "lanes.json") } : {},
      );
      await h.send(makeEvent());
      h.agents.get("agent-1")!.labels = { "lark.botId": h.botId };
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const original = vi.mocked(h.createAgent).getMockImplementation()!;
      vi.mocked(h.createAgent).mockImplementation(async (...args) => {
        await gate;
        return original(...args);
      });
      const first = h.send(makeEvent({ eventId: "ev-2", messageId: "om-2" }));
      const second = h.send(makeEvent({ eventId: "ev-3", messageId: "om-3" }));
      try {
        await vi.waitFor(() => expect(h.createAgent).toHaveBeenCalledTimes(2));
      } finally {
        release();
        await Promise.all([first, second]);
      }
      expect(h.createAgent).toHaveBeenCalledTimes(2);
      expect(
        vi
          .mocked(h.agentManager.streamAgent)
          .mock.calls.slice(1)
          .map((call) => call[0]),
      ).toEqual(["agent-2", "agent-2"]);
    },
  );

  test("unauthorized messages leave the legacy topic binding unchanged", async () => {
    const h = await createHarness({ lanesPath: path.join(paseoHome, "lanes.json") });
    await h.send(makeEvent());
    h.agents.get("agent-1")!.labels = { "lark.botId": h.botId };
    await h.service.handleIncomingEvent(h.botId, makeEvent({ eventId: "ev-2", messageId: "om-2" }));
    expect(h.createAgent).toHaveBeenCalledTimes(1);
    expect(h.store.findConversationByThread(h.botId, "oc_1", "omt_1")?.agentId).toBe("agent-1");
  });

  test("failed replacement creation preserves the old routes and allows the next message to retry", async () => {
    const h = await createHarness({ lanesPath: path.join(paseoHome, "lanes.json") });
    await h.send(makeEvent());
    h.agents.get("agent-1")!.labels = { "lark.botId": h.botId };
    vi.mocked(h.createAgent).mockRejectedValueOnce(new Error("fixture creation rejected"));
    await h.service.handleIncomingEvent(
      h.botId,
      makeEvent({ eventId: "ev-2", messageId: "om-2" }),
      {
        trustedSubstituteRelay: true,
      },
    );
    expect(h.store.findConversationByThread(h.botId, "oc_1", "omt_1")?.agentId).toBe("agent-1");
    const laneService = asInternals<{ laneService: LarkLaneService }>(h.service).laneService;
    expect(laneService.listBindings(h.botId, "oc_1")[0]?.agentId).toBe("agent-1");
    await h.service.handleIncomingEvent(
      h.botId,
      makeEvent({ eventId: "ev-3", messageId: "om-3" }),
      {
        trustedSubstituteRelay: true,
      },
    );
    expect(h.store.findConversationByThread(h.botId, "oc_1", "omt_1")?.agentId).toBe("agent-2");
  });

  test.each(["matching", "legacy"] as const)(
    "busy %s topic uses only the correctly bound Agent queue",
    async (binding) => {
      const h = await createHarness({ lanesPath: path.join(paseoHome, "lanes.json") });
      await h.send(makeEvent());
      if (binding === "legacy") h.agents.get("agent-1")!.labels = { "lark.botId": h.botId };
      vi.mocked(h.agentManager.hasInFlightRun).mockImplementation((id) => id === "agent-1");
      await h.send(makeEvent({ eventId: "ev-2", messageId: "om-2" }));
      const queued = (await h.service.getStatus()).queuedMessages ?? [];
      if (binding === "matching") {
        expect(h.createAgent).toHaveBeenCalledTimes(1);
        expect(queued).toMatchObject([{ agentId: "agent-1", messageId: "om-2" }]);
        expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1);
      } else {
        expect(h.createAgent).toHaveBeenCalledTimes(2);
        expect(queued).toEqual([]);
        expect(vi.mocked(h.agentManager.streamAgent).mock.calls.at(-1)?.[0]).toBe("agent-2");
      }
    },
  );

  test("missing persisted topic and lane Agents are replaced instead of restored", async () => {
    const h = await createHarness({ lanesPath: path.join(paseoHome, "lanes.json") });
    await h.send(makeEvent());
    h.agents.delete("agent-1");
    await h.send(makeEvent({ eventId: "ev-2", messageId: "om-2" }));
    expect(h.createAgent).toHaveBeenCalledTimes(2);
    expect(h.store.findConversationByThread(h.botId, "oc_1", "omt_1")?.agentId).toBe("agent-2");
  });

  test("per-person legacy topic never falls back to another person's substitute Agent", async () => {
    const h = await createHarness({
      lanesPath: path.join(paseoHome, "lanes.json"),
      seedPolicy: "per-person",
    });
    await h.send(makeEvent());
    h.agents.get("agent-1")!.labels = { "lark.botId": h.botId };
    const internals = asInternals<{
      dispatchIncomingMessage: (input: {
        matchedMode: MatchedLarkSubstituteMode | null;
      }) => Promise<void>;
      findReusableSubstituteAgentId: () => Promise<string | null>;
    }>(h.service);
    const fallback = vi
      .spyOn(internals, "findReusableSubstituteAgentId")
      .mockResolvedValue("bob-agent");
    const dispatch = internals.dispatchIncomingMessage.bind(h.service);
    vi.spyOn(internals, "dispatchIncomingMessage").mockImplementation((input) =>
      dispatch({
        ...input,
        matchedMode: { mode: { id: "substitute-mode" } } as MatchedLarkSubstituteMode,
      }),
    );
    await h.send(makeEvent({ eventId: "ev-2", messageId: "om-2" }));
    expect(fallback).not.toHaveBeenCalled();
    expect(h.createAgent).toHaveBeenCalledTimes(2);
    expect(vi.mocked(h.agentManager.streamAgent).mock.calls.at(-1)?.[0]).toBe("agent-2");
  });

  test("queued preparation re-admits the current policy after shared switches to per-person", async () => {
    const h = await createHarness({ lanesPath: path.join(paseoHome, "lanes.json") });
    await h.send(makeEvent());
    const internals = asInternals<{
      laneService: LarkLaneService;
      topicAgentPreparations: Map<string, Promise<void>>;
    }>(h.service);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.mocked(h.agentManager.getLastAssistantMessage).mockImplementationOnce(async () => {
      await gate;
      return null;
    });
    const first = h.send(makeEvent({ eventId: "ev-2", messageId: "om-2" }));
    await vi.waitFor(() => expect(h.agentManager.getLastAssistantMessage).toHaveBeenCalledTimes(1));
    const queuedBefore = [...internals.topicAgentPreparations.values()][0];
    const second = h.send(makeEvent({ eventId: "ev-3", messageId: "om-3", openId: "ou_2" }));
    try {
      await vi.waitFor(() =>
        expect([...internals.topicAgentPreparations.values()][0]).not.toBe(queuedBefore),
      );
      internals.laneService.setPolicy(h.botId, "oc_1", "per-person", "isolated");
    } finally {
      release();
      await Promise.all([first, second]);
    }
    expect(h.createAgent).toHaveBeenCalledTimes(2);
    expect(vi.mocked(h.agentManager.streamAgent).mock.calls.at(-1)?.[0]).toBe("agent-2");
    expect(internals.laneService.listBindings(h.botId, "oc_1")).toMatchObject([
      { policy: "per-person", principalKey: "app:cli_test:ou_2", agentId: "agent-2" },
    ]);
  });

  test("stop cancels stalled creation and fences its late binding and prompt", async () => {
    const h = await createHarness({ lanesPath: path.join(paseoHome, "lanes.json") });
    await h.send(makeEvent());
    h.agents.get("agent-1")!.labels = { "lark.botId": h.botId };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = vi.mocked(h.createAgent).getMockImplementation()!;
    vi.mocked(h.createAgent).mockImplementation(async (...args) => {
      await gate;
      return original(...args);
    });
    const pending = h.send(makeEvent({ eventId: "ev-2", messageId: "om-2" }));
    await vi.waitFor(() => expect(h.createAgent).toHaveBeenCalledTimes(2));
    const queued = h.send(makeEvent({ eventId: "ev-3", messageId: "om-3" }));
    let stopped = false;
    const stop = h.service.stop().then(() => {
      stopped = true;
      return undefined;
    });
    try {
      await vi.waitFor(() => expect(stopped).toBe(true));
    } finally {
      release();
      await Promise.all([pending, queued, stop]);
      await vi.waitFor(() => expect(h.agents.has("agent-2")).toBe(true));
    }
    expect(h.store.findConversationByThread(h.botId, "oc_1", "omt_1")?.agentId).toBe("agent-1");
    const lanes = asInternals<{ laneService: LarkLaneService }>(h.service).laneService;
    expect(lanes.listBindings(h.botId, "oc_1")[0]?.agentId).toBe("agent-1");
    expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1);
    expect(h.createAgent).toHaveBeenCalledTimes(2);
  });

  test("creation deadline reports failure, preserves the legacy route and permits retry", async () => {
    const h = await createHarness({ lanesPath: path.join(paseoHome, "lanes.json") });
    await h.send(makeEvent());
    h.agents.get("agent-1")!.labels = { "lark.botId": h.botId };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = vi.mocked(h.createAgent).getMockImplementation()!;
    vi.mocked(h.createAgent).mockImplementationOnce(async (...args) => {
      await gate;
      return original(...args);
    });
    vi.useFakeTimers();
    const pending = h.service.handleIncomingEvent(
      h.botId,
      makeEvent({ eventId: "ev-2", messageId: "om-2" }),
      { trustedSubstituteRelay: true },
    );
    try {
      await vi.waitFor(() => expect(h.createAgent).toHaveBeenCalledTimes(2));
      await vi.advanceTimersByTimeAsync(LARK_RELAY_DISPATCH_TIMEOUT_MS);
      await pending;
      expect((await h.service.getStatus()).bots[0]?.error).toContain("deadline exceeded");
      expect(h.store.findConversationByThread(h.botId, "oc_1", "omt_1")?.agentId).toBe("agent-1");
      expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      release();
      await pending;
      await vi.waitFor(() => expect(h.agents.has("agent-2")).toBe(true));
    }
    expect(h.store.findConversationByThread(h.botId, "oc_1", "omt_1")?.agentId).toBe("agent-1");
    await h.service.handleIncomingEvent(
      h.botId,
      makeEvent({ eventId: "ev-3", messageId: "om-3" }),
      { trustedSubstituteRelay: true },
    );
    expect(h.store.findConversationByThread(h.botId, "oc_1", "omt_1")?.agentId).toBe("agent-3");
    expect(vi.mocked(h.agentManager.streamAgent).mock.calls.at(-1)?.[0]).toBe("agent-3");
  });

  test.each(["stop", "deadline"] as const)(
    "stalled timeout reporting releases the topic queue on %s",
    async (finish) => {
      const h = await createHarness({ lanesPath: path.join(paseoHome, "lanes.json") });
      await h.send(makeEvent());
      h.agents.get("agent-1")!.labels = { "lark.botId": h.botId };
      let releaseCreation!: () => void;
      const creationGate = new Promise<void>((resolve) => (releaseCreation = resolve));
      const original = vi.mocked(h.createAgent).getMockImplementation()!;
      vi.mocked(h.createAgent).mockImplementationOnce(async (...args) => {
        await creationGate;
        return original(...args);
      });
      let rejectReply!: (reason: Error) => void;
      const replyGate = new Promise<never>((_, reject) => (rejectReply = reject));
      vi.mocked(h.adapter.replyInThread).mockImplementationOnce(() => replyGate);
      vi.useFakeTimers();
      let settled = false;
      const pending = h.service
        .handleIncomingEvent(h.botId, makeEvent({ eventId: "ev-2", messageId: "om-2" }), {
          trustedSubstituteRelay: true,
        })
        .then(() => {
          settled = true;
          return undefined;
        });
      let stop: Promise<void> | undefined;
      try {
        await vi.waitFor(() => expect(h.createAgent).toHaveBeenCalledTimes(2));
        await vi.advanceTimersByTimeAsync(LARK_RELAY_DISPATCH_TIMEOUT_MS);
        await vi.waitFor(() => expect(h.adapter.replyInThread).toHaveBeenCalledTimes(1));
        if (finish === "stop") stop = h.service.stop();
        else await vi.advanceTimersByTimeAsync(LARK_RELAY_DISPATCH_TIMEOUT_MS);
        await vi.waitFor(() => expect(settled).toBe(true));
        await stop;
      } finally {
        vi.useRealTimers();
        releaseCreation();
        rejectReply(new Error("late reply rejection"));
        await Promise.all([pending, stop]);
        await vi.waitFor(() => expect(h.agents.has("agent-2")).toBe(true));
      }
      const error = (await h.service.getStatus()).bots[0]?.error;
      if (finish === "stop") expect(error).toBeNull();
      else expect(error).toContain("deadline exceeded");
      expect(h.store.findConversationByThread(h.botId, "oc_1", "omt_1")?.agentId).toBe("agent-1");
      expect(h.agentManager.streamAgent).toHaveBeenCalledTimes(1);
    },
  );
});
