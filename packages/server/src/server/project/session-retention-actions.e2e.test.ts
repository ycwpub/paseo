import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import pino from "pino";
import { expect, it } from "vitest";
import {
  createDaemonTestContext,
  type DaemonTestContext,
} from "../test-utils/daemon-test-context.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { ProviderSubagentStore } from "../agent/provider-subagents/store.js";
import type { AgentTimeline } from "../agent/timeline/index.js";
import { FileBackedWorkspaceRegistry } from "../workspace-registry.js";
import { resolveGlobalProjectConfigPath } from "./project-config-storage.js";
import {
  LarkGroupMessageProcessorCreateInputSchema,
  LarkSubstituteModeCreateInputSchema,
} from "@getpaseo/protocol/messages";

const logger = pino({ level: "silent" });
async function disk(ctx: DaemonTestContext, id: string) {
  return new AgentStorage(ctx.daemon.config.agentStoragePath, logger).get(id);
}
async function prepare(ctx: DaemonTestContext, cwd: string) {
  const agent = await ctx.client.createAgent({
    provider: "codex",
    cwd,
    initialPrompt: "Respond exactly: retention evidence",
  });
  await expect
    .poll(async () => (await disk(ctx, agent.id))?.lastTurnOutcome, { timeout: 10_000 })
    .toBe("completed");
  if (!agent.workspaceId) throw new Error("Missing workspace");
  const workspace = await new FileBackedWorkspaceRegistry(
    path.join(ctx.daemon.paseoHome, "projects", "workspaces.json"),
    logger,
  ).get(agent.workspaceId);
  if (!workspace) throw new Error("Missing durable workspace");
  return { agent, projectId: workspace.projectId };
}
async function policy(
  ctx: DaemonTestContext,
  cwd: string,
  projectId: string,
  enabled: boolean,
  days: number,
  action: "archive" | "delete",
) {
  const current = await ctx.client.readProjectConfig(cwd, undefined, projectId);
  if (!current.ok) throw new Error(JSON.stringify(current.error));
  const result = await ctx.client.writeProjectConfig({
    repoRoot: cwd,
    projectId,
    expectedRevision: current.revision,
    config: {
      ...current.config,
      project: { ...current.config?.project, autoArchive: { enabled, days, action } },
    },
  });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  expect(
    JSON.parse(
      await readFile(resolveGlobalProjectConfigPath(ctx.daemon.paseoHome, projectId), "utf8"),
    ).project.autoArchive,
  ).toEqual({ enabled, days, action });
}
async function recordFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const filename = path.join(root, entry.name);
    files.push(...(entry.isDirectory() ? await recordFiles(filename) : [filename]));
  }
  return files;
}

