import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  AlertTroubleshooterConfigSchema,
  AlertTroubleshooterTaskSchema,
} from "@getpaseo/protocol/messages";
import {
  executeArgosAgentPipeline,
  type ArgosAgentOrchestratorDependencies,
} from "./argos-agent-orchestrator.js";
import type { AlertTroubleshooterRecordExecutionInput } from "./alert-troubleshooter-agent-execution.js";

it("guards Argos business commands before prepare and accepts only normal original artifact paths", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "argos-task-access-"));
  const commands: string[] = [];
  const artifacts: unknown[] = [];
  const unexpected = async () => {
    throw new Error("unexpected command");
  };
  const dependencies: ArgosAgentOrchestratorDependencies = {
    prepareAgentData: async () => {
      commands.push("prepare");
      throw new Error("prepare called");
    },
    publishDocument: unexpected,
    publishSop: unexpected,
    validateResultDirectory: unexpected,
    closeReadyWorkItem: unexpected,
    buildRunSummary: unexpected,
    renderRunReport: unexpected,
  };
  const config = AlertTroubleshooterConfigSchema.parse({
    bot: { kind: "existing", botId: "bot" },
    chats: [{ chatId: "chat" }],
    attributionRecordRoot: "https://example.feishu.cn/wiki/original",
    troubleshootingSopDoc: "https://example.feishu.cn/wiki/sop",
  });
  const item = AlertTroubleshooterTaskSchema.parse({
    id: "task",
    recordId: "record",
    uniqueId: "unique",
    resultId: "result",
    tableDate: "20261206",
    messageId: null,
    trigger: "manual",
    status: "running",
    matchedCount: 1,
    attempts: 1,
    queuedAt: "",
    updatedAt: "",
    agentId: null,
    error: null,
  });
  const input: AlertTroubleshooterRecordExecutionInput = {
    config,
    item,
    workspace: { cwd: home, workspaceId: "workspace" },
    prompt: "",
    closeContext: {
      baseToken: "base",
      tableId: "table",
      parentWikiToken: "original",
      targetSpaceId: "space",
    },
    project: {
      projectId: "project",
      rootPath: home,
      kind: "non_git",
      displayName: "test",
      projectKey: null,
      customName: null,
      customIconRevision: null,
      parentProjectId: null,
      createdAt: "",
      updatedAt: "",
      archivedAt: null,
    },
    state: {
      pluginId: "plugin",
      appId: "app",
      projectId: "project",
      knowledge: "",
      data: {},
      document: null,
      conversation: [],
      createdAt: "",
      updatedAt: "",
    },
    record: {
      recordId: "record",
      uniqueId: "unique",
      resultId: "result",
      ruleId: "rule",
      tableDate: "20261206",
      messageId: null,
      chatId: null,
      chatName: null,
      messageText: "",
      messageTime: null,
      trigger: "manual",
    },
    launchAgent: unexpected,
    continueAgent: unexpected,
    beforeBusinessWrite: async () => {
      throw new Error("identity mismatch");
    },
    acceptOriginalResources: async (resources) => {
      artifacts.push(resources);
    },
  };
  try {
    await expect(executeArgosAgentPipeline(input, dependencies)).rejects.toThrow(
      "identity mismatch",
    );
    expect(commands).toEqual([]);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({
      resultDirectory: expect.stringContaining(home),
      workItemsFile: expect.stringContaining(home),
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
