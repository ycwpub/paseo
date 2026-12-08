import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import type { LarkTaskListScope } from "@getpaseo/protocol/messages";
import type { AgentManager, AgentManagerEvent, ManagedAgent } from "../../agent/agent-manager.js";
import { AgentRunState, type ForegroundPromptStart } from "../../agent/agent-run-state.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import type { AssistantStore } from "../../assistants/assistant-store.js";
import type { TeamStore } from "../../team/team-store.js";
import { createAgentMessageDeliveryStub } from "../../test-utils/session-stubs.js";
import { asInternals } from "../../test-utils/class-mocks.js";
import { FileBackedProjectRegistry } from "../../workspace-registry.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { LarkUserOAuthService } from "./lark-user-oauth-service.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";

vi.mock("@getpaseo/protocol/messages", () => import("../../../../../protocol/src/messages.js"));

async function fixture(allowAgents = false) {
  const evidenceDir = process.env.PASEO_TASK_SCOPE_EVIDENCE_DIR;
  if (evidenceDir) await mkdir(evidenceDir, { recursive: true });
  const home = await realpath(await mkdtemp(path.join(evidenceDir ?? os.tmpdir(), "lark-scope-")));
  const logger = pino({ level: "silent" });
  const projects = new FileBackedProjectRegistry(path.join(home, "projects/projects.json"), logger);
  const project = await projects.createForRoot({
    rootPath: home,
    kind: "non_git",
    displayName: "scope",
    timestamp: new Date().toISOString(),
  });
  const store = await LarkChannelStore.open({ paseoHome: home, logger });
  const bot = await store.configure({
    name: "scope",
    appId: "cli_scope",
    appSecret: "fixture",
    target: { kind: "workspace", cwd: home, workspaceId: null },
  });
  await store.setEnabled(bot.id, true);
  const messages = new Map<string, unknown>();
  let externalActions = 0;
  const unexpected = async () => {
    externalActions++;
    throw new Error("Unexpected external action");
  };
  const adapter: LarkChannelClientAdapter = {
    testConnection: async () => ({ openId: "ou_bot", appId: "cli_scope" }),
    startEvents: async () => ({ close() {} }),
    sendText: unexpected,
    replyToMessageInThread: unexpected,
    replyInThread: unexpected,
    listChatBots: async () => [],
    getMessage: async (_config, id) => messages.get(id) ?? null,
    getMessageAsUser: async (_config, id) => messages.get(id) ?? null,
    listChatMessages: async () => [...messages.values()],
    listChatMessagesAsUser: async () => [],
    listThreadMessages: async () => [],
    listBotChats: async () => [{ chatId: "chat", groupId: "chat", name: "scope" }],
  };
  let agentCreations = 0;
  const agents = new Map<string, ManagedAgent>();
  const lastMessages = new Map<string, string>();
  async function* stream(agentId: string, start?: ForegroundPromptStart) {
    const runs = new AgentRunState();
    const run = runs.createPendingRun(agentId);
    start?.bind(run);
    runs.settleForegroundStart(run, { status: "started", turnId: "fixture" });
    yield { type: "turn_started", provider: "claude", turnId: "fixture" } as const;
  }
  const service = await LarkChannelService.open({
    paseoHome: home,
    store,
    adapter,
    logger,
    agentManager: {
      subscribe: () => () => {},
      getAgent: (id: string) => agents.get(id) ?? null,
      getPendingPermissions: () => [],
      getLastAssistantMessage: async (id: string) => lastMessages.get(id) ?? null,
      hasInFlightRun: () => false,
      tryRunOutOfBand: async () => false,
      reloadStalePluginSession: async () => {},
      streamAgent: (...[id, _prompt, _options, start]: Parameters<AgentManager["streamAgent"]>) =>
        stream(id, start),
    } as unknown as AgentManager,
    agentStorage: { get: async () => null } as unknown as AgentStorage,
    agentMessages: createAgentMessageDeliveryStub(),
    createAgent: async () => {
      agentCreations++;
      if (!allowAgents) throw new Error("Unexpected Agent creation");
      const snapshot = {
        id: `agent-${agentCreations}`,
        lifecycle: "idle",
        provider: "claude",
        cwd: home,
        config: { provider: "claude", cwd: home },
        activeForegroundTurnId: null,
        persistence: null,
      } as ManagedAgent;
      agents.set(snapshot.id, snapshot);
      return {
        snapshot,
        liveSnapshot: snapshot,
        background: true,
        initialPromptStarted: false,
        initialPromptError: null,
      };
    },
    assistantStore: { initialize: async () => {}, get: () => null } as unknown as AssistantStore,
    teamStore: { initialize: async () => {}, get: () => null } as unknown as TeamStore,
    host: { emitStatusChanged() {} },
    userOAuthService: {
      getStatus: () => ({
        authorized: true,
        appId: "cli_scope",
        openId: "target",
        displayName: "target",
        email: null,
      }),
      getValidUserAccessToken: async () => "fixture",
    } as unknown as LarkUserOAuthService,
  });
  const common = {
    name: "scope",
    botId: bot.id,
    enabled: true,
    target: {
      kind: "workspace" as const,
      projectId: project.projectId,
      cwd: home,
      workspaceId: null,
    },
    audienceAllowRuleGroups: [
      {
        id: "allow",
        conversationRules: [
          { id: "chat", type: "group" as const, chatId: "chat", groupId: null, name: null },
        ],
        userRules: [
          { id: "user", type: "user_open_id" as const, openId: "sender", name: null, email: null },
        ],
      },
    ],
  };
  const incoming = (
    id: string,
    overrides: Partial<NormalizedLarkMessageEvent> = {},
  ): NormalizedLarkMessageEvent => ({
    eventId: `event:${id}`,
    messageId: id,
    chatId: "chat",
    chatType: "group",
    threadId: null,
    rootMessageId: null,
    openId: "sender",
    unionId: null,
    displayName: "sender",
    topicName: "",
    text: "blocked",
    senderType: "user",
    createTime: Date.now(),
    rawMessage: { message_id: id, content: '{"text":"blocked"}' },
    mentions: [],
    ...overrides,
  });
  return {
    home,
    service,
    common,
    incoming,
    botId: bot.id,
    messages,
    externalActions: () => externalActions,
    finish: async (agentId: string, text: string) => {
      lastMessages.set(agentId, text);
      const handler = asInternals<{
        handleAgentManagerEvent(event: AgentManagerEvent): Promise<void>;
      }>(service);
      const agent = agents.get(agentId)!;
      await handler.handleAgentManagerEvent({
        type: "agent_state",
        agent: { ...agent, lifecycle: "running" },
      });
      await handler.handleAgentManagerEvent({ type: "agent_state", agent });
    },
    agentCreations: () => agentCreations,
    close: async () => {
      await service.stop();
      if (!evidenceDir)
        await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    },
  };
}