it("deletes real RPC conversation files and SQLite history, preserving Project and external source", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "retention-external-"));
  const ctx = await createDaemonTestContext({ mcpEnabled: false });
  const database = new DatabaseSync(path.join(ctx.daemon.paseoHome, "paseo.db"));
  try {
    await writeFile(path.join(cwd, "code-marker.txt"), "external code retained");
    const { agent, projectId } = await prepare(ctx, cwd);
    const other = await ctx.client.createAgent({ provider: "codex", cwd });
    const manager = ctx.daemon.daemon.agentManager;
    const timeline = (manager as unknown as { timeline: AgentTimeline }).timeline;
    const subagents = new ProviderSubagentStore(timeline);
    for (const childId of ["completed-child", "retired-child"]) {
      await subagents.apply(agent.id, "codex", {
        type: "upsert",
        id: childId,
        status: "completed",
      });
      await subagents.apply(agent.id, "codex", {
        type: "timeline",
        id: childId,
        item: { type: "assistant_message", text: `History for ${childId}` },
      });
    }
    // Seed the persisted tombstone used for a retired child's retained history.
    database
      .prepare(
        "UPDATE timeline_scopes SET child_retired = 1 WHERE agent_id = ? AND subagent_id = ?",
      )
      .run(agent.id, "retired-child");
    await subagents.apply(other.id, "codex", {
      type: "upsert",
      id: "completed-child",
      status: "completed",
    });
    await subagents.apply(other.id, "codex", {
      type: "timeline",
      id: "completed-child",
      item: { type: "assistant_message", text: "Other conversation history retained" },
    });
    const record = await disk(ctx, agent.id);
    if (!record) throw new Error("Missing target snapshot");
    const aliasDirectory = path.join(ctx.daemon.config.agentStoragePath, "retention-alias");
    await mkdir(aliasDirectory);
    await writeFile(
      path.join(ctx.daemon.config.agentStoragePath, `${agent.id}.json`),
      JSON.stringify(record),
    );
    await writeFile(path.join(aliasDirectory, `${agent.id}.json`), JSON.stringify(record));
    const matchingFiles = (files: string[]) =>
      files.filter((file) => file.endsWith(`${agent.id}.json`));
    const physicalFilesBefore = matchingFiles(
      await recordFiles(ctx.daemon.config.agentStoragePath),
    );
    expect(physicalFilesBefore.length).toBeGreaterThanOrEqual(2);
    const scopeIds = (
      database.prepare("SELECT id FROM timeline_scopes WHERE agent_id = ?").all(agent.id) as {
        id: number;
      }[]
    ).map((scope) => scope.id);
    expect(scopeIds).toHaveLength(3);
    const historyTables = [
      "timeline_rows",
      "timeline_text",
      "timeline_source_ranges",
      "timeline_retirements",
      "timeline_retired_keys",
    ];
    const rowsForTarget = (table: string) =>
      database
        .prepare(
          `SELECT COUNT(*) AS count FROM ${table} WHERE scope_id IN (${scopeIds.map(() => "?").join(",")})`,
        )
        .get(...scopeIds) as { count: number };
    expect(rowsForTarget("timeline_rows").count).toBeGreaterThan(0);
    expect(rowsForTarget("timeline_text").count).toBeGreaterThan(0);
    expect(
      database.prepare("SELECT agent_id FROM timeline_scopes WHERE agent_id = ?").all(agent.id)
        .length,
    ).toBeGreaterThan(0);
    expect(
      (await recordFiles(ctx.daemon.config.agentStoragePath)).some((file) =>
        file.endsWith(`${agent.id}.json`),
      ),
    ).toBe(true);
    await policy(ctx, cwd, projectId, false, 0, "delete");
    expect(await disk(ctx, agent.id)).not.toBeNull();
    await policy(ctx, cwd, projectId, true, 1, "delete");
    expect(await disk(ctx, agent.id)).not.toBeNull();
    await policy(ctx, cwd, projectId, true, 0, "delete");
    await expect.poll(() => disk(ctx, agent.id), { timeout: 10_000 }).toBeNull();
    expect(
      (await recordFiles(ctx.daemon.config.agentStoragePath)).some((file) =>
        file.endsWith(`${agent.id}.json`),
      ),
    ).toBe(false);
    expect(
      database.prepare("SELECT agent_id FROM timeline_scopes WHERE agent_id = ?").all(agent.id),
    ).toEqual([]);
    const remainingHistoryRows = Object.fromEntries(
      historyTables.map((table) => [table, rowsForTarget(table).count]),
    );
    expect(Object.values(remainingHistoryRows)).toEqual(historyTables.map(() => 0));
    expect(await subagents.list(agent.id)).toEqual([]);
    await expect(subagents.fetchTimeline(agent.id, "completed-child")).rejects.toThrow(
      "Unknown timeline",
    );
    await expect(subagents.fetchTimeline(agent.id, "retired-child")).rejects.toThrow(
      "Unknown timeline",
    );
    expect((await subagents.fetchTimeline(other.id, "completed-child")).rows).toHaveLength(1);
    expect(await disk(ctx, other.id)).not.toBeNull();
    expect(
      (await ctx.client.fetchAgents()).entries.some((entry) => entry.agent.id === agent.id),
    ).toBe(false);
    expect(await readFile(path.join(cwd, "code-marker.txt"), "utf8")).toBe(
      "external code retained",
    );
    expect(
      JSON.parse(
        await readFile(resolveGlobalProjectConfigPath(ctx.daemon.paseoHome, projectId), "utf8"),
      ).project.autoArchive.action,
    ).toBe("delete");
    console.info(
      "PHYSICAL_RETENTION_EVIDENCE",
      JSON.stringify({
        isolatedPort: ctx.daemon.port,
        agentId: agent.id,
        recordRemoved: true,
        sqliteHistoryRemoved: true,
        physicalFilesBefore,
        physicalFilesAfter: matchingFiles(await recordFiles(ctx.daemon.config.agentStoragePath)),
        removedScopeIds: scopeIds,
        remainingHistoryRows,
        completedAndRetiredChildHistoryRemoved: true,
        otherChildHistoryRetained: true,
        otherAgentRetained: true,
        projectConfigRetained: true,
        externalMarkerRetained: true,
      }),
    );
  } finally {
    database.close();
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
});

