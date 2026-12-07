import { mkdtemp, rm, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  BambooTroubleshooterConfigSchema,
  type AlertTaskOriginalResources,
} from "@getpaseo/protocol/messages";
import type { AlertTroubleshooterRecordExecutionInput } from "./alert-troubleshooter-agent-execution.js";
import {
  bambooAgentArtifactPaths,
  ensureBambooAgentArtifactDirectories,
  writeBambooAgentJsonAtomic,
} from "./bamboo-agent-artifact-store.js";
import { reviewBambooAgentArtifacts } from "./bamboo-agent-review-gate.js";
import {
  executeBambooAgentPipeline,
  defaultBambooAgentOrchestratorDependencies,
} from "./bamboo-agent-orchestrator.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function execution() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "progress-accepted-"));
  roots.push(cwd);
  const accepted: AlertTaskOriginalResources[] = [];
  const input: AlertTroubleshooterRecordExecutionInput = {
    config: BambooTroubleshooterConfigSchema.parse({
      version: 4,
      enabled: true,
      listenEnabled: true,
      troubleshootingEnabled: true,
      botId: "bot",
      chats: [{ chatId: "test-chat", name: "Test" }],
      target: { kind: "default" },
      attributionRecordRoot: "https://a.feishu.cn/wiki/root",
      troubleshootingSopDoc: "https://a.feishu.cn/wiki/sop",
      troubleshootingSkills: [],
      referenceFeishuDocs: [],
      promptTemplate: "",
      queuePollIntervalMinutes: 5,
      dateLookbackDays: 2,
      schedule: {
        enabled: false,
        intervalMinutes: 30,
        lookbackMinutes: 120,
        excludeRecentMinutes: 0,
      },
    }),
    state: {
      pluginId: "bamboo-reconciliation-troubleshooter",
      appId: "app",
      projectId: "project",
      defaultAgent: { provider: "codex", model: "gpt-5.6" },
      knowledge: "",
      data: {},
      document: null,
      conversation: [],
      createdAt: "2026-12-06",
      updatedAt: "2026-12-06",
    },
    project: {
      projectId: "project",
      rootPath: cwd,
      kind: "non_git",
      displayName: "Test",
      projectKey: null,
      customName: null,
      customIconRevision: null,
      parentProjectId: null,
      archivedAt: null,
      createdAt: "2026-12-06",
      updatedAt: "2026-12-06",
    },
    record: {
      recordId: "record",
      resultId: "123",
      uniqueId: "123",
      ruleId: "456",
      taskName: "Alert",
      tableDate: "20261206",
      trigger: "table",
      status: "processing",
      messageId: "msg",
    },
    item: {
      id: "queue",
      recordId: "record",
      uniqueId: "123",
      resultId: "123",
      tableDate: "20261206",
      messageId: "msg",
      trigger: "table",
      status: "running",
      matchedCount: 1,
      attempts: 1,
      queuedAt: "2026-12-06",
      updatedAt: "2026-12-06",
      agentId: null,
      error: null,
    },
    workspace: { workspaceId: "original-workspace", cwd },
    prompt: "",
    closeContext: {
      baseToken: "base",
      tableId: "table",
      parentWikiToken: "parent",
      targetSpaceId: "space",
    },
    acceptOriginalResources: async (resources) => {
      accepted.push(resources);
    },
    launchAgent: async () => {
      throw new Error("unexpected launch");
    },
    continueAgent: async () => {
      throw new Error("unexpected continuation");
    },
  };
  return { input, accepted };
}
it("captures exact Bamboo original attempt before preparation without inspecting or creating provenance later", async () => {
  const { input, accepted } = await execution();
  await expect(
    executeBambooAgentPipeline(input, {
      ...defaultBambooAgentOrchestratorDependencies,
      prepareAgentData: async () => {
        throw new Error("stop-before-preparation");
      },
    }),
  ).rejects.toThrow("stop-before-preparation");
  const paths = bambooAgentArtifactPaths({
    workspaceCwd: input.workspace.cwd,
    resultId: "123",
    queueItemId: "queue",
    attempt: 1,
  });
  expect(accepted).toEqual([
    {
      workspaceId: "original-workspace",
      workspaceCwd: input.workspace.cwd,
      resultDirectory: paths.runDirectory,
      workItemsFile: paths.workItems,
      originalArtifactAttempt: 1,
      recordWorkflowRefs: input.closeContext,
    },
  ]);
});
it("captures the actual accepted reviewer in the existing normal review input", async () => {
  const { input, accepted } = await execution();
  const paths = bambooAgentArtifactPaths({
    workspaceCwd: input.workspace.cwd,
    resultId: "123",
    queueItemId: "queue",
    attempt: 1,
  });
  await ensureBambooAgentArtifactDirectories(paths);
  input.launchAgent = async (stage) => {
    await stage.onAgentAccepted?.("accepted-reviewer");
    const manifest = JSON.parse(await readFile(paths.reviewInput, "utf8")) as {
      checked_files: string[];
    };
    await writeBambooAgentJsonAtomic(paths.reviewResult, {
      review_passed: true,
      blockers: [],
      required_rework_prompt: "",
      checked_files: manifest.checked_files,
      validation_command: "validate",
      review_summary: "checked",
    });
    return { agentId: "accepted-reviewer", lastMessage: null };
  };
  expect(
    (
      await reviewBambooAgentArtifacts({
        execution: input,
        paths,
        resultId: "123",
        round: 2,
        validation: { overallValid: true },
      })
    ).passed,
  ).toBe(true);
  expect(accepted).toEqual([
    { stageAgents: [{ stage: "review", round: 2, agentId: "accepted-reviewer" }] },
  ]);
  expect(JSON.parse(await readFile(paths.reviewInput, "utf8"))).toMatchObject({
    version: 1,
    result_id: "123",
    round: 2,
    agent_id: "accepted-reviewer",
    output_file: paths.reviewResult,
  });
});
