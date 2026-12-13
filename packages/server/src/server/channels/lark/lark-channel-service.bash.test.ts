import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { describe, expect, test } from "vitest";
import { AgentManager } from "../../agent/agent-manager.js";
import { AgentStorage } from "../../agent/agent-storage.js";
import { CodexAppServerAgentClient } from "../../agent/providers/codex-app-server-agent.js";
import type { AssistantStore } from "../../assistants/assistant-store.js";
import type { TeamStore } from "../../team/team-store.js";
import { createAgentMessageDeliveryStub } from "../../test-utils/session-stubs.js";
import { asInternals } from "../../test-utils/class-mocks.js";
import { normalizeLarkApiMessage, type NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import { FileBackedProjectRegistry } from "../../workspace-registry.js";
import type { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";
import type {
  LarkGroupMessageProcessor,
  LarkGroupMessageProcessorTask,
} from "@getpaseo/protocol/messages";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import { ProjectAutoArchiveSettings } from "../../project/project-auto-archive.js";
import { createProjectAutoArchive } from "../../project/project-auto-archive-service.js";
import type { LarkSubstituteBotLoopGuard } from "./lark-substitute-bot-loop-guard.js";

async function fixture(
  script: string,
  managed = false,
  admission?: {
    run: (prompt: string) => Promise<{ finalText: string; canceled?: boolean }>;
    cancel?: () => void;
    manager?: AgentManager;
    storage?: AgentStorage;
    create?: BoundCreateAgentCommand;
    sharedProjectArchive?: boolean;
  },
  sharedProjectArchive = false,
) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "lark-service-bash-")));
  const logger = pino({ level: "silent" });
  const projects = new FileBackedProjectRegistry(path.join(home, "projects/projects.json"), logger);
  const project = managed
    ? await projects.createDirectoryless({
        displayName: "Bash",
        timestamp: new Date().toISOString(),
      })
    : await projects.createForRoot({
        rootPath: home,
        kind: "non_git",
        displayName: "Bash",
        timestamp: new Date().toISOString(),
      });
  const store = await LarkChannelStore.open({ paseoHome: home, logger });
  const projectArchiveSettings =
    admission?.sharedProjectArchive || sharedProjectArchive
      ? new ProjectAutoArchiveSettings({ paseoHome: home, projects })
      : undefined;
  let projectArchiveService: ReturnType<typeof createProjectAutoArchive> | undefined;
  const bot = await store.configure({
    name: "Bash bot",
    appId: "cli_test",
    appSecret: "fixture",
    target: { kind: "workspace", cwd: home, workspaceId: null },
  });
  await store.setEnabled(bot.id, true);
  const messages = new Map<string, unknown>();
  const sent: string[] = [];
  let agentCreations = 0;
  const agentInputs: Parameters<BoundCreateAgentCommand>[0][] = [];
  const adapter: LarkChannelClientAdapter = {
    testConnection: async () => ({ openId: "ou_bot", appId: "cli_test" }),
    startEvents: async () => ({ close() {} }),
    sendText: async (_config, _chat, text) => {
      sent.push(text);
    },
    replyToMessageInThread: async () => {
      throw new Error("Unexpected Bash reply");
    },
    replyInThread: async () => {
      throw new Error("Unexpected Bash reply");
    },
    listChatBots: async () => [],
    getMessage: async (_config, id) => messages.get(id) ?? null,
    getMessageAsUser: async () => null,
    listChatMessages: async () => [...messages.values()],
    listChatMessagesAsUser: async () => [],
    listThreadMessages: async () => [],
    listBotChats: async () => [{ groupId: "chat", chatId: "chat", name: "群" }],
    addBotToChat: async () => {},
  };
  const service = await LarkChannelService.open({
    paseoHome: home,
    store,
    adapter,
    logger,
    agentManager:
      admission?.manager ??
      ({
        subscribe: () => () => {},
        getAgent: () => null,
        getPendingPermissions: () => [],
        runAgent: async (_id: string, prompt: string) => admission?.run(prompt),
        cancelAgentRun: async () => {
          admission?.cancel?.();
        },
      } as unknown as AgentManager),
    agentStorage: admission?.storage ?? ({} as AgentStorage),
    agentMessages: createAgentMessageDeliveryStub(),
    createAgent: async (input) => {
      agentCreations++;
      agentInputs.push(input);
      if (admission?.create) return await admission.create(input);
      if (admission)
        return {
          snapshot: { id: `filter-${agentCreations}`, workspaceId: null },
        } as Awaited<ReturnType<BoundCreateAgentCommand>>;
      throw new Error("Bash must not create Agent");
    },
    assistantStore: { initialize: async () => {}, get: () => null } as unknown as AssistantStore,
    teamStore: { initialize: async () => {}, get: () => null } as unknown as TeamStore,
    host: { emitStatusChanged() {} },
    projectArchiveSettings,
    requestProjectArchiveSweep: () => projectArchiveService?.requestSweep(),
  });
  if (projectArchiveSettings && admission?.storage && admission.manager) {
    const { storage, manager } = admission;
    projectArchiveService = createProjectAutoArchive({
      records: async () => {
        await storage.flush();
        return storage.listActive();
      },
      projectFor: async () => project.projectId,
      readPolicy: (id) => projectArchiveSettings.read(id),
      isProtected: (id) => service.isProjectAutoArchiveProtected(id),
      archive: (record, revalidate) => manager.archiveAgentIfUnchanged(record, revalidate),
      logger,
    });
    projectArchiveService.start();
  }
  const processor = await service.createGroupMessageProcessor({
    name: "Bash",
    botId: bot.id,
    enabled: true,
    processingType: "bash",
    bashScript: script,
    replyPrompt: "",
    target: { kind: "workspace", projectId: project.projectId, cwd: home, workspaceId: null },
    realtime: { enabled: true, delaySeconds: 0 },
    scan: { enabled: true, intervalMinutes: 30, lookbackMinutes: 60, excludeRecentMinutes: 0 },
    context: { previousMessageCount: 0, followingMessageCount: 0 },
  });
  const send = async (id: string, overrides: Partial<NormalizedLarkMessageEvent> = {}) => {
    const rawMessage = {
      message_id: id,
      chat_id: "chat",
      chat_type: "group",
      message_type: "text",
      create_time: String(Date.now()),
      sender: { id: "ou_human", id_type: "open_id", sender_type: "user" },
      body: { content: JSON.stringify({ text: "hello ' $HOME $(touch injected)" }) },
      root_id: overrides.rootMessageId,
      thread_id: overrides.threadId,
    };
    messages.set(id, rawMessage);
    await asInternals<{
      handleIncomingEvent(botId: string, event: NormalizedLarkMessageEvent): Promise<void>;
    }>(service).handleIncomingEvent(bot.id, {
      eventId: `evt-${id}`,
      messageId: id,
      chatId: "chat",
      chatType: "group",
      threadId: null,
      rootMessageId: null,
      openId: "ou_human",
      unionId: null,
      displayName: "人",
      topicName: "",
      text: "hello ' $HOME $(touch injected)",
      senderType: "user",
      senderAppId: null,
      createTime: Date.now(),
      rawMessage,
      mentions: [],
      ...overrides,
    });
  };
  const tasks = () => service.listGroupMessageProcessorTasks(processor.id);
  const taskForMessage = (id: string) => tasks().find((task) => task.messageId === id);
  const taskForId = (id: string) => tasks().find((task) => task.id === id);
  const close = async () => {
    await projectArchiveService?.close();
    await service.stop();
    await rm(home, { recursive: true, force: true });
  };
  return {
    home,
    service,
    processor,
    messages,
    send,
    tasks,
    taskForMessage,
    taskForId,
    close,
    sent,
    agentCreations: () => agentCreations,
    agentInputs,
    projectArchiveSettings,
    projectId: project.projectId,
  };
}