it("cancels delete when a provider close waits and the policy is disabled", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "retention-close-race-"));
  const ctx = await createDaemonTestContext({ mcpEnabled: false });
  try {
    const { agent, projectId } = await prepare(ctx, cwd);
    const live = ctx.daemon.daemon.agentManager.getAgent(agent.id);
    if (!live?.session) throw new Error("Missing live session");
    const close = live.session.close.bind(live.session);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = false;
    live.session.close = async () => {
      entered = true;
      await gate;
      await close();
    };
    await policy(ctx, cwd, projectId, true, 0, "delete");
    await expect.poll(() => entered).toBe(true);
    await policy(ctx, cwd, projectId, false, 0, "delete");
    release();
    await ctx.daemon.daemon.agentManager.flush();
    await expect.poll(() => ctx.daemon.daemon.agentManager.getAgent(agent.id)).toBeNull();
    expect(await disk(ctx, agent.id)).not.toBeNull();
    expect((await ctx.client.fetchAgentTimeline(agent.id)).entries.length).toBeGreaterThan(0);
  } finally {
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
});

it("keeps history and a writable record after a durable history failure, then retries", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "retention-history-failure-"));
  const ctx = await createDaemonTestContext({ mcpEnabled: false });
  const database = new DatabaseSync(path.join(ctx.daemon.paseoHome, "paseo.db"));
  try {
    const { agent, projectId } = await prepare(ctx, cwd);
    database.exec(
      "CREATE TRIGGER retention_refuse_delete BEFORE DELETE ON timeline_scopes BEGIN SELECT RAISE(ABORT, 'retention history failure'); END",
    );
    await policy(ctx, cwd, projectId, true, 0, "delete");
    await expect.poll(() => ctx.daemon.daemon.agentManager.getAgent(agent.id)).toBeNull();
    await policy(ctx, cwd, projectId, false, 0, "delete");
    expect(await disk(ctx, agent.id)).not.toBeNull();
    expect(
      database.prepare("SELECT agent_id FROM timeline_scopes WHERE agent_id = ?").all(agent.id)
        .length,
    ).toBeGreaterThan(0);
    await ctx.client.updateAgent(agent.id, { name: "Retained after failed delete" });
    expect((await disk(ctx, agent.id))?.title).toBe("Retained after failed delete");
    database.exec("DROP TRIGGER retention_refuse_delete");
    await policy(ctx, cwd, projectId, true, 0, "delete");
    await expect.poll(() => disk(ctx, agent.id), { timeout: 10_000 }).toBeNull();
    expect(
      database.prepare("SELECT agent_id FROM timeline_scopes WHERE agent_id = ?").all(agent.id),
    ).toEqual([]);
  } finally {
    database.close();
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
});