function substituteInput(h: Awaited<ReturnType<typeof fixture>>) {
  const scan = {
    enabled: false,
    intervalMinutes: 30,
    lookbackMinutes: 60,
    excludeRecentMinutes: 10,
  };
  return {
    ...h.common,
    disclosure: { enabled: true, prompt: "" },
    customPrompt: "",
    delaySeconds: 3600,
    privateScan: scan,
    groupScan: scan,
    activeTimeRanges: [],
    allowlist: [],
    denylist: [],
  };
}

function rawIncoming(h: Awaited<ReturnType<typeof fixture>>, id: string, mentioned = false) {
  const raw = {
    message_id: id,
    chat_id: "chat",
    chat_type: "group",
    message_type: "text",
    create_time: String(Date.now() - 20 * 60_000),
    sender: { id: "sender", id_type: "open_id", sender_type: "user" },
    body: { content: JSON.stringify({ text: "blocked" }) },
    mentions: mentioned ? [{ key: "@_user_1", id: { open_id: "target" }, name: "target" }] : [],
  };
  h.messages.set(id, raw);
  return raw;
}

test("substitute backlog scans cannot execute unrelated realtime or scan processors", async () => {
  const h = await fixture();
  try {
    const base = {
      ...h.common,
      processingType: "bash" as const,
      bashScript: "printf unexpected",
      replyPrompt: "",
      realtime: { enabled: true, delaySeconds: 0 },
      scan: { enabled: false, intervalMinutes: 30, lookbackMinutes: 60, excludeRecentMinutes: 10 },
      context: { previousMessageCount: 0, followingMessageCount: 0 },
    };
    const realtime = await h.service.createGroupMessageProcessor(base);
    const scanning = await h.service.createGroupMessageProcessor({
      ...base,
      realtime: { enabled: false, delaySeconds: 0 },
      scan: { ...base.scan, enabled: true },
    });
    const mode = await h.service.createSubstituteMode({
      ...substituteInput(h),
      taskListScope: "group_whitelist",
      groupScan: { ...base.scan, enabled: true },
    });
    rawIncoming(h, "backlog");
    await h.service.scanSubstituteTasksNow(mode.id);
    await expect.poll(() => h.service.listSubstituteTasks(mode.id)[0]?.status).toBe("skipped");
    expect(h.service.listGroupMessageProcessorTasks(realtime.id)).toEqual([]);
    expect(h.service.listGroupMessageProcessorTasks(scanning.id)).toEqual([]);
    expect(h.service.listSubstituteTasks(mode.id)[0]).toMatchObject({
      source: "group_scan",
      status: "skipped",
    });
    await h.service.scanGroupMessageProcessorTasksNow(scanning.id);
    await expect
      .poll(() => h.service.listGroupMessageProcessorTasks(scanning.id)[0]?.status)
      .toBe("completed");
    expect(h.service.listGroupMessageProcessorTasks(scanning.id)[0]?.source).toBe("scan");
    expect(h.service.listGroupMessageProcessorTasks(realtime.id)).toEqual([]);
  } finally {
    await h.close();
  }
});

