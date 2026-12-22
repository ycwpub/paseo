import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AssistantSchema,
  BambooTroubleshooterConfigSchema,
  TeamSchema,
  type AlertTroubleshooterConfig,
  type PluginAppState,
} from "@getpaseo/protocol/messages";
import type {
  BoundCreateAgentCommand,
  CreateAgentCommandInput,
} from "../agent/create-agent/create.js";
import type { ManagedAgent } from "../agent/agent-manager.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { BambooTroubleshooterManager } from "./bamboo-troubleshooter-manager.js";
import type { AlertTroubleshooterRecordStore } from "./alert-troubleshooter-record-store.js";

const TARGETS: AlertTroubleshooterConfig["target"][] = [
  { kind: "default" },
  { kind: "assistant", assistantId: "assistant-1" },
  { kind: "team", teamId: "team-1" },
];

describe("Bamboo task Agent context", () => {
  it.each(TARGETS)(
    "uses normal scoped memory for every stage with target $kind",
    async (target) => {
      const paseoHome = await mkdtemp(path.join(tmpdir(), "paseo-bamboo-memory-context-"));
      const workspaceCwd = path.join(paseoHome, "task-workspace");
      const config = BambooTroubleshooterConfigSchema.parse({
        enabled: true,
        botId: "bot-1",
        chats: [{ chatId: "oc_alerts" }],
        target,
        autoArchiveAgents: true,
        troubleshootingSopDoc: "https://example.com/wiki/sop",
        attributionRecordRoot: "https://example.feishu.cn/wiki/wiki_records",
        schedule: { enabled: false },
      });
      let current: PluginAppState = {
        pluginId: "bamboo-reconciliation-troubleshooter",
        appId: "bamboo-troubleshooter-console",
        projectId: "project-1",
        defaultAgent: { provider: "codex", model: "gpt-5.6" },
        knowledge: "",
        data: { bambooTroubleshooter: config },
        document: null,
        conversation: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      const assistant = AssistantSchema.parse({
        id: "assistant-1",
        name: "Settlement",
        prompt: "Current settlement Assistant instructions.",
        memoryEnabled: false,
        memory: "Disabled Assistant source memory must not be copied.",
        createdAt: current.createdAt,
        updatedAt: current.updatedAt,
      });
      const team = TeamSchema.parse({
        id: "team-1",
        userId: "user-1",
        name: "Settlement team",
        workspace: "/unrelated-team-workspace",
        workspaceMode: "shared",
        leaderAssistantId: assistant.id,
        assistantIds: [assistant.id],
        assistants: [],
        createdAt: 0,
        updatedAt: 0,
      });
      const record = {
        recordId: "record-1",
        uniqueId: "123",
        resultId: "123",
        tableDate: "20261201",
        messageId: null,
        chatId: null,
        chatName: null,
        messageText: "Bamboo result_id=123",
        messageTime: null,
        trigger: "manual" as const,
      };
      const recordStore: AlertTroubleshooterRecordStore = {
        upsertMessage: async () => record,
        getRecordByUniqueId: async () => null,
        getRecord: async () => record,
        listUnclaimed: async () => [],
        markRunning: async () => {},
        markSucceeded: async () => {},
        markPaused: async () => {},
        markFailed: async () => {},
      };
      const launches: CreateAgentCommandInput[] = [];
      const continuations: Array<{ agentId: string; prompt: string }> = [];
      const archived: string[] = [];
      const createAgent: BoundCreateAgentCommand = async (input) => {
        launches.push(input);
        const snapshot = { id: `agent-${launches.length}` } as ManagedAgent;
        return {
          snapshot,
          liveSnapshot: snapshot,
          background: true,
          initialPromptStarted: true,
          initialPromptError: null,
        };
      };
      const manager = new BambooTroubleshooterManager({
        paseoHome,
        pluginService: {
          listAppProjects: () => [current],
          configureApp: (_pluginId, _appId, _projectId, _agent, data) => {
            current = { ...current, data: { ...current.data, ...data } };
            return current;
          },
        },
        projectRegistry: {
          get: async () => ({
            projectId: "project-1",
            rootPath: "/project-source",
            kind: "non_git",
            displayName: "Settlement project",
            projectKey: null,
            customName: null,
            customIconRevision: null,
            parentProjectId: null,
            createdAt: current.createdAt,
            updatedAt: current.updatedAt,
            archivedAt: null,
          }),
        },
        assistantStore: { get: (id) => (id === assistant.id ? assistant : null) },
        teamStore: { get: (id) => (id === team.id ? team : null) },
        recordStore,
        createAgent,
        createProjectWorkspace: async () => ({ workspaceId: "workspace-1", cwd: workspaceCwd }),
        waitForAgentCompletion: async () => ({ lastMessage: null }),
        continueAgent: async (agentId, prompt) => {
          continuations.push({ agentId, prompt });
          return { lastMessage: null };
        },
        archiveAgent: async (agentId) => {
          archived.push(agentId);
        },
        agentOrchestrator: async (input) => {
          const investigation = await input.launchAgent({
            stage: "investigation",
            title: "Investigation",
            prompt: "Investigate the current record.",
          });
          await input.launchAgent({ stage: "sop_summary", title: "SOP", prompt: "Summarize SOP." });
          await input.launchAgent({ stage: "review", title: "Review", prompt: "Review evidence." });
          await input.continueAgent(investigation.agentId, {
            stage: "investigation_rework",
            prompt: "Recheck current evidence.",
          });
          return {
            agentId: investigation.agentId,
            completion: { status: "succeeded", summary: "Complete" },
            persistenceHandled: true,
          };
        },
        listChatMessages: async () => [],
        logger: createTestLogger(),
        now: () => new Date("2026-12-01T00:00:00.000Z"),
      });
      try {
        expect(await manager.enqueueResultId("project-1", "123")).toBe(true);
        await manager.stop();

        expect(launches).toHaveLength(3);
        for (const launch of launches) {
          expect(launch).toMatchObject({
            kind: "mcp",
            internal: false,
            cwd: workspaceCwd,
            workspaceId: "workspace-1",
            labels: { projectId: "project-1", pluginProjectId: "project-1" },
          });
          expect(launch.labels).not.toHaveProperty("memoryMode");
          expect(launch.labels).not.toHaveProperty("memoryEnabled");
          expect(launch.initialPrompt).not.toContain(assistant.memory);
        }
        if (target.kind !== "default") {
          for (const launch of launches) {
            expect(launch.labels).toMatchObject({
              assistantId: assistant.id,
              assistantName: assistant.name,
            });
            expect(launch.initialPrompt).toContain(assistant.prompt);
          }
        } else {
          expect(launches.map((launch) => launch.labels?.assistantId)).toEqual([
            undefined,
            undefined,
            undefined,
          ]);
        }
        expect(continuations).toEqual([
          { agentId: "agent-1", prompt: "Recheck current evidence." },
        ]);
        expect(archived).toEqual(["agent-1", "agent-2", "agent-3"]);
      } finally {
        await manager.stop();
        await rm(paseoHome, { recursive: true, force: true });
      }
    },
  );
});