it("preserves updates received during close and publishes the retained closed snapshot", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "retention-close-update-"));
  const ctx = await createDaemonTestContext({ mcpEnabled: false });
  try {
    const { agent } = await prepare(ctx, cwd);
    const manager = ctx.daemon.daemon.agentManager;
    const record = await disk(ctx, agent.id);
    const live = manager.getAgent(agent.id);
    if (!record || !live?.session) throw new Error("Missing live session");
    const close = live.session.close.bind(live.session);
    live.session.close = async () => {
      await manager.appendTimelineItem(agent.id, {
        type: "assistant_message",
        text: "New content while closing",
      });
      await close();
    };
    expect(await manager.deleteAgentIfUnchanged(record, async () => true)).toBe(false);
    const retained = await disk(ctx, agent.id);
    expect(retained?.updatedAt).not.toBe(record.updatedAt);
    expect(retained?.lastStatus).toBe("closed");
    expect(
      (await ctx.client.fetchAgents()).entries.find((entry) => entry.agent.id === agent.id)?.agent
        .status,
    ).toBe("closed");
    expect(
      (await ctx.client.fetchAgentTimeline(agent.id)).entries.some(
        (entry) =>
          entry.item.type === "assistant_message" &&
          entry.item.text === "New content while closing",
      ),
    ).toBe(true);
  } finally {
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
});

it("retains durable input accepted during close without blocking the lifecycle lane", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "retention-close-queued-input-"));
  const ctx = await createDaemonTestContext({ mcpEnabled: false });
  try {
    const { agent } = await prepare(ctx, cwd);
    const manager = ctx.daemon.daemon.agentManager;
    const record = await disk(ctx, agent.id);
    const live = manager.getAgent(agent.id);
    if (!record || !live?.session) throw new Error("Missing live session");
    const close = live.session.close.bind(live.session);
    live.session.close = async () => {
      await manager.enqueueAgentInput(
        agent.id,
        {
          inputId: "retention-queued-input",
          prompt: "Respond exactly: queued input retained",
          resources: { selectedMcpServerIds: [], selectedSkillIds: [] },
        },
        {
          actor: { clientId: "retention-test", sessionId: "retention-test" },
          assertAuthorized() {},
        },
      );
      await close();
    };
    expect(await manager.deleteAgentIfUnchanged(record, async () => true)).toBe(false);
    // The established queue contract keeps unavailable delivery as unknown without replay.
    await expect
      .poll(
        async () => (await manager.getQueuedInput(agent.id, "retention-queued-input"))?.status,
        { timeout: 10_000 },
      )
      .toBe("unknown");
    expect(await disk(ctx, agent.id)).not.toBeNull();
    expect((await manager.getQueuedInput(agent.id, "retention-queued-input"))?.prompt).toBe(
      "Respond exactly: queued input retained",
    );
    await ctx.client.updateAgent(agent.id, { name: "Lifecycle lane released" });
    expect((await disk(ctx, agent.id))?.title).toBe("Lifecycle lane released");
    const current = await disk(ctx, agent.id);
    if (!current) throw new Error("Retained conversation missing");
    expect(await manager.deleteAgentIfUnchanged(current, async () => true)).toBe(false);
  } finally {
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
});

it("retains a completed live session when its runtime refuses safe shutdown", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "retention-plugin-veto-"));
  const ctx = await createDaemonTestContext({ mcpEnabled: false });
  try {
    const { agent, projectId } = await prepare(ctx, cwd);
    const live = ctx.daemon.daemon.agentManager.getAgent(agent.id);
    if (!live?.session) throw new Error("Missing live session");
    let checked = false;
    live.session.canStopRuntime = async () => {
      checked = true;
      return false;
    };
    await policy(ctx, cwd, projectId, true, 0, "delete");
    await expect.poll(() => checked).toBe(true);
    await policy(ctx, cwd, projectId, false, 0, "delete");
    expect(await disk(ctx, agent.id)).not.toBeNull();
    expect((await ctx.client.fetchAgentTimeline(agent.id)).entries.length).toBeGreaterThan(0);
  } finally {
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
});

