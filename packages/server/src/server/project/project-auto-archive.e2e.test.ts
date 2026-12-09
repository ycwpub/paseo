import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { describe, expect, it } from "vitest";
import {
  createDaemonTestContext,
  type DaemonTestContext,
} from "../test-utils/daemon-test-context.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { FileBackedWorkspaceRegistry } from "../workspace-registry.js";
import { resolveGlobalProjectConfigPath } from "./project-config-storage.js";
import {
  LarkGroupMessageProcessorCreateInputSchema,
  LarkSubstituteModeCreateInputSchema,
} from "@getpaseo/protocol/messages";

const logger = pino({ level: "silent" });
async function onDisk(ctx: DaemonTestContext, agentId: string) {
  const storage = new AgentStorage(ctx.daemon.config.agentStoragePath, logger);
  return storage.get(agentId);
}
async function prepare(ctx: DaemonTestContext, cwd: string) {
  const agent = await ctx.client.createAgent({
    provider: "codex",
    cwd,
    initialPrompt: "Respond with exactly: archive acceptance",
  });
  await expect
    .poll(async () => (await ctx.daemon.daemon.agentStorage.get(agent.id))?.lastStatus, {
      timeout: 10_000,
    })
    .toBe("idle");
  if (!agent.workspaceId) throw new Error("Missing workspace binding");
  const workspaces = new FileBackedWorkspaceRegistry(
    path.join(ctx.daemon.paseoHome, "projects", "workspaces.json"),
    logger,
  );
  const workspace = await workspaces.get(agent.workspaceId);
  if (!workspace) throw new Error("Workspace was not physically persisted");
  return { agent, projectId: workspace.projectId };
}
async function policy(
  ctx: DaemonTestContext,
  cwd: string,
  projectId: string,
  enabled: boolean,
  days: number,
) {
  const config = await ctx.client.readProjectConfig(cwd, undefined, projectId);
  if (!config.ok) throw new Error(`Read error: ${JSON.stringify(config.error)}`);
  const saved = await ctx.client.writeProjectConfig({
    repoRoot: cwd,
    projectId,
    expectedRevision: config.revision,
    config: {
      ...config.config,
      project: { ...config.config?.project, autoArchive: { enabled, days } },
    },
  });
  if (!saved.ok) throw new Error(`Write error: ${JSON.stringify(saved.error)}`);
  const configPath = resolveGlobalProjectConfigPath(ctx.daemon.paseoHome, projectId);
  expect(JSON.parse(await readFile(configPath, "utf8")).project.autoArchive).toEqual({
    enabled,
    days,
  });
}
describe("Project auto archive with a real isolated daemon", () => {
  it("persists immediate archive through the real lifecycle after enabling zero days", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "archive-agent-cwd-"));
    const ctx = await createDaemonTestContext();
    try {
      const { agent, projectId } = await prepare(ctx, cwd);
      expect(await onDisk(ctx, agent.id)).not.toBeNull();
      await policy(ctx, cwd, projectId, false, 0);
      expect((await onDisk(ctx, agent.id))?.archivedAt).toBeFalsy();
      await policy(ctx, cwd, projectId, true, 1);
      expect((await onDisk(ctx, agent.id))?.archivedAt).toBeFalsy();
      await policy(ctx, cwd, projectId, true, 0);
      await expect
        .poll(async () => (await onDisk(ctx, agent.id))?.archivedAt, { timeout: 10_000 })
        .toBeTruthy();
      expect(ctx.daemon.daemon.agentManager.getAgent(agent.id)?.lifecycle).not.toBe("running");
    } finally {
      await ctx.cleanup();
      await rm(cwd, { recursive: true, force: true });
    }
  });
  it("reopens durable updatedAt deadlines after an actual daemon restart", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "archive-restart-cwd-"));
    const root = await mkdtemp(path.join(tmpdir(), "archive-restart-home-"));
    let ctx = await createDaemonTestContext({ paseoHomeRoot: root, cleanup: false });
    try {
      const { agent, projectId } = await prepare(ctx, cwd);
      await policy(ctx, cwd, projectId, true, 1);
      await ctx.cleanup();
      const storage = new AgentStorage(ctx.daemon.config.agentStoragePath, logger);
      const previous = await storage.get(agent.id);
      if (!previous) throw new Error("Agent was not physically persisted");
      await storage.upsert({
        ...previous,
        updatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        lastActivityAt: new Date().toISOString(),
      });
      await storage.flush();
      ctx = await createDaemonTestContext({ paseoHomeRoot: root, cleanup: false });
      await expect
        .poll(async () => (await onDisk(ctx, agent.id))?.archivedAt, { timeout: 10_000 })
        .toBeTruthy();
    } finally {
      await ctx.cleanup();
      await rm(root, { recursive: true, force: true });
      await rm(cwd, { recursive: true, force: true });
    }
  });
  it("synchronizes Project, substitute and group processor settings through actual RPC and files", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "archive-config-cwd-"));
    const ctx = await createDaemonTestContext();
    try {
      const { projectId } = await prepare(ctx, cwd);
      const target = {
        kind: "workspace" as const,
        provider: "codex" as const,
        cwd,
        projectId,
        model: null,
        modeId: null,
        thinkingOptionId: null,
        workspaceId: null,
      };
      const configured = await ctx.client.configureLarkChannel({
        name: "Isolated archive test",
        appId: "cli_archive_test",
        appSecret: "isolated-test",
        target,
      });
      const botId = configured.status?.bots[0]?.id;
      if (!botId) throw new Error("Offline robot config failed");
      const processorInput = LarkGroupMessageProcessorCreateInputSchema.parse({
        name: "Archive group",
        enabled: false,
        botId,
        target,
        autoArchiveAgent: true,
        autoArchiveDays: 3,
      });
      const group = await ctx.client.createLarkGroupMessageProcessor(processorInput);
      if (!group.processor) throw new Error("Group config failed");
      let config = await ctx.client.readProjectConfig(cwd, undefined, projectId);
      if (!config.ok) throw new Error("Project read failed");
      expect(config.config?.project?.autoArchive).toEqual({
        enabled: true,
        days: 3,
        action: "archive",
      });
      const substitute = await ctx.client.createLarkSubstituteMode(
        LarkSubstituteModeCreateInputSchema.parse({
          name: "Archive substitute",
          enabled: false,
          botId,
          target,
          disclosure: { enabled: false, prompt: "" },
          autoArchiveAgent: false,
          autoArchiveDays: 5,
        }),
      );
      if (!substitute.mode) throw new Error("Substitute config failed");
      expect((await ctx.client.listLarkGroupMessageProcessors()).processors[0]).toMatchObject({
        autoArchiveAgent: false,
        autoArchiveDays: 5,
      });
      await policy(ctx, cwd, projectId, true, 7);
      await expect
        .poll(async () => (await ctx.client.listLarkSubstituteModes()).modes[0]?.autoArchiveDays, {
          timeout: 5_000,
        })
        .toBe(7);
      expect((await ctx.client.listLarkGroupMessageProcessors()).processors[0]).toMatchObject({
        autoArchiveAgent: true,
        autoArchiveDays: 7,
      });
      const { autoArchiveDays: _days, ...unrelated } = processorInput;
      await ctx.client.updateLarkGroupMessageProcessor({
        processorId: group.processor.id,
        processor: { ...unrelated, name: "Renamed only" },
      });
      config = await ctx.client.readProjectConfig(cwd, undefined, projectId);
      if (!config.ok) throw new Error("Project read failed");
      expect(config.config?.project?.autoArchive).toEqual({ enabled: true, days: 7 });
      expect(
        JSON.parse(
          await readFile(resolveGlobalProjectConfigPath(ctx.daemon.paseoHome, projectId), "utf8"),
        ).project.autoArchive,
      ).toEqual({ enabled: true, days: 7 });
    } finally {
      await ctx.cleanup();
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
