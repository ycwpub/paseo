import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { expect, test } from "vitest";
import pino from "pino";
import {
  LarkGroupMessageProcessorCreateInputSchema,
  LarkSubstituteModeCreateInputSchema,
} from "@getpaseo/protocol/messages";
import { createTestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import { createDaemonTestContext } from "../../test-utils/daemon-test-context.js";
import { AgentStorage } from "../../agent/agent-storage.js";
import { FileBackedWorkspaceRegistry } from "../../workspace-registry.js";

test("bot retention executes real daemon archive and delete without changing Project defaults", async () => {
  const ctx = await createDaemonTestContext({ mcpEnabled: false });
  const cwd = await mkdtemp(path.join(tmpdir(), "lark-bot-retention-"));
  const logger = pino({ level: "silent" });
  const database = new DatabaseSync(path.join(ctx.daemon.paseoHome, "paseo.db"));
  const disk = (id: string) => new AgentStorage(ctx.daemon.config.agentStoragePath, logger).get(id);
  try {
    const configured = await ctx.client.configureLarkChannel({
      createNew: true,
      name: "retention bot",
    });
    const bot = configured.status?.bots[0];
    if (!bot || configured.error) throw new Error(configured.error ?? "Missing bot");
    const labels = { channel: "lark", "lark.botId": bot.id };
    const agent = await ctx.client.createAgent({
      provider: "codex",
      cwd,
      initialPrompt: "Respond exactly: bot retention evidence",
      background: false,
    });
    await expect
      .poll(async () => (await disk(agent.id))?.lastTurnOutcome, { timeout: 10_000 })
      .toBe("completed");
    await ctx.daemon.daemon.agentManager.setLabels(agent.id, labels);
    const registry = new FileBackedWorkspaceRegistry(
      path.join(ctx.daemon.paseoHome, "projects", "workspaces.json"),
      logger,
    );
    const workspace = agent.workspaceId ? await registry.get(agent.workspaceId) : null;
    if (!workspace) throw new Error("Missing workspace");
    const projectId = workspace.projectId;
    const projectBefore = await ctx.client.readProjectConfig(cwd, undefined, projectId);
    expect(projectBefore.ok).toBe(true);
    const target = { kind: "workspace" as const, cwd, workspaceId: null, projectId };
    const settings = await ctx.client.configureLarkChannel({
      botId: bot.id,
      target,
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 1,
    });
    expect(settings.error).toBeNull();
    expect(await disk(agent.id)).not.toBeNull();
    expect(
      database.prepare("SELECT id FROM timeline_scopes WHERE agent_id = ?").all(agent.id).length,
    ).toBeGreaterThan(0);
    const deletion = await ctx.client.configureLarkChannel({ botId: bot.id, autoArchiveDays: 0 });
    expect(deletion.error).toBeNull();
    await expect.poll(() => disk(agent.id), { timeout: 10_000 }).toBeNull();
    expect(
      database.prepare("SELECT id FROM timeline_scopes WHERE agent_id = ?").all(agent.id),
    ).toEqual([]);
    const archiveSettings = await ctx.client.configureLarkChannel({
      botId: bot.id,
      autoArchiveAgent: true,
      autoDeleteAgent: false,
      autoArchiveDays: 0,
    });
    expect(archiveSettings.error).toBeNull();
    const archived = await ctx.client.createAgent({
      provider: "codex",
      cwd,
      background: false,
      initialPrompt: "Respond exactly: archive evidence",
    });
    await expect
      .poll(async () => (await disk(archived.id))?.lastTurnOutcome, { timeout: 10_000 })
      .toBe("completed");
    await ctx.daemon.daemon.agentManager.setLabels(archived.id, labels);
    await ctx.client.configureLarkChannel({ botId: bot.id, autoArchiveDays: 0 });
    await expect
      .poll(async () => (await disk(archived.id))?.archivedAt, { timeout: 10_000 })
      .toBeTruthy();
    expect((await disk(archived.id))?.background).not.toBe(true);
    expect(
      database.prepare("SELECT id FROM timeline_scopes WHERE agent_id = ?").all(archived.id).length,
    ).toBeGreaterThan(0);
    const projectAfter = await ctx.client.readProjectConfig(cwd, undefined, projectId);
    expect(projectAfter.ok).toBe(true);
    if (projectBefore.ok && projectAfter.ok)
      expect(projectAfter.config).toEqual(projectBefore.config);
    console.info(
      "BOT_RETENTION_PHYSICAL_EVIDENCE",
      JSON.stringify({
        isolatedPort: ctx.daemon.port,
        botId: bot.id,
        deletedAgentId: agent.id,
        deletedRecord: true,
        deletedSqliteHistory: true,
        archivedAgentId: archived.id,
        archivedRecordRetained: true,
        archivedHistoryRetained: true,
        projectDefaultsUnchanged: true,
      }),
    );
  } finally {
    database.close();
    await ctx.cleanup();
    await rm(cwd, { recursive: true, force: true });
  }
}, 30_000);

test("real isolated bot configure RPC persists preference and preserves task preferences", async () => {
  const daemon = await createTestPaseoDaemon();
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.19.2",
  });
  try {
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    expect(client.getLastServerInfoMessage()?.features?.larkBotAnswerEvaluations).toBe(true);
    expect(client.getLastServerInfoMessage()).toMatchObject({
      features: { larkAnswerCardActions: true },
    });
    expect(client.getLastServerInfoMessage()?.features?.larkBotRetention).toBe(true);
    const configured = await client.configureLarkChannel({ createNew: true, name: "isolated bot" });
    expect(configured.error).toBeNull();
    const bot = configured.status?.bots[0];
    if (!bot) throw new Error("Bot configuration missing");
    expect(bot.answerEvaluationEnabled).toBe(false);
    const actions = [
      { id: "docs", type: "link" as const, label: "文档", url: "https://example.com/docs" },
    ];
    const custom = await client.configureLarkChannel({ botId: bot.id, answerCardActions: actions });
    expect(custom.error).toBeNull();
    expect(custom.status).toMatchObject({ bots: [{ answerCardActions: actions }] });
    const target = { kind: "workspace", cwd: null, workspaceId: null };
    const substitute = await client.createLarkSubstituteMode(
      LarkSubstituteModeCreateInputSchema.parse({
        name: "substitute",
        enabled: false,
        botId: bot.id,
        target,
        disclosure: { enabled: true, prompt: "" },
        answerEvaluationEnabled: true,
        autoArchiveAgent: true,
        autoArchiveDays: 5,
      }),
    );
    const processor = await client.createLarkGroupMessageProcessor(
      LarkGroupMessageProcessorCreateInputSchema.parse({
        name: "processor",
        enabled: false,
        botId: bot.id,
        target,
        answerEvaluationEnabled: false,
        autoArchiveAgent: false,
        autoDeleteAgent: true,
        autoArchiveDays: 9,
      }),
    );
    expect(substitute.mode?.answerEvaluationEnabled).toBe(true);
    expect(processor.processor?.answerEvaluationEnabled).toBe(false);
    for (const enabled of [true, false]) {
      const saved = await client.configureLarkChannel({
        botId: bot.id,
        answerEvaluationEnabled: enabled,
        autoArchiveAgent: enabled,
        autoDeleteAgent: !enabled,
        autoArchiveDays: enabled ? 3 : 0,
      });
      expect(saved.error).toBeNull();
      expect(saved.status?.bots[0]?.answerEvaluationEnabled).toBe(enabled);
      expect(saved.status).toMatchObject({ bots: [{ answerCardActions: actions }] });
      expect(saved.status?.bots[0]).toMatchObject({
        autoArchiveAgent: enabled,
        autoDeleteAgent: !enabled,
        autoArchiveDays: enabled ? 3 : 0,
      });
      const persisted = JSON.parse(
        await readFile(path.join(daemon.paseoHome, "channels", "lark.json"), "utf8"),
      );
      expect(persisted.bots[0].config.answerEvaluationEnabled).toBe(enabled);
      expect(persisted.bots[0].config.autoArchiveDays).toBe(enabled ? 3 : 0);
      const reopened = await LarkChannelStore.open({
        paseoHome: daemon.paseoHome,
        logger: pino({ level: "silent" }),
      });
      expect(reopened.getStatus().bots[0]?.answerEvaluationEnabled).toBe(enabled);
      expect(reopened.getStatus()).toMatchObject({ bots: [{ answerCardActions: actions }] });
      expect(reopened.getStatus().bots[0]).toMatchObject({
        autoArchiveAgent: enabled,
        autoDeleteAgent: !enabled,
        autoArchiveDays: enabled ? 3 : 0,
      });
    }
    const modes = await client.listLarkSubstituteModes();
    const processors = await client.listLarkGroupMessageProcessors();
    expect(modes.modes.find((mode) => mode.id === substitute.mode?.id)).toMatchObject({
      autoArchiveAgent: true,
      autoArchiveDays: 5,
    });
    expect(processors.processors.find((item) => item.id === processor.processor?.id)).toMatchObject(
      { autoDeleteAgent: true, autoArchiveDays: 9 },
    );
    expect(
      modes.modes.find((mode) => mode.id === substitute.mode?.id)?.answerEvaluationEnabled,
    ).toBe(true);
    expect(
      processors.processors.find((item) => item.id === processor.processor?.id)
        ?.answerEvaluationEnabled,
    ).toBe(false);
  } finally {
    await client.close();
    await daemon.close();
  }
}, 30000);