test.each(["group_scan", "group_listener"] as const)(
  "rejected %s retries finalize by scope and cannot fall into bot routing",
  async (source) => {
    const h = await fixture();
    try {
      const mode = await h.service.createSubstituteMode({
        ...substituteInput(h),
        taskListScope: "group_user_message_whitelist",
        messageDenylist: [{ id: "deny", type: "contains", value: "blocked" }],
      });
      const tasks = asInternals<{ substituteTaskStore: LarkSubstituteTaskStore }>(
        h.service,
      ).substituteTaskStore;
      const rawMessage = rawIncoming(h, "retry", true);
      const task = await tasks.enqueue(
        {
          modeId: mode.id,
          modeName: mode.name,
          botId: h.botId,
          source,
          chatId: "chat",
          chatName: "scope",
          messageId: "retry",
          senderOpenId: "sender",
          senderName: "sender",
          content: "blocked",
          rawMessage,
          scheduledAt: null,
        },
        new Date().toISOString(),
      );
      await tasks.bindDeliveryAuthority(task.id, task.messageId, {
        appId: "cli_scope",
        openId: "target",
        chatType: "group",
      });
      await tasks.markCompleted(task.id, "failed", new Date().toISOString(), "fixture failure");
      await h.service.retrySubstituteTasks([task.id], mode.id);
      await expect.poll(() => tasks.get(task.id)?.status).toBe("skipped");
      expect(tasks.get(task.id)?.error).toContain("黑名单");
      expect(tasks.isRecordingOnly(task.id)).toBe(true);
      expect(tasks.getDeliveryAuthority(task.id)).toBeNull();
      const diskPath = path.join(h.home, "channels/lark-substitute-tasks.json");
      const disk = JSON.parse(await readFile(diskPath, "utf8"));
      expect(disk.tasks[0]).toMatchObject({ id: task.id, status: "skipped", recordingOnly: true });
      expect(disk.deliveryAuthorities).toEqual({});
      await h.service.updateSubstituteMode(mode.id, { ...mode, taskListScope: "processed" });
      await tasks.markCompleted(task.id, "failed", new Date().toISOString(), "retry again");
      await h.service.retrySubstituteTasks([task.id], mode.id);
      await expect.poll(() => tasks.isRecordingOnly(task.id)).toBe(true);
      await expect.poll(() => tasks.list()).toEqual([]);
      expect(h.service.listSubstituteTasks(mode.id)).toEqual([]);
      expect(h.externalActions()).toBe(0);
      expect(h.agentCreations()).toBe(0);
      console.log("rejected retry physical evidence", source, diskPath);
    } finally {
      await h.close();
    }
  },
);

