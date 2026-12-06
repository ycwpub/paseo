import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { AgentManager } from "../../agent/agent-manager.js";
import { AgentStorage } from "../../agent/agent-storage.js";
import { buildStoredAgentPayload } from "../../agent/agent-projections.js";
import { AgentDirectory } from "../../agent/directory.js";
import { createAgentCommand } from "../../agent/create-agent/create.js";
import type { AssistantStore } from "../../assistants/assistant-store.js";
import type { TeamStore } from "../../team/team-store.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import {
  createAgentMessageDeliveryStub,
  createProviderSnapshotManagerStub,
} from "../../test-utils/session-stubs.js";
import {
  createPersistedWorkspaceRecord,
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
} from "../../workspace-registry.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type { LarkUserOAuthService } from "./lark-user-oauth-service.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function createHarness(existingBackground?: boolean) {
  const home = await mkdtemp(path.join(tmpdir(), "lark-project-visibility-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const logger = createTestLogger();
  const storage = new AgentStorage(path.join(home, "agents"), logger);
  const projects = new FileBackedProjectRegistry(path.join(home, "projects.json"), logger);
  const workspaces = new FileBackedWorkspaceRegistry(path.join(home, "workspaces.json"), logger);
  const project = await projects.createForRoot({
    rootPath: home,
    kind: "non_git",
    displayName: "任务 Project",
    timestamp: new Date().toISOString(),
  });
  async function createWorkspace(background: boolean, title: string) {
    const workspaceId = `ws-${(await workspaces.listAll()).length}`;
    const now = new Date().toISOString();
    await workspaces.upsert(
      createPersistedWorkspaceRecord({
        workspaceId,
        projectId: project.projectId,
        cwd: home,
        kind: "local_checkout",
        displayName: title,
        title,
        background,
        createdAt: now,
        updatedAt: now,
      }),
    );
    return workspaceId;
  }
  const existingWorkspaceId =
    existingBackground === undefined
      ? null
      : await createWorkspace(existingBackground, "既有工作区");
  const prompts: string[] = [];
  const manager = new AgentManager({
    clients: createTestAgentClients({
      onStartTurn: (prompt) => prompts.push(String(prompt)),
    }),
    registry: storage,
    logger,
  });
  cleanups.push(async () => {
    manager.prepareForShutdown();
    await Promise.all(manager.listAgents().map((agent) => manager.closeAgent(agent.id)));
    await manager.flushForShutdown();
    await storage.flush();
  });
  const target = {
    kind: "workspace" as const,
    provider: "claude",
    model: null,
    cwd: home,
    workspaceId: existingWorkspaceId,
    projectId: project.projectId,
  };
  const store = await LarkChannelStore.open({ paseoHome: home, logger });
  const bot = await store.configure({ appId: "cli_visibility", appSecret: "test", target });
  await store.setEnabled(bot.id, true);
  const rawMessage = {
    message_id: "om_visibility",
    chat_id: "oc_visibility",
    msg_type: "text",
    create_time: String(Date.now() - 20 * 60 * 1000),
    sender: { id: "ou_user", id_type: "open_id", sender_type: "user", name: "测试用户" },
    body: { content: '{"text":"请排查发布失败"}' },
  };
  const adapter = {
    testConnection: async () => ({ appId: "cli_visibility", openId: "ou_bot" }),
    startEvents: async () => ({ close() {} }),
    listBotChats: async () => [
      { groupId: "group-visibility", chatId: "oc_visibility", name: "测试群" },
    ],
    listChatMessages: async () => [rawMessage],
    listChatBots: async () => [],
    getMessage: async () => rawMessage,
    sendText: async () => undefined,
    replyToMessageInThread: async () => ({ threadId: "omt_reply", messageId: "om_reply" }),
    replyInThread: async () => ({ threadId: "omt_reply", messageId: "om_reply" }),
  } as LarkChannelClientAdapter;
  const service = await LarkChannelService.open({
    paseoHome: home,
    store,
    adapter,
    logger,
    host: { emitStatusChanged() {} },
    agentManager: manager,
    agentStorage: storage,
    agentMessages: createAgentMessageDeliveryStub(),
    assistantStore: { initialize: async () => {}, get: () => null } as unknown as AssistantStore,
    teamStore: { initialize: async () => {}, get: () => null } as unknown as TeamStore,
    userOAuthService: {
      getStatus: () => ({
        authorized: true,
        openId: "ou_user",
        appId: "cli_visibility",
        scope: "im:message.group_msg:get_as_user im:message:readonly",
      }),
      getValidUserAccessToken: async () => "test-user-token",
    } as unknown as LarkUserOAuthService,
    createAgent: (input) =>
      createAgentCommand(
        {
          agentManager: manager,
          agentStorage: storage,
          logger,
          paseoHome: home,
          projectRegistry: projects,
          workspaceRegistry: workspaces,
          providerSnapshotManager: createProviderSnapshotManagerStub().manager,
          ensureWorkspaceForCreate: async (cwd, context, intent) => {
            expect(cwd).toBe(home);
            expect(intent?.projectId).toBe(project.projectId);
            return createWorkspace(intent?.background ?? false, context?.prompt ?? "");
          },
        },
        input,
      ),
  });
  cleanups.push(async () => service.stop());
  const processor = await service.createGroupMessageProcessor({
    name: "Project 可见性",
    enabled: true,
    botId: bot.id,
    target,
    realtime: { enabled: true, delaySeconds: 0 },
    scan: { enabled: true, intervalMinutes: 30, lookbackMinutes: 60, excludeRecentMinutes: 10 },
    context: { previousMessageCount: 0, followingMessageCount: 0 },
    replyPrompt: "请回答当前问题",
    autoArchiveAgent: false,
    audienceAllowRuleGroups: [
      {
        id: "allow-users",
        conversationRules: [{ id: "groups", type: "all_groups" }],
        userRules: [{ id: "users", type: "all_users" }],
      },
    ],
  });
  const event: NormalizedLarkMessageEvent = {
    eventId: "evt_visibility",
    messageId: rawMessage.message_id,
    chatId: rawMessage.chat_id,
    chatType: "group",
    threadId: null,
    rootMessageId: null,
    openId: "ou_user",
    unionId: null,
    senderType: "user",
    senderAppId: null,
    displayName: "测试用户",
    topicName: "发布失败",
    text: "请排查发布失败",
    createTime: Date.now(),
    mentions: [],
    rawMessage,
  };
  async function readCreatedAgent() {
    await vi.waitFor(() =>
      expect(service.listGroupMessageProcessorTasks(processor.id)[0]?.agentId).toEqual(
        expect.any(String),
      ),
    );
    const task = service.listGroupMessageProcessorTasks(processor.id)[0]!;
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    expect(prompts[0]).toContain("请排查发布失败");
    await manager.flushForShutdown();
    await storage.flush();
    // Reload from disk to verify the durable discovery path, not only the live snapshot.
    const reloadedStorage = new AgentStorage(path.join(home, "agents"), logger);
    const reloadedWorkspaces = new FileBackedWorkspaceRegistry(
      path.join(home, "workspaces.json"),
      logger,
    );
    const agent = (await reloadedStorage.get(task.agentId!))!;
    const workspace = (await reloadedWorkspaces.get(agent.workspaceId!))!;
    const directory = new AgentDirectory({
      storage: reloadedStorage,
      manager: { listAgents: () => [] },
      workspaces: reloadedWorkspaces,
      projectLive: async () => {
        throw new Error("该查询只读取已落盘 Agent");
      },
      projectStored: (record) =>
        buildStoredAgentPayload(record, ["claude"], (_provider, options) => options ?? {}),
      isProviderVisible: () => true,
      isStoredProviderAvailable: () => true,
    });
    return { agent, workspace, directory, task };
  }
  return { service, processor, bot, event, project, existingWorkspaceId, readCreatedAgent };
}

test("realtime group tasks persist a visible Agent and workspace under their target Project", async () => {
  const h = await createHarness();
  await h.service.handleIncomingEvent(h.bot.id, h.event);
  const { agent, workspace, directory } = await h.readCreatedAgent();
  expect(agent.background).not.toBe(true);
  expect(workspace).toMatchObject({
    projectId: h.project.projectId,
    background: false,
  });
  expect((await directory.list()).map((entry) => entry.id)).toEqual([agent.id]);
});

test("scanned group tasks are discoverable without enabling background visibility", async () => {
  const h = await createHarness();
  await expect(h.service.scanGroupMessageProcessorTasksNow(h.processor.id)).resolves.toEqual({
    scannedProcessorCount: 1,
  });
  const { agent, workspace, directory, task } = await h.readCreatedAgent();
  expect(task.source).toBe("scan");
  expect(agent.background).not.toBe(true);
  expect(workspace).toMatchObject({ projectId: h.project.projectId, background: false });
  expect((await directory.list()).map((entry) => entry.id)).toEqual([agent.id]);
});

test("retry creates a visible Agent on the same failed group task", async () => {
  const h = await createHarness();
  await h.service.updateGroupMessageProcessor(h.processor.id, {
    ...h.processor,
    replyPrompt: "{{unknown_visibility_variable}}",
  });
  await h.service.handleIncomingEvent(h.bot.id, h.event);
  await vi.waitFor(() =>
    expect(h.service.listGroupMessageProcessorTasks(h.processor.id)[0]?.status).toBe("failed"),
  );
  const failed = h.service.listGroupMessageProcessorTasks(h.processor.id)[0]!;
  expect(failed).toMatchObject({ status: "failed", agentId: null });
  await h.service.updateGroupMessageProcessor(h.processor.id, h.processor);
  expect(await h.service.retryGroupMessageProcessorTasks(h.processor.id, [failed.id])).toEqual([
    failed.id,
  ]);
  const { agent, workspace, directory, task } = await h.readCreatedAgent();
  expect(task.id).toBe(failed.id);
  expect(h.service.listGroupMessageProcessorTasks(h.processor.id)).toHaveLength(1);
  expect(agent.background).not.toBe(true);
  expect(workspace).toMatchObject({ projectId: h.project.projectId, background: false });
  expect((await directory.list()).map((entry) => entry.id)).toEqual([agent.id]);
});

test.each([
  { background: false, visibleCount: 1 },
  { background: true, visibleCount: 0 },
])(
  "group tasks preserve an existing workspace's background=$background setting",
  async ({ background, visibleCount }) => {
    const h = await createHarness(background);
    await h.service.handleIncomingEvent(h.bot.id, h.event);
    const { agent, workspace, directory } = await h.readCreatedAgent();
    expect(agent.background).not.toBe(true);
    expect(agent.workspaceId).toBe(h.existingWorkspaceId);
    expect(workspace).toMatchObject({
      projectId: h.project.projectId,
      background,
      title: "既有工作区",
    });
    expect(await directory.list()).toHaveLength(visibleCount);
    expect((await directory.list({ includeBackground: true })).map((entry) => entry.id)).toEqual([
      agent.id,
    ]);
  },
);
