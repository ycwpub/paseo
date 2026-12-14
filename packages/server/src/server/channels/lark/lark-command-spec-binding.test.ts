import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import { AgentManager } from "../../agent/agent-manager.js";
import { AgentStorage } from "../../agent/agent-storage.js";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import type { PluginSessionsRuntime } from "../../plugins/agent-tools.js";
import { createTestAgentClient } from "../../test-utils/fake-agent-client.js";
import { createPersistedProjectRecord } from "../../workspace-registry.js";
import { withLarkAgentBotSessions } from "./lark-agent-bot-binding.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import { commandIdentity } from "./lark-command-config.js";
import {
  larkCommandNativeRunner,
  type LarkCommandNativeHost,
} from "./lark-command-native-runner.js";
import { LarkCommandRuntime } from "./lark-command-runtime.js";
import { LarkCommandStore } from "./lark-command-store.js";

test.each(["legacy", "identity-only", "user"] as const)(
  "native command %s passes labels through the real bot session protection wrapper",
  async (identityType) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "command-spec-binding-"));
    const logger = pino({ level: "silent" });
    const bots = await LarkChannelStore.open({ paseoHome: home, logger });
    const configured = await bots.configure({
      appId: "cli_original",
      appSecret: "test-secret",
      domain: "feishu",
    });
    await bots.setEnabled(configured.id, true);
    const bot = bots.getBot(configured.id)!;
    const pluginRuntime: PluginSessionsRuntime = {
      openSession: async (request) => ({
        ...request,
        env: { HOME: home },
        tools: [],
        mcpServerOwners: {},
      }),
      sessionLaunched: () => {},
      sessionLaunchFailed: () => {},
      refreshSession: async () => ({ stale: false }),
      sessionTools: () => [],
      closeSession: () => {},
      callTool: async () => {
        throw new Error("No tools in this adapter");
      },
    };
    const getBot = vi.fn((id: string) => bots.getBot(id));
    const sessions = withLarkAgentBotSessions(pluginRuntime, getBot);
    const client = createTestAgentClient("claude");
    const createSession = vi.spyOn(client, "createSession");
    const manager = new AgentManager({
      clients: { claude: client },
      registry: new AgentStorage(path.join(home, "agents"), logger),
      logger,
      pluginSessions: sessions,
    });
    const created: string[] = [];
    const createAgent: BoundCreateAgentCommand = async (input) => {
      if (input.kind !== "mcp") throw new Error("Expected native MCP creation");
      const agent = await manager.createAgent(
        { provider: input.provider, cwd: input.cwd!, ...input.config },
        undefined,
        {
          workspaceId: input.workspaceId ?? "workspace",
          labels: input.labels,
          background: input.background,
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
    const lookupBot = vi.fn((id: string) => bots.getBot(id));
    const host: LarkCommandNativeHost = {
      paseoHome: home,
      manager,
      createAgent,
      getBot: lookupBot,
      getStoredAgent: async () => null,
      ensureLoaded: async () => {},
      getProject: async () =>
        createPersistedProjectRecord({
          projectId: "project",
          rootPath: home,
          kind: "non_git",
          displayName: "Test",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }),
      validateAgentConfiguration: async () => [],
      resolve: (_config, prompt, labels) => ({
        provider: "claude",
        model: "sonnet",
        modeId: "bypassPermissions",
        thinkingOptionId: "high",
        cwd: home,
        workspaceId: null,
        projectId: "project",
        initialPrompt: prompt,
        labels,
      }),
      attachments: async (input) => ({
        event: input.event,
        attachments: [],
        images: [],
        statuses: [],
        uploadedImages: [],
      }),
    };
    const runner = larkCommandNativeRunner(host);
    const runtime = new LarkCommandRuntime({
      store: new LarkCommandStore(home),
      validate: runner.validate,
      changed: () => {},
      run: runner.run,
      cancel: async (id) => {
        await manager.cancelAgentRun(id);
      },
      reply: async () => "sent",
      captureIdentity: (config) => ({
        read: commandIdentity(config),
        reply: commandIdentity(config),
        configUpdatedAt: config.updatedAt,
        readUserId: "self",
        replyUserId: "self",
        readAccountVersion: 1,
        replyAccountVersion: 1,
        readRegion: "feishu",
        replyRegion: "feishu",
      }),
      verifyIdentity: async () => {},
    });
    try {
      await runtime.initialize();
      const config = await runtime.create({
        ...(identityType === "legacy"
          ? { botId: bot.id }
          : {
              identity:
                identityType === "user"
                  ? { type: "user" as const, accountId: "personal" }
                  : { type: "bot" as const, botId: bot.id },
            }),
        command: "c1",
        name: "Task",
        description: "",
        prompt: "Read only",
        enabled: true,
        target: { kind: "workspace", cwd: home, projectId: "project", workspaceId: null },
      });
      await runtime.execute(config, {
        eventId: "event",
        messageId: "message",
        chatId: "chat",
        openId: "self",
        displayName: "Self",
        topicName: "",
        unionId: null,
        text: "request",
        rootMessageId: null,
        threadId: null,
        createTime: Date.now(),
      });
      expect(runtime.store.listExecutions()[0]).toMatchObject({ status: "completed", error: null });
      expect(created).toHaveLength(1);
      expect(createSession).toHaveBeenCalledOnce();
      const agent = manager.getAgent(created[0]!)!;
      expect(agent.labels["lark.commandIdentity"]).toBe(
        identityType === "user" ? "user:personal" : `bot:${bot.id}`,
      );
      const env = createSession.mock.calls[0]![1]!.env!;
      if (commandIdentity(config).type === "bot") {
        expect(agent.labels).toMatchObject({
          "lark.botId": bot.id,
          "paseo.lark.botId": bot.id,
          "paseo.lark.appId": "cli_original",
        });
        expect(lookupBot.mock.calls.map(([id]) => id)).toEqual([bot.id]);
        expect(getBot.mock.calls.every(([id]) => id === bot.id)).toBe(true);
        expect(env.LARKSUITE_CLI_PROFILE).toBe("cli_original");
        const profile = JSON.parse(
          await readFile(path.join(env.LARKSUITE_CLI_CONFIG_DIR!, "config.json"), "utf8"),
        );
        expect(profile.currentApp).toBe("cli_original");
        expect(profile.apps[0].appId).toBe("cli_original");
        expect(await readFile(profile.apps[0].appSecret.id, "utf8")).toBe("test-secret");
      } else {
        expect(agent.labels["lark.botId"]).toBeUndefined();
        expect(agent.labels["paseo.lark.botId"]).toBeUndefined();
        expect(agent.labels["paseo.lark.appId"]).toBeUndefined();
        expect(env.LARKSUITE_CLI_PROFILE).toBeUndefined();
        expect(env.LARKSUITE_CLI_CONFIG_DIR).toBeUndefined();
        expect(lookupBot).not.toHaveBeenCalled();
        expect(getBot).not.toHaveBeenCalled();
      }
    } finally {
      await runtime.stop();
      await Promise.all(created.map((id) => manager.closeAgent(id)));
      await manager.flush();
      await rm(home, { recursive: true, force: true });
    }
  },
);