test.each([
  ["substitute", "processed", true, false],
  ["processor", "processed", true, false],
  ["substitute", "group_whitelist", true, true],
  ["processor", "group_whitelist", true, true],
  ["substitute", "group_user_message_whitelist", true, true],
  ["processor", "group_user_message_whitelist", true, true],
  ["substitute", "processed", false, true],
  ["processor", "processed", false, true],
] satisfies ["substitute" | "processor", LarkTaskListScope, boolean, boolean][])(
  "%s AI no-answer completion applies %s scope (semantic rejection: %s)",
  async (kind, taskListScope, semantic, visible) => {
    const h = await fixture(true);
    try {
      const rules = semantic
        ? [{ id: "semantic", type: "ai" as const, description: "irrelevant" }]
        : [];
      let ownerId: string;
      if (kind === "substitute") {
        const mode = await h.service.createSubstituteMode({
          ...substituteInput(h),
          taskListScope,
          delaySeconds: 0,
          target: { ...h.common.target, provider: "claude" },
          messageDenylist: rules,
        });
        ownerId = mode.id;
      } else {
        const processor = await h.service.createGroupMessageProcessor({
          ...h.common,
          taskListScope,
          processingType: "ai",
          replyPrompt: "Decide whether to answer.",
          target: { ...h.common.target, provider: "claude" },
          messageDenylist: rules,
          realtime: { enabled: true, delaySeconds: 0 },
          scan: {
            enabled: false,
            intervalMinutes: 30,
            lookbackMinutes: 60,
            excludeRecentMinutes: 10,
          },
          context: { previousMessageCount: 0, followingMessageCount: 0 },
        });
        ownerId = processor.id;
      }
      const list = () =>
        kind === "substitute"
          ? h.service.listSubstituteTasks(ownerId)
          : h.service.listGroupMessageProcessorTasks(ownerId);
      await h.service.handleIncomingEvent(
        h.botId,
        h.incoming("ai-noanswer", {
          eventId: kind === "substitute" ? "user-mention:ai-noanswer" : "event:ai-noanswer",
          mentions: [
            {
              key: "mention",
              name: "target",
              openId: "target",
              userId: null,
              appId: null,
              idType: "open_id",
            },
          ],
        }),
      );
      await expect.poll(() => list()[0]?.agentId).toBe("agent-1");
      const taskId = list()[0]!.id;
      await h.finish("agent-1", "<paseo-no-substitute-answer />");
      expect(list()).toHaveLength(visible ? 1 : 0);
      if (visible) {
        expect(list()[0]).toMatchObject({ id: taskId, status: "skipped", failureStage: null });
        expect(list()[0]?.error).toBe(semantic ? "AI 语义规则未通过" : null);
      }
      const diskPath = path.join(
        h.home,
        "channels",
        kind === "substitute" ? "lark-substitute-tasks.json" : "lark-group-processor-tasks.json",
      );
      const disk = JSON.parse(await readFile(diskPath, "utf8"));
      expect(disk.tasks).toHaveLength(1);
      expect(Boolean(disk.tasks[0].recordingOnly)).toBe(semantic);
      expect(Boolean(disk.tasks[0].hidden)).toBe(!visible);
      if (semantic && kind === "substitute") expect(disk.deliveryAuthorities).toEqual({});
      if (semantic && visible) {
        const reopened =
          kind === "substitute"
            ? await LarkSubstituteTaskStore.open(h.home)
            : await LarkGroupMessageProcessorTaskStore.open(h.home);
        expect(reopened.hasMessage(ownerId, "ai-noanswer")).toBe(false);
      }
      expect(h.externalActions()).toBe(0);
      console.log("AI no-answer physical evidence", kind, taskListScope, semantic, diskPath);
    } finally {
      await h.close();
    }
  },
);