describe("Bash group processor service", () => {
  test.each([
    { source: "listener", ruleAgent: false },
    { source: "scan", ruleAgent: false },
    { source: "listener", ruleAgent: true },
    { source: "scan", ruleAgent: true },
  ] as const)(
    "Bash through $source neither consumes nor obeys the topic dialogue budget (AI rules=$ruleAgent)",
    async ({ source, ruleAgent }) => {
      const h = await fixture(
        "printf executed >> executions\nprintf bash-output",
        false,
        ruleAgent ? { run: async () => ({ finalText: '{"proceed":true}' }) } : undefined,
      );
      try {
        await h.service.updateGroupMessageProcessor(h.processor.id, {
          ...h.processor,
          maxBotDialogueRounds: 1,
          realtime: { enabled: source === "listener", delaySeconds: 0 },
          target: { ...h.processor.target, provider: "codex" },
          messageAllowlist: ruleAgent
            ? [{ id: "ai-allow", type: "ai", description: "工作问题" }]
            : [],
          autoArchiveAgent: false,
        });
        const guard = asInternals<{ botLoopGuard: LarkSubstituteBotLoopGuard }>(
          h.service,
        ).botLoopGuard;
        for (const index of [0, 1, 2]) {
          const id = `bash-budget-${index}`;
          await h.send(id, { rootMessageId: "shared-topic" });
          if (source === "scan") await h.service.scanGroupMessageProcessorTasksNow(h.processor.id);
          await expect.poll(() => h.taskForMessage(id)?.status).toBe("completed");
          expect(h.taskForMessage(id)?.bashResult).toMatchObject({
            stdout: "bash-output",
            exitCode: 0,
          });
          const event = normalizeLarkApiMessage(h.messages.get(id), "chat")!;
          expect(
            guard.claimBotReply({ ...event, messageId: `ai-${index}` }, Date.now(), {
              botId: "cli_test",
              maxReplies: 1,
            }),
          ).toMatchObject({ allowed: index === 0, count: 1 });
        }
        expect(await readFile(path.join(h.home, "executions"), "utf8")).toBe(
          "executedexecutedexecuted",
        );
        const persisted = JSON.parse(
          await readFile(path.join(h.home, "channels/lark-group-processor-tasks.json"), "utf8"),
        );
        expect(persisted.tasks).toHaveLength(3);
        for (const task of persisted.tasks)
          expect(task).toMatchObject({
            status: "completed",
            source,
            processingType: "bash",
            bashResult: { stdout: "bash-output", exitCode: 0 },
          });
        expect(h.agentCreations()).toBe(ruleAgent ? 3 : 0);
      } finally {
        await h.close();
      }
    },
  );

  test.each([false, true])(
    "running Bash settles paused after Project policy changes (enabled=%s)",
    async (enabled) => {
      const h = await fixture(
        "printf ready > started\nwhile [ ! -f continue ]; do sleep 0.02; done\nprintf output > result",
        false,
        undefined,
        true,
      );
      try {
        await h.projectArchiveSettings!.save(
          h.projectId,
          { enabled, days: 1, action: "delete" },
          async () => {},
        );
        await h.send("running-policy");
        await expect
          .poll(async () => {
            try {
              return await readFile(path.join(h.home, "started"), "utf8");
            } catch {
              return "";
            }
          })
          .toBe("ready");
        const task = h.taskForMessage("running-policy")!;
        expect(task.status).toBe("running");
        await h.projectArchiveSettings!.save(
          h.projectId,
          { enabled, days: 2, action: "delete" },
          async () => {},
        );
        await writeFile(path.join(h.home, "continue"), "");
        await expect
          .poll(
            () =>
              asInternals<{ groupMessageProcessorExecutions: Map<string, Promise<void>> }>(
                h.service,
              ).groupMessageProcessorExecutions.size,
          )
          .toBe(0);
        expect(await readFile(path.join(h.home, "result"), "utf8")).toBe("output");
        expect(h.taskForId(task.id)?.status).toBe("paused");
        const persisted = JSON.parse(
          await readFile(path.join(h.home, "channels/lark-group-processor-tasks.json"), "utf8"),
        );
        expect(persisted.tasks[0]).toMatchObject({ id: task.id, status: "paused" });
        expect(await h.service.retryGroupMessageProcessorTasks(h.processor.id, [task.id])).toEqual([
          task.id,
        ]);
        await expect.poll(() => h.taskForId(task.id)?.status).toBe("completed");
      } finally {
        await h.close();
      }
    },
  );

  test("waits for a paused Bash execution to drain before resuming the same task", async () => {
    const h = await fixture(
      'if [ -f first ]; then printf resumed > paused-output; else touch first; trap "" TERM; printf "%s" $$ > bash.pid; sleep 10 & wait; fi',
    );
    try {
      await h.send("draining");
      await expect
        .poll(async () => {
          try {
            return await readFile(path.join(h.home, "bash.pid"), "utf8");
          } catch {
            return "";
          }
        })
        .not.toBe("");
      const task = h.taskForMessage("draining")!;
      const pausing = h.service.pauseGroupMessageProcessorTasks(h.processor.id, [task.id]);
      await expect.poll(() => h.taskForId(task.id)?.status, { interval: 1 }).toBe("paused");
      const retrying = h.service.retryGroupMessageProcessorTasks(h.processor.id, [task.id]);
      expect(await pausing).toEqual([task.id]);
      expect(await retrying).toEqual([task.id]);
      await expect.poll(() => h.taskForId(task.id)?.status).toBe("completed");
      expect(await readFile(path.join(h.home, "paused-output"), "utf8")).toBe("resumed");
    } finally {
      await h.close();
    }
  });

  test("a changed Project policy still pauses a captured delayed snapshot", async () => {
    const h = await fixture("printf stale > must-not-run", false, undefined, true);
    try {
      await h.projectArchiveSettings!.save(
        h.projectId,
        { enabled: true, days: 7, action: "delete" },
        async () => {},
      );
      await h.service.updateGroupMessageProcessor(h.processor.id, {
        ...h.processor,
        realtime: { enabled: true, delaySeconds: 60 },
      });
      await h.send("policy-change");
      const snapshot = h.service.listGroupMessageProcessors()[0]!;
      await h.projectArchiveSettings!.save(
        h.projectId,
        { enabled: true, days: 8, action: "delete" },
        async () => {},
      );
      await asInternals<{
        executeGroupMessageProcessorTask(
          task: LarkGroupMessageProcessorTask,
          processor: LarkGroupMessageProcessor,
          event: NormalizedLarkMessageEvent,
        ): Promise<void>;
      }>(h.service).executeGroupMessageProcessorTask(
        h.taskForMessage("policy-change")!,
        snapshot,
        normalizeLarkApiMessage(h.messages.get("policy-change"), "chat")!,
      );
      expect(h.taskForMessage("policy-change")?.status).toBe("paused");
      await expect(readFile(path.join(h.home, "must-not-run"), "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await h.close();
    }
  });

  test.each(["listener", "scan", "failed-retry"] as const)(
    "%s uses effective Project retention with legacy processor fields",
    async (source) => {
      const h = await fixture(
        "printf '%s' {{message_text}} > effective-policy",
        false,
        undefined,
        true,
      );
      try {
        await h.projectArchiveSettings!.save(
          h.projectId,
          { enabled: true, action: "delete", days: 7 },
          async () => {},
        );
        const internals = asInternals<{
          groupMessageProcessorTaskStore: LarkGroupMessageProcessorTaskStore;
          groupMessageProcessorStore: { get(id: string): LarkGroupMessageProcessor | null };
        }>(h.service);
        expect(
          internals.groupMessageProcessorStore.get(h.processor.id)?.autoDeleteAgent,
        ).toBeUndefined();
        expect(h.service.listGroupMessageProcessors()[0]).toMatchObject({
          autoArchiveAgent: false,
          autoDeleteAgent: true,
          autoArchiveDays: 7,
        });
        if (source === "failed-retry") {
          // Seed a failure using the same original message and identity as listener tasks.
          await h.service.updateGroupMessageProcessor(h.processor.id, {
            ...h.processor,
            bashScript: "exit 1",
          });
          await h.send(source);
          await expect.poll(() => h.taskForMessage(source)?.status).toBe("failed");
          await h.service.updateGroupMessageProcessor(h.processor.id, {
            ...h.processor,
            bashScript: "printf retried > effective-policy",
          });
          expect(
            await h.service.retryGroupMessageProcessorTasks(h.processor.id, [
              h.taskForMessage(source)!.id,
            ]),
          ).toEqual([h.taskForMessage(source)!.id]);
        } else {
          if (source === "scan") {
            await h.service.updateGroupMessageProcessor(h.processor.id, {
              ...h.processor,
              realtime: { enabled: false, delaySeconds: 0 },
            });
          }
          await h.send(source);
          if (source === "scan") {
            expect(h.tasks()).toEqual([]);
            await h.service.scanGroupMessageProcessorTasksNow(h.processor.id);
          }
        }
        await expect.poll(() => h.taskForMessage(source)?.status).toBe("completed");
        expect(await readFile(path.join(h.home, "effective-policy"), "utf8")).toBe(
          source === "failed-retry" ? "retried" : "hello ' $HOME $(touch injected)",
        );
        expect(h.sent).toEqual([]);
        expect(h.agentCreations()).toBe(0);
      } finally {
        await h.close();
      }
    },
  );

  test("retries a paused delayed task once with the latest effective Project policy", async () => {
    const h = await fixture("printf resumed >> paused-output", false, undefined, true);
    try {
      await h.projectArchiveSettings!.save(
        h.projectId,
        { enabled: true, days: 7, action: "delete" },
        async () => {},
      );
      await h.service.updateGroupMessageProcessor(h.processor.id, {
        ...h.processor,
        realtime: { enabled: true, delaySeconds: 60 },
      });
      await h.send("paused");
      const task = h.taskForMessage("paused")!;
      expect(task.status).toBe("pending");
      expect(await h.service.pauseGroupMessageProcessorTasks(h.processor.id, [task.id])).toEqual([
        task.id,
      ]);
      const results = await Promise.all([
        h.service.retryGroupMessageProcessorTasks(h.processor.id, [task.id]),
        h.service.retryGroupMessageProcessorTasks(h.processor.id, [task.id]),
      ]);
      expect(results.flat()).toEqual([task.id]);
      await expect.poll(() => h.taskForId(task.id)?.status).toBe("completed");
      expect(await readFile(path.join(h.home, "paused-output"), "utf8")).toBe("resumed");
      const persisted = JSON.parse(
        await readFile(path.join(h.home, "channels/lark-group-processor-tasks.json"), "utf8"),
      );
      expect(persisted.tasks).toEqual([
        expect.objectContaining({ id: task.id, status: "completed" }),
      ]);
    } finally {
      await h.close();
    }
  });

  test.runIf(process.env.PASEO_REAL_BASH_RULE_AGENT === "1")(
    "real Codex whitelist and blacklist verdicts gate physical Bash output",
    async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "lark-real-rule-agent-"));
      const logger = pino({ level: "silent" });
      const storage = new AgentStorage(path.join(root, "agents"), logger);
      const manager = new AgentManager({
        clients: { codex: new CodexAppServerAgentClient(logger) },
        registry: storage,
        logger,
      });
      const agentIds: string[] = [];
      const create: BoundCreateAgentCommand = async (input) => {
        if (input.kind !== "mcp") throw new Error("Unexpected Agent creation");
        const snapshot = await manager.createAgent(
          {
            provider: input.provider!,
            ...input.config,
            cwd: input.cwd!,
          },
          undefined,
          {
            workspaceId: "rule-validation",
            labels: input.labels,
            background: input.background,
          },
        );
        agentIds.push(snapshot.id);
        return { snapshot } as Awaited<ReturnType<BoundCreateAgentCommand>>;
      };
      const h = await fixture("printf real-agent-approved > executed", false, {
        manager,
        storage,
        create,
        sharedProjectArchive: true,
        run: async () => {
          throw new Error("Must use real manager");
        },
      });
      try {
        await h.service.updateGroupMessageProcessor(h.processor.id, {
          ...h.processor,
          taskListScope: "group_whitelist",
          target: { ...h.processor.target, provider: "codex", modeId: "read-only" },
          messageAllowlist: [
            {
              id: "a",
              type: "ai",
              description: "正文是英文问候 hello，即使后面有其他字面字符也通过",
            },
          ],
          autoArchiveAgent: true,
          autoArchiveDays: 0,
        });
        await h.send("real-allow");
        await expect
          .poll(() => h.taskForMessage("real-allow")?.status, { timeout: 90_000 })
          .toBe("completed");
        expect(await readFile(path.join(h.home, "executed"), "utf8")).toBe("real-agent-approved");
        await expect
          .poll(async () => Boolean((await storage.get(agentIds[0]!))?.archivedAt))
          .toBe(true);
        await storage.flush();
        expect(
          (await new AgentStorage(path.join(root, "agents"), logger).get(agentIds[0]!))?.archivedAt,
        ).toBeTruthy();
        await rm(path.join(h.home, "executed"));
        const current = h.service.listGroupMessageProcessors()[0]!;
        await h.service.updateGroupMessageProcessor(h.processor.id, {
          ...current,
          autoArchiveAgent: false,
          messageDenylist: [
            {
              id: "d",
              type: "ai",
              description: "正文提及 hello 问候，即使白名单允许 hello 也应拒绝",
            },
          ],
        });
        await h.send("real-deny");
        await expect
          .poll(() => h.taskForMessage("real-deny")?.status, { timeout: 90_000 })
          .toBe("skipped");
        await expect(readFile(path.join(h.home, "executed"))).rejects.toThrow();
        const disk = JSON.parse(
          await readFile(path.join(h.home, "channels/lark-group-processor-tasks.json"), "utf8"),
        );
        expect(disk.tasks.map((task: LarkGroupMessageProcessorTask) => task.status).sort()).toEqual(
          ["completed", "skipped"],
        );
        expect(agentIds).toHaveLength(2);
        expect((await storage.get(agentIds[1]!))?.archivedAt).toBeFalsy();
        await storage.flush();
        expect(
          (await new AgentStorage(path.join(root, "agents"), logger).get(agentIds[1]!))?.archivedAt,
        ).toBeFalsy();
        expect(h.sent).toEqual([]);
      } finally {
        await h.close();
        for (const id of agentIds) await manager.closeAgent(id).catch(() => undefined);
        await manager.flush();
        await rm(root, { recursive: true, force: true });
      }
    },
    180_000,
  );

  test.each([
    ['{"proceed":true}', "completed"],
    ['{"proceed":false}', "skipped"],
    ["无法判断", "failed"],
    ['{"proceed":"true"}', "failed"],
    ['{"proceed":true} trailing', "failed"],
  ] as const)("Agent verdict %s gates real Bash and persists %s", async (finalText, status) => {
    let seenPrompt = "";
    const h = await fixture("printf executed > executed", false, {
      run: async (prompt) => {
        seenPrompt = prompt;
        return { finalText };
      },
    });
    try {
      await h.service.updateGroupMessageProcessor(h.processor.id, {
        ...h.processor,
        taskListScope: "group_whitelist",
        target: {
          ...h.processor.target,
          provider: "codex",
          model: "model",
          modeId: "safe",
          thinkingOptionId: "high",
        },
        messageAllowlist: [{ id: "a", type: "ai", description: "工作问题" }],
        messageDenylist: [{ id: "d", type: "ai", description: "私人问题" }],
        autoArchiveAgent: false,
      });
      await h.send("semantic");
      await expect.poll(() => h.taskForMessage("semantic")?.status).toBe(status);
      expect(seenPrompt).toContain("工作问题");
      expect(seenPrompt).toContain("私人问题");
      expect(seenPrompt).toContain("hello ' $HOME");
      expect(h.agentInputs[0]).toMatchObject({
        provider: "codex",
        config: { model: "model", modeId: "safe", thinkingOptionId: "high" },
      });
      if (status === "completed") {
        expect(await readFile(path.join(h.home, "executed"), "utf8")).toBe("executed");
      } else {
        await expect(readFile(path.join(h.home, "executed"))).rejects.toThrow();
      }
      const disk = JSON.parse(
        await readFile(path.join(h.home, "channels/lark-group-processor-tasks.json"), "utf8"),
      );
      expect(disk.tasks[0].status).toBe(status);
      expect(h.sent).toEqual([]);
    } finally {
      await h.close();
    }
  });

  test("semantic scan failures retry through the Agent and retain configuration on disk", async () => {
    let fail = true;
    let calls = 0;
    const h = await fixture("printf allowed > executed", false, {
      run: async () => {
        calls++;
        if (fail) throw new Error("Provider unavailable");
        return { finalText: '{"proceed":true}' };
      },
    });
    try {
      const processor = await h.service.updateGroupMessageProcessor(h.processor.id, {
        ...h.processor,
        target: {
          ...h.processor.target,
          provider: "codex",
          modeId: "read-only",
          thinkingOptionId: "high",
        },
        messageDenylist: [{ id: "d", type: "ai", description: "私人问题" }],
        autoArchiveAgent: false,
      });
      const config = JSON.parse(
        await readFile(path.join(h.home, "channels/lark-group-processors.json"), "utf8"),
      );
      expect(config.processors[0]).toMatchObject({
        processingType: "bash",
        target: { provider: "codex", modeId: "read-only", thinkingOptionId: "high" },
        messageDenylist: processor.messageDenylist,
      });
      await h.send("scan-source");
      await expect.poll(() => h.taskForMessage("scan-source")?.status).toBe("failed");
      const raw = h.messages.get("scan-source") as Record<string, unknown>;
      h.messages.set("scan-semantic", { ...raw, message_id: "scan-semantic" });
      await h.service.scanGroupMessageProcessorTasksNow(h.processor.id);
      await expect.poll(() => h.taskForMessage("scan-semantic")?.status).toBe("failed");
      const task = h.taskForMessage("scan-semantic")!;
      expect(task).toMatchObject({
        source: "scan",
        failureStage: "processing",
        error: "Provider unavailable",
      });
      await expect(readFile(path.join(h.home, "executed"))).rejects.toThrow();
      fail = false;
      await h.service.retryGroupMessageProcessorTasks(h.processor.id, [task.id]);
      await expect.poll(() => h.taskForId(task.id)?.status).toBe("completed");
      expect(await readFile(path.join(h.home, "executed"), "utf8")).toBe("allowed");
      expect(calls).toBe(3);
    } finally {
      await h.close();
    }
  });

  test.each(["pause", "delete-task", "disable", "edit", "delete-processor", "stop"] as const)(
    "cancels the filter Agent on %s and never executes Bash after a late verdict",
    async (action) => {
      let finish!: (result: { finalText: string }) => void;
      let cancelled = false;
      const h = await fixture("printf forbidden > executed", false, {
        run: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
        cancel: () => {
          cancelled = true;
        },
      });
      try {
        const processor = await h.service.updateGroupMessageProcessor(h.processor.id, {
          ...h.processor,
          target: { ...h.processor.target, provider: "codex" },
          messageDenylist: [{ id: "d", type: "ai", description: "私人问题" }],
          autoArchiveAgent: false,
        });
        await h.send("cancel-filter");
        await expect.poll(() => typeof finish).toBe("function");
        const task = h.tasks()[0]!;
        if (action === "pause")
          await h.service.pauseGroupMessageProcessorTasks(processor.id, [task.id]);
        if (action === "delete-task")
          await h.service.deleteGroupMessageProcessorTasks(processor.id, [task.id]);
        if (action === "disable")
          await h.service.setGroupMessageProcessorEnabled(processor.id, false);
        if (action === "edit")
          await h.service.updateGroupMessageProcessor(processor.id, {
            ...processor,
            bashScript: "true",
          });
        if (action === "delete-processor")
          await h.service.deleteGroupMessageProcessor(processor.id);
        if (action === "stop") await h.service.stop();
        expect(cancelled).toBe(true);
        finish({ finalText: '{"proceed":true}' });
        expect(h.tasks()[0]?.status).toBe(action === "delete-task" ? undefined : "paused");
        await expect(readFile(path.join(h.home, "executed"))).rejects.toThrow();
      } finally {
        await h.close();
      }
    },
  );

  test("listener, scan and retry execute Bash and persist real results without Agent or replies", async () => {
    const h = await fixture("message={{message_text}}\nprintf '%s' \"$message\"\npwd");
    try {
      await h.send("listener");
      await expect.poll(() => h.tasks()[0]?.status).toBe("completed");
      expect(h.tasks()[0]?.bashResult).toMatchObject({
        exitCode: 0,
        stdout: `hello ' $HOME $(touch injected)${h.home}\n`,
      });
      const disk = JSON.parse(
        await readFile(path.join(h.home, "channels/lark-group-processor-tasks.json"), "utf8"),
      );
      expect(disk.tasks[0].bashResult.exitCode).toBe(0);
      const original = h.messages.get("listener") as Record<string, unknown>;
      h.messages.set("scan", { ...original, message_id: "scan" });
      await h.service.scanGroupMessageProcessorTasksNow(h.processor.id);
      await expect.poll(() => h.taskForMessage("scan")?.status).toBe("completed");
      expect(h.tasks().find((task) => task.messageId === "scan")?.source).toBe("scan");
      await h.service.updateGroupMessageProcessor(h.processor.id, {
        ...h.processor,
        bashScript: "exit 7",
      });
      await h.send("failed");
      await expect.poll(() => h.taskForMessage("failed")?.status).toBe("failed");
      const failed = h.tasks().find((task) => task.messageId === "failed")!;
      expect(failed.bashResult?.exitCode).toBe(7);
      await h.service.updateGroupMessageProcessor(h.processor.id, {
        ...h.processor,
        bashScript: "true",
      });
      await h.service.retryGroupMessageProcessorTasks(h.processor.id, [failed.id]);
      await expect.poll(() => h.taskForId(failed.id)?.status).toBe("completed");
      expect(h.tasks().find((task) => task.id === failed.id)?.bashResult).toEqual({
        stdout: "",
        stderr: "",
        exitCode: 0,
      });
      expect(h.agentCreations()).toBe(0);
      expect(h.sent).toEqual([]);
      await expect(readFile(path.join(h.home, "injected"))).rejects.toThrow();
    } finally {
      await h.close();
    }
  });

  test("uses the managed directory for a Project without a root", async () => {
    const h = await fixture("pwd", true);
    try {
      await h.send("managed");
      await expect.poll(() => h.tasks()[0]?.status).toBe("completed");
      expect(h.tasks()[0]?.bashResult?.stdout).toBe(
        `${path.join(h.home, "projects", h.processor.target.projectId!)}\n`,
      );
    } finally {
      await h.close();
    }
  });

  test("missing Bash metadata fails rather than becoming an empty string", async () => {
    const h = await fixture("name={{chat_name}}\ntrue");
    try {
      // The bot chat API is not read during listener dispatch, so no directory name exists.
      await h.send("missing-name");
      await expect.poll(() => h.tasks()[0]?.status).toBe("failed");
      expect(h.tasks()[0]?.error).toContain("chat_name");
    } finally {
      await h.close();
    }
  });

  test("a stale AI snapshot cannot dispatch the current Bash config through AI", async () => {
    const h = await fixture("true");
    try {
      const internals = asInternals<{
        groupMessageProcessorTaskStore: LarkGroupMessageProcessorTaskStore;
        executeGroupMessageProcessorTask(
          task: LarkGroupMessageProcessorTask,
          processor: LarkGroupMessageProcessor,
          event: NormalizedLarkMessageEvent,
        ): Promise<void>;
      }>(h.service);
      const task = await internals.groupMessageProcessorTaskStore.enqueue(
        {
          processingType: "ai",
          processorId: h.processor.id,
          processorName: "old AI",
          botId: h.processor.botId,
          source: "listener",
          chatId: "chat",
          chatName: null,
          messageId: "stale",
          senderOpenId: "ou_human",
          senderName: "人",
          senderKind: "human",
          senderAppId: null,
          senderUnionId: null,
          content: "input",
          scheduledAt: null,
        },
        new Date().toISOString(),
      );
      await internals.executeGroupMessageProcessorTask(
        task,
        {
          ...h.processor,
          processingType: "ai",
        },
        {
          eventId: "stale",
          messageId: "stale",
          chatId: "chat",
          chatType: "group",
          threadId: null,
          rootMessageId: null,
          openId: "ou_human",
          unionId: null,
          displayName: "人",
          topicName: "",
          text: "input",
          createTime: Date.now(),
        },
      );
      expect(h.tasks()[0]?.status).toBe("paused");
      expect(h.agentCreations()).toBe(0);
    } finally {
      await h.close();
    }
  });

  test("new tasks arriving while an edited processor is draining are paused", async () => {
    const h = await fixture('trap "" TERM\nprintf "%s" $$ > bash.pid\nsleep 10 & wait');
    try {
      await h.send("old");
      await expect
        .poll(async () => {
          try {
            return Number(await readFile(path.join(h.home, "bash.pid"), "utf8"));
          } catch {
            return 0;
          }
        })
        .toBeGreaterThan(0);
      const mutation = h.service.updateGroupMessageProcessor(h.processor.id, {
        ...h.processor,
        bashScript: "true",
      });
      await expect
        .poll(() => h.service.listGroupMessageProcessors()[0]?.bashScript, {
          interval: 1,
        })
        .toBe("true");
      await h.send("during-edit");
      await mutation;
      expect(h.tasks().find((task) => task.messageId === "during-edit")?.status).toBe("paused");
    } finally {
      await h.close();
    }
  });

  test.each(["pause", "delete-task", "disable", "edit", "delete-processor", "stop"])(
    "cancels running Bash on %s without a late success",
    async (action) => {
      const h = await fixture("printf '%s' $$ > bash.pid\nsleep 10 & wait");
      try {
        await h.send(action);
        await expect
          .poll(async () => {
            try {
              return Number(await readFile(path.join(h.home, "bash.pid"), "utf8"));
            } catch {
              return 0;
            }
          })
          .toBeGreaterThan(0);
        const pid = Number(await readFile(path.join(h.home, "bash.pid"), "utf8"));
        const task = h.tasks()[0]!;
        if (action === "pause")
          await h.service.pauseGroupMessageProcessorTasks(h.processor.id, [task.id]);
        if (action === "delete-task")
          await h.service.deleteGroupMessageProcessorTasks(h.processor.id, [task.id]);
        if (action === "disable")
          await h.service.setGroupMessageProcessorEnabled(h.processor.id, false);
        if (action === "edit")
          await h.service.updateGroupMessageProcessor(h.processor.id, {
            ...h.processor,
            bashScript: "true",
          });
        if (action === "delete-processor")
          await h.service.deleteGroupMessageProcessor(h.processor.id);
        if (action === "stop") await h.service.stop();
        expect(h.tasks()[0]?.status).toBe(action === "delete-task" ? undefined : "paused");
        await expect
          .poll(() => {
            try {
              process.kill(-pid, 0);
              return true;
            } catch (error) {
              return (error as NodeJS.ErrnoException).code !== "ESRCH";
            }
          })
          .toBe(false);
      } finally {
        await h.close();
      }
    },
  );
});
