import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import type { ManagedAgent } from "../../agent/agent-manager.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";
import { LARK_SUBSTITUTE_SKIP_ANSWER } from "./lark-private-substitute-answer.js";

function answerForOutcome(outcome: string, taskId: string): string {
  if (outcome === "skipped") return LARK_SUBSTITUTE_SKIP_ANSWER;
  if (outcome === "missing") return "缺少闭环证据";
  return `群回复\n<paseo_group_task_result>${JSON.stringify({
    taskId,
    status: outcome === "failed" ? "failed" : "completed",
    ...(outcome === "failed" ? { reason: "ALARM_WORKFLOW_REJECTED：缺少工作项" } : {}),
  })}</paseo_group_task_result>`;
}

test.each([
  { outcome: "completed", archive: true, dedicated: true },
  { outcome: "completed", archive: false, dedicated: true },
  { outcome: "completed", archive: true, dedicated: false },
  { outcome: "failed", archive: true, dedicated: true },
  { outcome: "missing", archive: true, dedicated: true },
  { outcome: "reply-failed", archive: true, dedicated: true },
  { outcome: "skipped", archive: true, dedicated: true },
  { outcome: "question", archive: true, dedicated: true },
  { outcome: "permission", archive: true, dedicated: true },
  { outcome: "error", archive: true, dedicated: true },
])(
  "persists group task lifecycle and archive decisions: %j",
  async ({ outcome, archive, dedicated }) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "paseo-group-lifecycle-"));
    try {
      const tasks = await LarkGroupMessageProcessorTaskStore.open(home);
      const now = new Date().toISOString();
      const task = await tasks.enqueue(
        {
          processorId: "processor",
          processorName: "处理器",
          botId: "bot",
          source: "listener",
          chatId: "chat",
          chatName: null,
          messageId: "message",
          senderOpenId: "user",
          senderName: null,
          content: "原消息",
          scheduledAt: null,
        },
        now,
      );
      await tasks.markRunning(task.id, now);
      await tasks.attachAgent(task.id, "agent", now);
      const relay = {
        taskId: task.id,
        processorId: "processor",
        sourceMessageId: "message",
        botId: "bot",
        lastAssistantMessage: null,
        hasSeenRunning: true,
        createdWorkspaceId: dedicated ? "workspace" : null,
      };
      const archivedAgents: string[] = [];
      const archiveWorkspace = vi.fn(async () => undefined);
      const complete = vi.fn(async () =>
        outcome === "reply-failed" ? null : { messageId: "reply" },
      );
      const text = answerForOutcome(outcome, task.id);
      const service = Object.assign(Object.create(LarkChannelService.prototype), {
        paseoHome: home,
        groupMessageProcessorTaskStore: tasks,
        groupMessageProcessorStore: { get: () => ({ autoArchiveAgent: archive }) },
        store: { getBot: () => ({ config: {} }) },
        pendingGroupMessageProcessorRelays: new Map([["agent", relay]]),
        agentManager: {
          getPendingPermissions: () => [],
          getLastAssistantMessage: async () => text,
          archiveAgentForClient: async (id: string) => {
            archivedAgents.push(id);
            return { archivedAt: now };
          },
        },
        agentStorage: { get: async () => ({ id: "agent" }) },
        transport: { complete, release: vi.fn(), discard: vi.fn() },
        logger: pino({ level: "silent" }),
        taskWorkspaceArchiveHost: {
          getWorkspace: async () => ({ archivedAt: null, pinnedAt: null, kind: "directory" }),
          listLiveAgents: () => [],
          listStoredAgents: async () => [{ id: "agent" }],
          hasResources: async () => false,
          archiveWorkspace,
        },
      });
      const agent = {
        id: "agent",
        lifecycle: outcome === "error" ? "error" : "idle",
        lastError: "runtime failed",
        ...(outcome === "question" || outcome === "permission"
          ? { waitState: { reason: outcome } }
          : {}),
      } as ManagedAgent;
      await service.handleGroupMessageProcessorAgentEvent(agent, relay);
      const waiting = outcome === "question" || outcome === "permission";
      const successful = outcome === "completed" || outcome === "skipped";
      const persisted = JSON.parse(
        await readFile(path.join(home, "channels", "lark-group-processor-tasks.json"), "utf8"),
      ).tasks.find((record: { id: string }) => record.id === task.id);
      let expectedStatus = "failed";
      if (successful) expectedStatus = outcome;
      if (waiting) expectedStatus = "running";
      expect(persisted?.status).toBe(expectedStatus);
      expect(archivedAgents).toEqual(archive && successful ? ["agent"] : []);
      expect(archiveWorkspace).toHaveBeenCalledTimes(archive && successful && dedicated ? 1 : 0);
      if (outcome === "failed") {
        expect(persisted).toMatchObject({
          failureStage: "processing",
          error: "ALARM_WORKFLOW_REJECTED：缺少工作项",
        });
        expect(complete).toHaveBeenCalledWith(
          "agent",
          '<at user_id="user"></at> 群回复',
          "message",
          undefined,
          false,
          false,
          undefined,
          undefined,
        );
      }
      if (waiting) {
        expect(complete).not.toHaveBeenCalled();
        expect(service.pendingGroupMessageProcessorRelays.has("agent")).toBe(true);
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