test.each(["processed", "group_whitelist"] as const)(
  "group scan re-admits an AI-rejected message after rule edits in %s scope",
  async (taskListScope) => {
    const h = await fixture(true);
    try {
      rawIncoming(h, "scan-ai", true);
      const mode = await h.service.createSubstituteMode({
        ...substituteInput(h),
        taskListScope,
        delaySeconds: 0,
        target: { ...h.common.target, provider: "claude" },
        messageDenylist: [{ id: "semantic", type: "ai", description: "irrelevant" }],
        groupScan: {
          enabled: true,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 10,
        },
      });
      await h.service.scanSubstituteTasksNow(mode.id);
      const tasks = asInternals<{ substituteTaskStore: LarkSubstituteTaskStore }>(
        h.service,
      ).substituteTaskStore;
      await expect.poll(() => tasks.getForMessage(mode.id, "scan-ai")?.agentId).toBe("agent-1");
      const task = tasks.getForMessage(mode.id, "scan-ai")!;
      expect(task.source).toBe("group_scan");
      await h.finish("agent-1", "<paseo-no-substitute-answer />");
      expect(tasks.isRecordingOnly(task.id)).toBe(true);
      expect(tasks.hasMessage(mode.id, "scan-ai")).toBe(false);
      await h.service.updateSubstituteMode(mode.id, { ...mode, messageDenylist: [] });
      await h.service.scanSubstituteTasksNow(mode.id);
      await expect.poll(() => tasks.getForMessage(mode.id, "scan-ai")?.agentId).toBe("agent-2");
      expect(tasks.getForMessage(mode.id, "scan-ai")?.id).toBe(task.id);
      await h.finish("agent-2", "<paseo-no-substitute-answer />");
      expect(h.service.listSubstituteTasks(mode.id)[0]).toMatchObject({
        id: task.id,
        source: "group_scan",
        status: "skipped",
        error: null,
      });
      const diskPath = path.join(h.home, "channels/lark-substitute-tasks.json");
      const disk = JSON.parse(await readFile(diskPath, "utf8"));
      expect(disk.tasks).toHaveLength(1);
      expect(disk.tasks[0].recordingOnly).toBeUndefined();
      expect(disk.tasks[0].hidden).toBeUndefined();
      expect(h.externalActions()).toBe(0);
      console.log("AI scan readmission physical evidence", taskListScope, diskPath);
    } finally {
      await h.close();
    }
  },
);

test("processor scope persists skips, defaults stay quiet, and admitted redelivery promotes the same record", async () => {
  const h = await fixture();
  try {
    const base = {
      ...h.common,
      processingType: "bash" as const,
      bashScript: "printf scope",
      replyPrompt: "",
      realtime: { enabled: true, delaySeconds: 0 },
      scan: { enabled: false, intervalMinutes: 30, lookbackMinutes: 60, excludeRecentMinutes: 10 },
      context: { previousMessageCount: 0, followingMessageCount: 0 },
      messageDenylist: [{ id: "deny", type: "contains" as const, value: "blocked" }],
    };
    const quiet = await h.service.createGroupMessageProcessor(base);
    const retained = await h.service.createGroupMessageProcessor({
      ...base,
      taskListScope: "group_user_message_whitelist",
    });
    await h.service.handleIncomingEvent(h.botId, h.incoming("blocked"));
    expect(h.service.listGroupMessageProcessorTasks(quiet.id)).toEqual([]);
    const task = h.service.listGroupMessageProcessorTasks(retained.id)[0]!;
    expect(task).toMatchObject({
      status: "skipped",
      startedAt: null,
      agentId: null,
      failureStage: null,
    });
    expect(task.error).toContain("黑名单");
    expect(task).not.toHaveProperty("recordingOnly");
    await h.service.handleIncomingEvent(h.botId, h.incoming("blocked"));
    expect(h.service.listGroupMessageProcessorTasks(retained.id)).toHaveLength(1);
    const diskPath = path.join(h.home, "channels/lark-group-processor-tasks.json");
    const disk = JSON.parse(await readFile(diskPath, "utf8"));
    expect(disk.tasks[0]).toMatchObject({ id: task.id, status: "skipped", recordingOnly: true });
    const reopened = await LarkGroupMessageProcessorTaskStore.open(h.home);
    expect(reopened.hasMessage(retained.id, "blocked")).toBe(false);
    await h.service.updateGroupMessageProcessor(retained.id, { ...retained, messageDenylist: [] });
    await h.service.handleIncomingEvent(h.botId, h.incoming("blocked"));
    await expect
      .poll(() => h.service.listGroupMessageProcessorTasks(retained.id)[0]?.status)
      .toBe("completed");
    const completed = h.service.listGroupMessageProcessorTasks(retained.id)[0]!;
    expect(completed.id).toBe(task.id);
    expect(completed.bashResult).toEqual({ stdout: "scope", stderr: "", exitCode: 0 });
    const finalDisk = JSON.parse(await readFile(diskPath, "utf8"));
    expect(finalDisk.tasks[0].recordingOnly).toBeUndefined();
    expect(h.agentCreations()).toBe(0);
    console.log("processor physical task-store evidence", diskPath);
  } finally {
    await h.close();
  }
});

