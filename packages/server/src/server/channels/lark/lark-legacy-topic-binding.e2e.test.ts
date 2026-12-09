import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import { ensureAgentLoaded } from "../../agent/agent-loading.js";
import { AgentStorage } from "../../agent/agent-storage.js";
import { asInternals } from "../../test-utils/class-mocks.js";
import { createTestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import type { AgentLaunchContext, AgentSessionConfig } from "../../agent/agent-sdk-types.js";
import type { AssistantStore } from "../../assistants/assistant-store.js";
import type { TeamStore } from "../../team/team-store.js";
import type { AgentMessageDelivery } from "../../agent/agent-messages/delivery.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import { LarkLaneService, resolveLarkLanePrincipal } from "./lark-lane-service.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

interface ChannelRuntime {
  store: LarkChannelStore;
  createAgent: BoundCreateAgentCommand;
  agentMessages: Pick<AgentMessageDelivery, "sendDirect">;
  assistantStore: AssistantStore;
  teamStore: TeamStore;
}

test("isolated daemon migrates legacy topics, persists bindings and keeps old physical history", async () => {
  const captured: LarkChannelService[] = [];
  const originalStart = LarkChannelService.prototype.start;
  const capture = vi
    .spyOn(LarkChannelService.prototype, "start")
    .mockImplementation(async function () {
      captured.push(this);
      await originalStart.call(this);
    });
  let completedTurns = 0;
  const clients = createTestAgentClients({
    beforeTurnComplete: async () => {
      completedTurns += 1;
    },
  });
  const provider = clients.claude!;
  const launches: Array<{ appId: string; defaultAs: string; agentId: string; model: string }> = [];
  const verifyLaunch = (config: AgentSessionConfig, launch?: AgentLaunchContext) => {
    if (!launch?.env?.LARKSUITE_CLI_PROFILE) return;
    // Run a real child with the provider's actual launch environment and inspect its profile.
    const output = execFileSync(
      process.execPath,
      [
        "-e",
        `
      const fs = require("node:fs");
      const path = require("node:path");
      const profile = JSON.parse(fs.readFileSync(path.join(process.env.LARKSUITE_CLI_CONFIG_DIR, "config.json")));
      process.stdout.write(JSON.stringify({ appId: profile.currentApp, defaultAs: profile.apps[0].defaultAs }));
    `,
      ],
      { env: { ...process.env, ...launch.env }, encoding: "utf8" },
    );
    launches.push({ ...JSON.parse(output), agentId: launch.agentId!, model: config.model! });
  };
  const create = provider.createSession.bind(provider);
  vi.spyOn(provider, "createSession").mockImplementation(async (config, launch, options) => {
    verifyLaunch(config, launch);
    return create(config, launch, options);
  });
  const resume = provider.resumeSession.bind(provider);
  vi.spyOn(provider, "resumeSession").mockImplementation(
    async (handle, config, launch, options) => {
      verifyLaunch(config as AgentSessionConfig, launch);
      return resume(handle, config, launch, options);
    },
  );
  const fixture = await createTestPaseoDaemon({ agentClients: clients });
  const runtime = asInternals<ChannelRuntime>(captured[0]!);
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${fixture.port}/ws`,
    appVersion: "0.19.2",
  });
  const adapter: LarkChannelClientAdapter = {
    testConnection: async () => ({ openId: "ou_bot", appId: "cli_local", name: "Local bot" }),
    startEvents: async () => ({ close: () => undefined }),
    sendText: async () => undefined,
    replyToMessageInThread: async () => ({ messageId: "om_ack", threadId: "omt_local" }),
    replyInThread: async () => ({ messageId: "om_reply", threadId: "omt_local" }),
    listChatBots: async () => [{ openId: "ou_bot", name: "Local bot" }],
    addBotToChat: async () => undefined,
    getMessage: async () => null,
    listChatMessages: async () => [],
    listThreadMessages: async () => [],
  };
  const testLogger = pino({ level: "silent" });
  const channels: LarkChannelService[] = [];
  const evidence: unknown[] = [];
  const newChannel = async (store: LarkChannelStore, lanesPath?: string) => {
    const channel = new LarkChannelService({
      ...runtime,
      store,
      adapter,
      logger: testLogger,
      paseoHome: fixture.paseoHome,
      agentManager: fixture.daemon.agentManager,
      agentStorage: fixture.daemon.agentStorage,
      host: { emitStatusChanged: () => undefined },
      ...(lanesPath ? { lanesPath } : {}),
    });
    await channel.initialize();
    channels.push(channel);
    return channel;
  };
  try {
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    for (const withLane of [true, false]) {
      const bot = await runtime.store.configure({
        name: `Local legacy ${withLane}`,
        appId: "cli_local",
        appSecret: "local-test-secret",
        target: {
          kind: "workspace",
          provider: "claude",
          model: "haiku",
          modeId: "bypassPermissions",
          cwd: fixture.staticDir,
          workspaceId: null,
        },
      });
      await runtime.store.setEnabled(bot.id, true);
      const legacy = await client.createAgent({
        provider: "claude",
        model: "haiku",
        modeId: "bypassPermissions",
        cwd: fixture.staticDir,
        title: "Legacy topic history",
      });
      await client.sendMessage(legacy.id, "Preserve this legacy history");
      await client.waitForAgentUpsert(legacy.id, (snapshot) => snapshot.status === "idle", 10000);
      const oldHistory = await client.fetchAgentTimeline(legacy.id);
      expect(oldHistory.entries.length).toBeGreaterThan(0);
      await fixture.daemon.agentManager.closeAgent(legacy.id);
      await fixture.daemon.agentManager.flush();
      const oldRecord = (await fixture.daemon.agentStorage.get(legacy.id))!;
      await fixture.daemon.agentStorage.upsert({
        ...oldRecord,
        labels: { "lark.botId": bot.id, "lark.threadId": `omt_${withLane}` },
      });
      const oldPath = asInternals<{ pathById: Map<string, string> }>(
        fixture.daemon.agentStorage,
      ).pathById.get(legacy.id)!;
      await expect(
        ensureAgentLoaded(legacy.id, {
          agentManager: fixture.daemon.agentManager,
          agentStorage: fixture.daemon.agentStorage,
          logger: testLogger,
        }),
      ).rejects.toThrow("任务缺少受保护的飞书机器人绑定");
      const oldBytes = await readFile(oldPath);
      const event: NormalizedLarkMessageEvent = {
        eventId: `ev_${withLane}`,
        messageId: `om_${withLane}`,
        chatId: "oc_local",
        chatType: "group",
        threadId: `omt_${withLane}`,
        rootMessageId: "om_root",
        openId: "ou_user",
        unionId: null,
        displayName: "Local user",
        topicName: "Legacy continuation",
        text: "@Local bot continue",
        createTime: Date.now(),
        mentions: [
          {
            key: "@_user_1",
            name: "Local bot",
            openId: "ou_bot",
            userId: null,
            appId: null,
            idType: "open_id",
          },
        ],
      };
      await runtime.store.recordThreadConversation(bot.id, {
        agentId: legacy.id,
        chatId: event.chatId,
        threadId: event.threadId!,
        rootMessageId: "om_root",
        userId: "local-user",
        title: event.topicName,
        now: new Date().toISOString(),
      });
      const lanesPath = withLane ? path.join(fixture.paseoHome, "legacy-lanes.json") : undefined;
      if (lanesPath) {
        const laneStore = new LarkLaneService({ filePath: lanesPath });
        const lane = await laneStore.admit({
          botId: bot.id,
          chatId: event.chatId,
          threadId: event.threadId!,
          actor: {
            principal: resolveLarkLanePrincipal({
              unionId: null,
              appId: "cli_local",
              kind: "human",
              openId: "ou_user",
            }),
            displayName: "Local user",
          },
        });
        laneStore.bindAgent(lane.laneId, legacy.id);
      }
      const channel = await newChannel(runtime.store, lanesPath);
      await channel.handleIncomingEvent(bot.id, event, { trustedSubstituteRelay: true });
      expect((await channel.getStatus()).bots.find((item) => item.id === bot.id)?.error).toBeNull();
      const replacement = runtime.store.findConversationByThread(
        bot.id,
        event.chatId,
        event.threadId!,
      )!.agentId;
      expect(replacement).not.toBe(legacy.id);
      await client.waitForAgentUpsert(replacement, (snapshot) => snapshot.status === "idle", 10000);
      await fixture.daemon.agentManager.flush();
      let newHistory = await client.fetchAgentTimeline(replacement);
      await vi.waitFor(
        async () => {
          newHistory = await client.fetchAgentTimeline(replacement);
          expect(JSON.stringify(newHistory.entries)).toContain("Hello world");
          expect(fixture.daemon.agentManager.hasInFlightRun(replacement)).toBe(false);
          expect((await fixture.daemon.agentStorage.get(replacement))?.lastTurnOutcome).toBe(
            "completed",
          );
        },
        { timeout: 10000 },
      );
      const storage = new AgentStorage(path.join(fixture.paseoHome, "agents"), testLogger);
      expect((await storage.get(replacement))?.labels).toMatchObject({
        "paseo.lark.botId": bot.id,
        "paseo.lark.appId": "cli_local",
      });
      const persisted = await LarkChannelStore.open({
        paseoHome: fixture.paseoHome,
        logger: testLogger,
      });
      expect(
        persisted.findConversationByThread(bot.id, event.chatId, event.threadId!)?.agentId,
      ).toBe(replacement);
      if (lanesPath)
        expect(
          new LarkLaneService({ filePath: lanesPath }).listBindings(bot.id, event.chatId)[0]
            ?.agentId,
        ).toBe(replacement);
      expect(await readFile(oldPath)).toEqual(oldBytes);
      expect((await client.fetchAgentTimeline(legacy.id)).entries).toEqual(oldHistory.entries);
      await channel.stop();
      await fixture.daemon.agentManager.closeAgent(replacement);
      const reopened = await newChannel(persisted, lanesPath);
      const beforeFollowup = completedTurns;
      await reopened.handleIncomingEvent(
        bot.id,
        {
          ...event,
          eventId: `${event.eventId}_next`,
          messageId: `${event.messageId}_next`,
        },
        { trustedSubstituteRelay: true },
      );
      expect(
        persisted.findConversationByThread(bot.id, event.chatId, event.threadId!)?.agentId,
      ).toBe(replacement);
      await client.waitForAgentUpsert(replacement, (snapshot) => snapshot.status === "idle", 10000);
      await vi.waitFor(
        async () => {
          expect(completedTurns).toBe(beforeFollowup + 1);
          expect(fixture.daemon.agentManager.hasInFlightRun(replacement)).toBe(false);
          expect((await fixture.daemon.agentStorage.get(replacement))?.lastTurnOutcome).toBe(
            "completed",
          );
        },
        { timeout: 10000 },
      );
      expect(await readFile(oldPath)).toEqual(oldBytes);
      evidence.push({
        withLane,
        legacy: legacy.id,
        replacement,
        oldHistoryEntries: oldHistory.entries.length,
        newHistoryEntries: newHistory.entries.length,
        legacySha256: createHash("sha256").update(oldBytes).digest("hex"),
        persistedRoute: true,
        restoredReuse: true,
        completedFollowup: completedTurns === beforeFollowup + 1,
      });
    }
    expect(launches.length).toBe(4);
    expect(launches.every((item) => item.appId === "cli_local" && item.defaultAs === "bot")).toBe(
      true,
    );
    if (process.env.PASEO_LARK_LEGACY_EVIDENCE)
      await writeFile(
        process.env.PASEO_LARK_LEGACY_EVIDENCE,
        JSON.stringify({ port: fixture.port, evidence, launches }, null, 2),
      );
    console.log(JSON.stringify({ port: fixture.port, evidence, launches }));
  } finally {
    for (const channel of channels) await channel.stop();
    await client.close();
    await fixture.close();
    capture.mockRestore();
  }
}, 60000);