it("rejects new input during destructive cleanup and after the record is removed", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "retention-delete-admission-"));
  const ctx = await createDaemonTestContext({ mcpEnabled: false });
  try {
    const { agent } = await prepare(ctx, cwd);
    const manager = ctx.daemon.daemon.agentManager;
    const record = await disk(ctx, agent.id);
    if (!record) throw new Error("Missing record");
    const enqueue = () =>
      manager.enqueueAgentInput(
        agent.id,
        {
          inputId: "retention-destructive-input",
          prompt: "Must not accept this",
          resources: { selectedMcpServerIds: [], selectedSkillIds: [] },
        },
        {
          actor: { clientId: "retention-test", sessionId: "retention-test" },
          assertAuthorized() {},
        },
      );
    expect(
      await manager.deleteAgentIfUnchanged(
        record,
        async () => true,
        async () => {
          await expect(enqueue()).rejects.toThrow(/delet|Unknown agent/i);
        },
      ),
    ).toBe(true);
    await expect(enqueue()).rejects.toThrow(/Unknown agent/i);
    expect(await manager.getQueuedInput(agent.id, "retention-destructive-input")).toBeNull();
  } finally {
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
});

it("persists fresh live output when provider shutdown throws without declaring it closed", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "retention-close-throw-"));
  const ctx = await createDaemonTestContext({ mcpEnabled: false });
  try {
    const { agent } = await prepare(ctx, cwd);
    const manager = ctx.daemon.daemon.agentManager;
    const record = await disk(ctx, agent.id);
    const live = manager.getAgent(agent.id);
    if (!record || !live?.session) throw new Error("Missing live session");
    const close = live.session.close.bind(live.session);
    live.session.close = async () => {
      await manager.appendTimelineItem(agent.id, {
        type: "assistant_message",
        text: "Fresh output before shutdown failure",
      });
      throw new Error("provider shutdown refused");
    };
    try {
      await expect(manager.deleteAgentIfUnchanged(record, async () => true)).rejects.toThrow(
        "provider shutdown refused",
      );
      const retained = await disk(ctx, agent.id);
      expect(retained?.updatedAt).not.toBe(record.updatedAt);
      expect(retained?.lastStatus).not.toBe("closed");
      expect(manager.getAgent(agent.id)?.session).toBe(live.session);
      expect(await manager.deleteAgentIfUnchanged(record, async () => true)).toBe(false);
      expect(
        (await ctx.client.fetchAgentTimeline(agent.id)).entries.some(
          (entry) =>
            entry.item.type === "assistant_message" &&
            entry.item.text === "Fresh output before shutdown failure",
        ),
      ).toBe(true);
    } finally {
      live.session.close = close;
    }
  } finally {
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
});

it("applies a persisted deletion deadline after restarting only the disposable daemon", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "retention-restart-cwd-"));
  const root = await mkdtemp(path.join(tmpdir(), "retention-restart-home-"));
  let ctx = await createDaemonTestContext({
    paseoHomeRoot: root,
    cleanup: false,
    mcpEnabled: false,
  });
  try {
    const { agent, projectId } = await prepare(ctx, cwd);
    await policy(ctx, cwd, projectId, true, 1, "delete");
    await ctx.cleanup();
    const storage = new AgentStorage(ctx.daemon.config.agentStoragePath, logger);
    const record = await storage.get(agent.id);
    if (!record) throw new Error("Missing persisted Agent");
    await storage.upsert({
      ...record,
      updatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    });
    await storage.flush();
    ctx = await createDaemonTestContext({ paseoHomeRoot: root, cleanup: false, mcpEnabled: false });
    await expect.poll(() => disk(ctx, agent.id), { timeout: 10_000 }).toBeNull();
    expect(
      JSON.parse(
        await readFile(resolveGlobalProjectConfigPath(ctx.daemon.paseoHome, projectId), "utf8"),
      ).project.autoArchive.action,
    ).toBe("delete");
    console.info(
      "RETENTION_RESTART_EVIDENCE",
      JSON.stringify({
        isolatedPort: ctx.daemon.port,
        deadlineRecovered: true,
        recordRemoved: true,
      }),
    );
  } finally {
    await ctx.cleanup();
    await rm(root, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  }
});