test("substitute scope persists no-trigger skips without claiming delivery or blocking later admission", async () => {
  const h = await fixture();
  try {
    const base = {
      ...h.common,
      disclosure: { enabled: true, prompt: "" },
      customPrompt: "",
      delaySeconds: 3600,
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
      activeTimeRanges: [],
      allowlist: [],
      denylist: [],
    };
    const quiet = await h.service.createSubstituteMode(base);
    await h.service.handleIncomingEvent(h.botId, h.incoming("unmentioned"));
    expect(h.service.listSubstituteTasks(quiet.id)).toEqual([]);
    await h.service.setSubstituteModeEnabled(quiet.id, false);
    const retained = await h.service.createSubstituteMode({
      ...base,
      taskListScope: "group_whitelist",
    });
    await h.service.handleIncomingEvent(h.botId, h.incoming("unmentioned"));
    const task = h.service.listSubstituteTasks(retained.id)[0]!;
    expect(task).toMatchObject({ status: "skipped", startedAt: null, agentId: null });
    expect(task.error).toContain("未触发");
    await h.service.handleIncomingEvent(h.botId, h.incoming("unmentioned"));
    expect(h.service.listSubstituteTasks(retained.id)).toHaveLength(1);
    const diskPath = path.join(h.home, "channels/lark-substitute-tasks.json");
    const disk = JSON.parse(await readFile(diskPath, "utf8"));
    expect(disk.tasks[0].recordingOnly).toBe(true);
    expect(disk.deliveryAuthorities).toEqual({});
    const reopened = await LarkSubstituteTaskStore.open(h.home);
    expect(reopened.hasMessage(retained.id, "unmentioned")).toBe(false);
    await h.service.handleIncomingEvent(
      h.botId,
      h.incoming("unmentioned", {
        mentions: [
          {
            key: "mention",
            name: "target",
            openId: "target",
            userId: null,
            appId: null,
            idType: "open_id",
          },
        ],
      }),
    );
    const promoted = h.service.listSubstituteTasks(retained.id)[0]!;
    expect(promoted).toMatchObject({ id: task.id, status: "pending", error: null });
    await h.service.handleIncomingEvent(
      h.botId,
      h.incoming("unmentioned", {
        mentions: [
          {
            key: "mention",
            name: "target",
            openId: "target",
            userId: null,
            appId: null,
            idType: "open_id",
          },
        ],
      }),
    );
    expect(h.service.listSubstituteTasks(retained.id)).toHaveLength(1);
    const finalDisk = JSON.parse(await readFile(diskPath, "utf8"));
    expect(finalDisk.tasks[0].recordingOnly).toBeUndefined();
    expect(finalDisk.deliveryAuthorities[task.id]).toMatchObject({
      appId: "cli_scope",
      openId: "target",
    });
    expect(h.agentCreations()).toBe(0);
    console.log("substitute physical task-store evidence", diskPath);
  } finally {
    await h.close();
  }
});

test.each([
  ["group_whitelist", "other", "blocked", true],
  ["group_user_whitelist", "other", "blocked", false],
  ["group_user_whitelist", "sender", "blocked", true],
  ["group_user_message_whitelist", "sender", "blocked", false],
] satisfies [LarkTaskListScope, string, string, boolean][])(
  "service records requested scope %s with user %s",
  async (taskListScope, openId, text, retained) => {
    const h = await fixture();
    try {
      const processor = await h.service.createGroupMessageProcessor({
        ...h.common,
        taskListScope,
        processingType: "bash",
        bashScript: "printf unexpected",
        replyPrompt: "",
        messageAllowlist: [{ id: "msg", type: "equals", value: "allowed" }],
        realtime: { enabled: true, delaySeconds: 0 },
        scan: {
          enabled: false,
          intervalMinutes: 30,
          lookbackMinutes: 60,
          excludeRecentMinutes: 10,
        },
        context: { previousMessageCount: 0, followingMessageCount: 0 },
      });
      await h.service.handleIncomingEvent(h.botId, h.incoming("stage", { openId, text }));
      expect(h.service.listGroupMessageProcessorTasks(processor.id)).toHaveLength(retained ? 1 : 0);
      expect(h.agentCreations()).toBe(0);
    } finally {
      await h.close();
    }
  },
);

