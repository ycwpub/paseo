import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, vi } from "vitest";
import type { ManagedAgent } from "../../agent/agent-manager.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { LarkChannelService } from "./lark-channel-service.js";
import type { LarkChannelStore } from "./lark-channel-store.js";
import type { LarkChannelTransport } from "./lark-channel-transport.js";
import type { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";
import type { LarkTaskWorkspaceArchiveHost } from "./lark-task-workspace-archive.js";
import { FileBackedWorkspaceRegistry } from "../../workspace-registry.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

interface TaskRelay {
  taskId: string;
  processorId: string;
  botId: string;
  chatId: string;
  replyMessageId: string;
  sourceMessageId: string;
  createThreadOnReply: boolean;
  createdWorkspaceId: string | null;
  lastAssistantMessage: string | null;
  hasSeenRunning: boolean;
}
interface RuntimeChannel {
  taskWorkspaceArchiveHost: LarkTaskWorkspaceArchiveHost;
  store: LarkChannelStore;
  transport: LarkChannelTransport;
  groupMessageProcessorTaskStore: LarkGroupMessageProcessorTaskStore;
  handleGroupMessageProcessorAgentEvent(agent: ManagedAgent, relay: TaskRelay): Promise<void>;
}

function pauseArchive(
  scenario: string,
  host: LarkTaskWorkspaceArchiveHost,
  workspaceId: string,
  started: ReturnType<typeof deferred>,
  release: ReturnType<typeof deferred>,
): { mockRestore(): void } | null {
  if (scenario === "committed-pin") {
    const original = FileBackedWorkspaceRegistry.prototype.archive;
    return vi
      .spyOn(FileBackedWorkspaceRegistry.prototype, "archive")
      .mockImplementation(async function (id, archivedAt, context) {
        const result = await original.call(this, id, archivedAt, context);
        if (id === workspaceId) {
          started.resolve();
          await release.promise;
        }
        return result;
      });
  }
  if (scenario.startsWith("late-")) {
    const original = host.hasResources;
    return vi.spyOn(host, "hasResources").mockImplementation(async (id) => {
      const result = await original(id);
      if (id === workspaceId) {
        started.resolve();
        await release.promise;
      }
      return result;
    });
  }
  return null;
}

async function joinDuringArchive(
  scenario: string,
  fixture: TestPaseoDaemon,
  client: DaemonClient,
  workspaceId: string,
  release: ReturnType<typeof deferred>,
): Promise<{ agentId?: string; terminalId?: string }> {
  if (scenario === "late-agent") {
    const creation = fixture.daemon.agentManager.createAgent(
      { provider: "claude", model: "haiku", modeId: "bypassPermissions", cwd: fixture.staticDir },
      undefined,
      { workspaceId },
    );
    release.resolve();
    return { agentId: (await creation).id };
  }
  if (scenario === "late-terminal") {
    const creation = fixture.daemon.terminalManager.createTerminal({
      cwd: fixture.staticDir,
      workspaceId,
      name: "Concurrent terminal",
    });
    release.resolve();
    return { terminalId: (await creation).id };
  }
  const pinEntered = deferred();
  const originalUpdate = FileBackedWorkspaceRegistry.prototype.update;
  const update = vi
    .spyOn(FileBackedWorkspaceRegistry.prototype, "update")
    .mockImplementation(function (id, updater) {
      const result = originalUpdate.call(this, id, updater);
      if (id === workspaceId) pinEntered.resolve();
      return result;
    });
  try {
    const joining = client.setWorkspacePinned(workspaceId, true);
    await pinEntered.promise;
    release.resolve();
    await joining;
    return {};
  } finally {
    update.mockRestore();
  }
}

async function verifyJoinedResources(
  fixture: TestPaseoDaemon,
  scenario: string,
  pinnedAt: string | null,
  agentId: string | undefined,
  terminalId: string | undefined,
) {
  if (scenario === "late-pin" || scenario === "committed-pin") expect(pinnedAt).toBeTruthy();
  if (agentId) {
    const agent = fixture.daemon.agentManager.getAgent(agentId);
    const record = await fixture.daemon.agentStorage.get(agentId);
    expect(agent).toBeTruthy();
    expect(record).toBeTruthy();
    expect(Boolean(agent?.archivedAt)).toBe(false);
    expect(Boolean(record?.archivedAt)).toBe(false);
  }
  if (terminalId) expect(fixture.daemon.terminalManager.getTerminal(terminalId)).toBeTruthy();
  return {
    ...(agentId ? { joinedAgentId: agentId, joinedAgentPreserved: true } : {}),
    ...(terminalId ? { joinedTerminalId: terminalId, joinedTerminalPreserved: true } : {}),
    ...(pinnedAt ? { pinnedAt } : {}),
  };
}

test("an isolated daemon persists task workspace archive, preserves shared/failed workspaces and serves archived history", async () => {
  const channels: LarkChannelService[] = [];
  const originalStart = LarkChannelService.prototype.start;
  const capture = vi
    .spyOn(LarkChannelService.prototype, "start")
    .mockImplementation(async function () {
      channels.push(this);
      await originalStart.call(this);
    });
  let pendingProviderCreate: ReturnType<typeof deferred> | null = null;
  let providerCreateStarted: ReturnType<typeof deferred> | null = null;
  const fixture = await createTestPaseoDaemon({
    agentClients: createTestAgentClients({
      beforeCreateSession: async () => {
        if (!pendingProviderCreate) return;
        providerCreateStarted?.resolve();
        await pendingProviderCreate.promise;
        pendingProviderCreate = null;
      },
    }),
  });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${fixture.port}/ws`,
    appVersion: "0.19.2",
  });
  const evidence: unknown[] = [];
  try {
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    const channel = channels[0]!;
    const runtime = channel as unknown as RuntimeChannel;
    const bot = await runtime.store.configure({
      name: "Local archive fixture",
      appId: "local_fixture",
      appSecret: "local_fixture",
      target: { kind: "workspace", provider: "claude", cwd: fixture.staticDir, workspaceId: null },
    });
    const processor = await channel.createGroupMessageProcessor({
      name: "Local archive fixture",
      enabled: false,
      botId: bot.id,
      autoArchiveAgent: true,
      replyPrompt: "本地验证",
      target: { kind: "workspace", provider: "claude", cwd: fixture.staticDir, workspaceId: null },
    });
    // Only the Feishu boundary is replaced; archive, storage, daemon requests and timeline are real.
    const delivery = vi
      .spyOn(runtime.transport, "complete")
      .mockResolvedValue({ messageId: "local-reply", threadId: "local-thread" });
    for (const scenario of [
      "dedicated",
      "shared",
      "failed",
      "late-pin",
      "late-agent",
      "late-terminal",
      "committed-pin",
      "pending-agent",
    ] as const) {
      const created = await client.createWorkspace({
        title: `Local ${scenario} archive`,
        source: { kind: "directory", path: fixture.staticDir },
      });
      const workspace = created.workspace!;
      expect(workspace).toBeTruthy();
      const agent = await client.createAgent({
        provider: "claude",
        model: "haiku",
        modeId: "bypassPermissions",
        cwd: workspace.workspaceDirectory!,
        workspaceId: workspace.id,
        title: `Local ${scenario}`,
      });
      await client.sendMessage(agent.id, `Local archive history ${scenario}`);
      await client.waitForAgentUpsert(agent.id, (snapshot) => snapshot.status === "idle", 10000);
      const beforeHistory = await client.fetchAgentTimeline(agent.id);
      expect(beforeHistory.entries.length).toBeGreaterThan(0);
      const now = new Date().toISOString();
      const task = await runtime.groupMessageProcessorTaskStore.enqueue(
        {
          processorId: processor.id,
          processorName: processor.name,
          botId: bot.id,
          source: "listener",
          chatId: "local-chat",
          chatName: null,
          messageId: scenario,
          senderOpenId: "local-user",
          senderName: null,
          content: "本地验证",
          scheduledAt: null,
        },
        now,
      );
      await runtime.groupMessageProcessorTaskStore.markRunning(task.id, now);
      await runtime.groupMessageProcessorTaskStore.attachAgent(task.id, agent.id, now);
      const resultText = `本地结果\n<paseo_group_task_result>${JSON.stringify({
        taskId: task.id,
        status: scenario === "failed" ? "failed" : "completed",
        ...(scenario === "failed" ? { reason: "ALARM_WORKFLOW_REJECTED：缺少工作项" } : {}),
      })}</paseo_group_task_result>`;
      const answer = vi
        .spyOn(fixture.daemon.agentManager, "getLastAssistantMessage")
        .mockResolvedValueOnce(resultText);
      const started = deferred();
      const release = deferred();
      const isRace = scenario.startsWith("late-") || scenario === "committed-pin";
      const host = runtime.taskWorkspaceArchiveHost;
      const pause = pauseArchive(scenario, host, workspace.id, started, release);
      let pendingCreation: Promise<unknown> | undefined;
      let joinedAgentId: string | undefined;
      let joinedTerminalId: string | undefined;
      if (scenario === "pending-agent") {
        pendingProviderCreate = deferred();
        providerCreateStarted = deferred();
        pendingCreation = fixture.daemon.agentManager
          .createAgent(
            {
              provider: "claude",
              model: "haiku",
              modeId: "bypassPermissions",
              cwd: fixture.staticDir,
            },
            undefined,
            { workspaceId: workspace.id },
          )
          .then((joined) => {
            joinedAgentId = joined.id;
            return joined;
          });
        await providerCreateStarted.promise;
      }
      const processing = runtime.handleGroupMessageProcessorAgentEvent(
        fixture.daemon.agentManager.getAgent(agent.id)!,
        {
          taskId: task.id,
          processorId: processor.id,
          botId: bot.id,
          chatId: "local-chat",
          replyMessageId: "local-message",
          sourceMessageId: scenario,
          createThreadOnReply: false,
          createdWorkspaceId: scenario === "shared" ? null : workspace.id,
          lastAssistantMessage: null,
          hasSeenRunning: true,
        },
      );
      if (isRace) {
        await started.promise;
        const joined = await joinDuringArchive(scenario, fixture, client, workspace.id, release);
        joinedAgentId = joined.agentId;
        joinedTerminalId = joined.terminalId;
      }
      await processing;
      if (pendingCreation) {
        pendingProviderCreate?.resolve();
        await pendingCreation;
      }
      pause?.mockRestore();
      answer.mockRestore();
      expect(delivery).toHaveBeenLastCalledWith(agent.id, "本地结果", scenario);
      const storedAgent = await fixture.daemon.agentStorage.get(agent.id);
      const disk = JSON.parse(
        await readFile(path.join(fixture.paseoHome, "projects", "workspaces.json"), "utf8"),
      );
      expect(Array.isArray(disk)).toBe(true);
      const storedWorkspace = disk.find(
        (entry: { workspaceId: string }) => entry.workspaceId === workspace.id,
      );
      expect(Boolean(storedAgent?.archivedAt)).toBe(scenario !== "failed");
      expect(Boolean(storedWorkspace.archivedAt)).toBe(scenario === "dedicated");
      const joinedEvidence = await verifyJoinedResources(
        fixture,
        scenario,
        storedWorkspace.pinnedAt,
        joinedAgentId,
        joinedTerminalId,
      );
      const active = await client.fetchWorkspaces();
      expect(active.entries.some((entry) => entry.id === workspace.id)).toBe(
        scenario !== "dedicated",
      );
      const afterHistory = await client.fetchAgentTimeline(agent.id);
      expect(afterHistory.entries).toEqual(beforeHistory.entries);
      expect(existsSync(fixture.staticDir)).toBe(true);
      evidence.push({
        scenario,
        workspaceId: workspace.id,
        agentId: agent.id,
        taskStatus: runtime.groupMessageProcessorTaskStore.get(task.id)?.status,
        agentArchived: Boolean(storedAgent?.archivedAt),
        workspaceArchived: Boolean(storedWorkspace.archivedAt),
        historyEntries: afterHistory.entries.length,
        directoryPreserved: true,
        ...joinedEvidence,
      });
    }
    await writeFile(
      "/tmp/paseo-lark-archive-runtime.json",
      JSON.stringify({ port: fixture.port, evidence }, null, 2),
    );
  } finally {
    await client.close();
    await fixture.close();
    capture.mockRestore();
    vi.restoreAllMocks();
  }
});