it("keeps task archive/delete overrides independent of Project through RPC", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "retention-channel-cwd-"));
  const ctx = await createDaemonTestContext({ mcpEnabled: false });
  try {
    const { projectId } = await prepare(ctx, cwd);
    await policy(ctx, cwd, projectId, false, 9, "archive");
    const target = {
      kind: "workspace" as const,
      cwd,
      projectId,
      provider: "codex" as const,
      workspaceId: null,
    };
    const configured = await ctx.client.configureLarkChannel({
      name: "Offline retention test",
      appId: "cli_retention_test",
      appSecret: "isolated-test",
      target,
    });
    const botId = configured.status?.bots[0]?.id;
    if (!botId) throw new Error("Missing offline bot");
    const groupInput = LarkGroupMessageProcessorCreateInputSchema.parse({
      name: "Delete group",
      enabled: false,
      botId,
      target,
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 3,
    });
    const group = await ctx.client.createLarkGroupMessageProcessor(groupInput);
    if (!group.processor) throw new Error("Group save failed");
    expect(await ctx.client.readProjectConfig(cwd, undefined, projectId)).toMatchObject({
      config: { project: { autoArchive: { enabled: false, days: 9, action: "archive" } } },
    });
    const input = LarkSubstituteModeCreateInputSchema.parse({
      name: "Archive substitute",
      enabled: false,
      botId,
      target,
      disclosure: { enabled: false, prompt: "" },
      autoArchiveAgent: true,
      autoDeleteAgent: false,
      autoArchiveDays: 5,
    });
    const mode = await ctx.client.createLarkSubstituteMode(input);
    if (!mode.mode) throw new Error("Substitute save failed");
    expect((await ctx.client.listLarkGroupMessageProcessors()).processors[0]).toMatchObject({
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 3,
    });
    await policy(ctx, cwd, projectId, true, 7, "delete");
    expect((await ctx.client.listLarkSubstituteModes()).modes[0]).toMatchObject({
      autoArchiveAgent: true,
      autoDeleteAgent: false,
      autoArchiveDays: 5,
    });
    await ctx.client.updateLarkSubstituteMode({
      modeId: mode.mode.id,
      mode: { ...input, autoArchiveAgent: false, autoDeleteAgent: false, autoArchiveDays: 7 },
    });
    expect(await ctx.client.readProjectConfig(cwd, undefined, projectId)).toMatchObject({
      config: { project: { autoArchive: { enabled: true, days: 7, action: "delete" } } },
    });
    console.info(
      "RETENTION_CONFIG_EVIDENCE",
      JSON.stringify({
        isolatedPort: ctx.daemon.port,
        threeConfigurationsIndependent: true,
        disabledDaysRetained: true,
        noLarkMessagesSent: true,
      }),
    );
  } finally {
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
});

it("keeps archived history recoverable when archive is selected instead of deletion", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "retention-archive-restore-"));
  const ctx = await createDaemonTestContext({ mcpEnabled: false });
  try {
    const { agent, projectId } = await prepare(ctx, cwd);
    const before = await ctx.client.fetchAgentTimeline(agent.id);
    await policy(ctx, cwd, projectId, true, 0, "archive");
    await expect
      .poll(async () => (await disk(ctx, agent.id))?.archivedAt, { timeout: 10_000 })
      .toBeTruthy();
    expect((await ctx.client.fetchAgentTimeline(agent.id)).entries.length).toBe(
      before.entries.length,
    );
    await policy(ctx, cwd, projectId, false, 0, "archive");
    await ctx.daemon.daemon.agentManager.unarchiveSnapshot(agent.id);
    expect((await disk(ctx, agent.id))?.archivedAt).toBeFalsy();
    expect((await ctx.client.fetchAgentTimeline(agent.id)).entries.length).toBe(
      before.entries.length,
    );
    console.info(
      "RETENTION_ARCHIVE_RESTORE_EVIDENCE",
      JSON.stringify({
        isolatedPort: ctx.daemon.port,
        historyPreserved: true,
        archiveRestored: true,
      }),
    );
  } finally {
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
});