test("semantic group denial stays rejected: default is quiet and broader scope records a reason", async () => {
  const h = await fixture();
  try {
    const mode = await h.service.createSubstituteMode({
      ...h.common,
      disclosure: { enabled: true, prompt: "" },
      customPrompt: "",
      delaySeconds: 3600,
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
      activeTimeRanges: [],
      allowlist: [],
      denylist: [],
      audienceDenyRuleGroups: [
        {
          id: "deny",
          conversationRules: [
            { id: "semantic", type: "group_ai_category", description: "non-work group" },
          ],
          userRules: [{ id: "all", type: "all_users" }],
        },
      ],
    });
    const classifier = vi
      .spyOn(
        asInternals<{
          runGroupCategoryAdmission(...args: unknown[]): Promise<boolean>;
        }>(h.service),
        "runGroupCategoryAdmission",
      )
      .mockResolvedValue(false);
    const incoming = h.incoming("semantic", {
      mentions: [
        {
          key: "mention",
          name: "target",
          openId: "target",
          userId: null,
          appId: null,
          idType: "open_id",
        },
      ],
    });
    await h.service.handleIncomingEvent(h.botId, incoming);
    expect(h.service.listSubstituteTasks(mode.id)).toEqual([]);
    await h.service.updateSubstituteMode(mode.id, {
      ...mode,
      taskListScope: "group_user_message_whitelist",
    });
    await h.service.handleIncomingEvent(h.botId, incoming);
    expect(classifier).toHaveBeenCalledTimes(2);
    expect(classifier.mock.calls[1]?.[0]).toMatchObject({ groupDenyRules: ["non-work group"] });
    expect(h.service.listSubstituteTasks(mode.id)[0]).toMatchObject({
      status: "skipped",
      error: "AI 群分类未通过",
      agentId: null,
      startedAt: null,
    });
    const disk = JSON.parse(
      await readFile(path.join(h.home, "channels/lark-substitute-tasks.json"), "utf8"),
    );
    expect(disk.tasks[0]).toMatchObject({ status: "skipped", recordingOnly: true });
    expect(disk.deliveryAuthorities).toEqual({});
    expect(h.agentCreations()).toBe(0);
  } finally {
    await h.close();
  }
});

test("recording skips never overwrite a pending substitute task and promotion retains lane coalescing", async () => {
  const h = await fixture();
  try {
    const store = await LarkSubstituteTaskStore.open(h.home);
    const input = {
      modeId: "mode",
      modeName: "scope",
      botId: h.botId,
      source: "group_listener" as const,
      chatId: "chat",
      chatName: null,
      messageId: "pending",
      senderOpenId: "sender",
      senderName: null,
      content: "pending",
      scheduledAt: "2026-12-09T13:00:00Z",
    };
    const pending = await store.enqueue(input, "2026-12-09T12:00:00Z");
    const skipped = await store.enqueue(
      { ...input, messageId: "skipped", content: "skipped", scheduledAt: null },
      "2026-12-09T12:00:01Z",
      "not admitted",
    );
    expect(store.get(pending.id)).toMatchObject({
      messageId: "pending",
      content: "pending",
      status: "pending",
    });
    expect(store.list()).toHaveLength(2);
    const promoted = await store.enqueue(
      { ...input, messageId: skipped.messageId, content: "admitted" },
      "2026-12-09T12:00:02Z",
    );
    expect(promoted).toMatchObject({
      id: pending.id,
      messageId: "skipped",
      content: "admitted",
      status: "pending",
    });
    expect(store.list()).toHaveLength(1);
    expect(store.hasMessage("mode", "skipped")).toBe(true);
  } finally {
    await h.close();
  }
});
