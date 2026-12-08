import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { describe, expect, test } from "vitest";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import type { AssistantStore } from "../../assistants/assistant-store.js";
import type { TeamStore } from "../../team/team-store.js";
import { createAgentMessageDeliveryStub } from "../../test-utils/session-stubs.js";
import { asInternals } from "../../test-utils/class-mocks.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import { FileBackedProjectRegistry } from "../../workspace-registry.js";
import type { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";
import type {
  LarkGroupMessageProcessor,
  LarkGroupMessageProcessorTask,
} from "@getpaseo/protocol/messages";

async function fixture(script: string, managed = false) {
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
    agentManager: {
      subscribe: () => () => {},
      getAgent: () => null,
      getPendingPermissions: () => [],
    } as unknown as AgentManager,
    agentStorage: {} as AgentStorage,
    agentMessages: createAgentMessageDeliveryStub(),
    createAgent: async () => {
      agentCreations++;
      throw new Error("Bash must not create Agent");
    },
    assistantStore: { initialize: async () => {}, get: () => null } as unknown as AssistantStore,
    teamStore: { initialize: async () => {}, get: () => null } as unknown as TeamStore,
    host: { emitStatusChanged() {} },
  });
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
  const send = async (id: string) => {
    const rawMessage = {
      message_id: id,
      chat_id: "chat",
      chat_type: "group",
      message_type: "text",
      create_time: String(Date.now()),
      sender: { id: "ou_human", id_type: "open_id", sender_type: "user" },
      body: { content: JSON.stringify({ text: "hello ' $HOME $(touch injected)" }) },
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
    });
  };
  const tasks = () => service.listGroupMessageProcessorTasks(processor.id);
  const taskForMessage = (id: string) => tasks().find((task) => task.messageId === id);
  const taskForId = (id: string) => tasks().find((task) => task.id === id);
  const close = async () => {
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
  };
}

describe("Bash group processor service", () => {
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
