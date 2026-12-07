import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  AlertTroubleshooterConfigSchema,
  AlertTroubleshooterTaskSchema,
} from "@getpaseo/protocol/messages";
import type { AlertTroubleshooterRecordExecutionInput } from "./alert-troubleshooter-agent-execution.js";
import { argosAgentArtifactPaths, writeArgosJsonAtomic } from "./argos-agent-artifact-store.js";
import {
  executeArgosAgentPipeline,
  type ArgosAgentOrchestratorDependencies,
} from "./argos-agent-orchestrator.js";
import { AlertTroubleshooterQueueStore } from "./alert-troubleshooter-queue-store.js";
import { AlertTroubleshooterPendingError } from "./alert-troubleshooter-failure-policy.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function harness() {
  const home = await mkdtemp(path.join(os.tmpdir(), "task-argos-resume-"));
  homes.push(home);
  const paths = argosAgentArtifactPaths({
    workspaceCwd: home,
    resultId: "result",
    queueItemId: "task",
    attempt: 1,
  });
  const calls: string[] = [];
  const launches: Array<{ stage: string; env: unknown }> = [];
  const continuations: Array<{ agentId: string; env: unknown }> = [];
  let failStage: string | null = null;
  let failCloseAfterAudit = false;
  let failReviewAfterArtifact = false;
  let reviewCount = 0;
  let reviewPasses: boolean[] = [true];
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
  const writeStage = async (stage: string) => {
    if (stage === "investigation") {
      await writeArgosJsonAtomic(paths.investigationResult, {
        version: 1,
        result_id: "result",
        status: "succeeded",
        summary: "proven",
        attribution_result: "[有效告警]下游依赖异常",
        rule_id: "rule",
        rule_name: "rule",
        evidence_items: [{ category: "metric", source: "test", summary: "current window" }],
        writeback_owner: "parent_orchestrator",
      });
      await writeFile(paths.investigationReport, "# original evidence\n");
      await writeFile(paths.ruleSopDraft, "# stable rule\n");
    } else if (stage === "sop_summary") {
      await writeArgosJsonAtomic(paths.sopSummaryResult, {
        version: 1,
        result_id: "result",
        status: "ready",
        summary: "sop",
        rule_id: "rule",
      });
      await writeFile(paths.totalSopMarkdown, "# total\n");
      await writeFile(paths.ruleSopMarkdown, "# rule\n");
    } else if (stage === "review") {
      const review = JSON.parse(await readFile(paths.reviewInput, "utf8")) as {
        checked_files: string[];
      };
      const passed = reviewPasses[Math.min(reviewCount++, reviewPasses.length - 1)]!;
      await writeArgosJsonAtomic(paths.reviewResult, {
        review_passed: passed,
        blockers: passed ? [] : ["needs current trace"],
        required_rework_prompt: passed ? "" : "check original evidence",
        checked_files: review.checked_files,
        validation_command: "validate-result-dir",
        review_summary: "checked",
      });
    }
  };
  const input: AlertTroubleshooterRecordExecutionInput = {
    config,
    item,
    workspace: { cwd: home, workspaceId: "workspace" },
    prompt: "original task",
    commandEnvironment: {
      LARK_APP_ID: "app-A",
      BYTEDCLI_PROFILE: "profile-A",
      LARKSUITE_CLI_PROFILE: "lark-A",
      TASK_TEST_REVISION: "r1",
      HTTPS_PROXY: "managed-network",
    },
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
    acceptOriginalResources: async (resources) => {
      item.originalResources = {
        ...resources,
        ...item.originalResources,
        stageAgents: [
          ...(item.originalResources?.stageAgents ?? []),
          ...(resources.stageAgents ?? []),
        ],
      };
    },
    launchAgent: async (stage) => {
      launches.push({ stage: stage.stage, env: stage.env });
      const agentId = stage.stage === "investigation" ? "original-G" : `original-${stage.stage}`;
      await stage.onAgentAccepted?.(agentId);
      if (!item.agentId) item.agentId = agentId;
      if (failStage === stage.stage) throw new Error("token expired before stage output");
      await writeStage(stage.stage === "investigation_rework" ? "investigation" : stage.stage);
      if (stage.stage === "review" && failReviewAfterArtifact)
        throw new Error("lost completed review return");
      return { agentId, lastMessage: null };
    },
    continueAgent: async (agentId, stage) => {
      continuations.push({ agentId, env: stage.env });
      await writeStage(stage.stage);
      return { agentId, lastMessage: null };
    },
  };
  const audit = async <T>(operation: string, file: string, result: T): Promise<T> => {
    calls.push(operation);
    await writeArgosJsonAtomic(file, result);
    return result;
  };
  const dependencies: ArgosAgentOrchestratorDependencies = {
    prepareAgentData: async ({ auditFile }) => {
      const prepared = {
        success: true,
        result_id: "result",
        input_file: path.join(paths.preparedDirectory, "single-input-result.json"),
        inspect_file: path.join(paths.preparedDirectory, "inspect-result.json"),
      };
      await writeArgosJsonAtomic(prepared.input_file, { result_id: "result" });
      await writeArgosJsonAtomic(prepared.inspect_file, { result_id: "result" });
      return audit("prepare/claim", auditFile, prepared);
    },
    publishDocument: async ({ auditFile }) =>
      audit("publish-document", auditFile, {
        ai_result: "https://example.feishu.cn/wiki/report",
        doc_token: "doc",
        doc_archive_status: "created",
        doc_write_status: "created",
      }),
    publishSop: async ({ inputFile, auditFile }) => {
      const payload = JSON.parse(await readFile(inputFile, "utf8")) as { type: string };
      return audit(
        `publish-${payload.type}`,
        auditFile,
        payload.type === "total"
          ? { total_sop_writeback_status: "succeeded" }
          : { sop_writeback_status: "succeeded" },
      );
    },
    validateResultDirectory: async ({ auditFile }) =>
      audit("validate", auditFile, {
        success: true,
        total: 1,
        valid: 1,
        invalid: 0,
        results: [],
        per_result_close_readiness: { result: { ready_for_close: true, blockers: [] } },
      }),
    closeReadyWorkItem: async ({ auditFile }) => {
      const result = await audit("close/notify", auditFile, {
        success: true,
        closed: 1,
        skipped: 0,
        results: [{ result_id: "result", message_reply_status: "succeeded" }],
      });
      if (failCloseAfterAudit) throw new Error("credential expired after close receipt");
      return result;
    },
    buildRunSummary: async ({ auditFile }) =>
      audit("summary", auditFile, {
        ready_to_report_complete: true,
        final_drain: { ready_to_report_complete: true },
      }),
    renderRunReport: async ({ auditFile }) =>
      audit("report", auditFile, {
        success: true,
        ready_to_report_complete: true,
        ready_to_report_complete_reason: "ready",
      }),
  };
  return {
    input,
    dependencies,
    paths,
    calls,
    launches,
    continuations,
    writeStage,
    failStage: (stage: string | null) => {
      failStage = stage;
    },
    failCloseAfterAudit: () => {
      failCloseAfterAudit = true;
    },
    failReviewAfterArtifact: () => {
      failReviewAfterArtifact = true;
    },
    reviewPasses: (passes: boolean[]) => {
      reviewPasses = passes;
    },
  };
}

it("passes the managed environment at every actual initial Argos Agent boundary", async () => {
  const h = await harness();
  await executeArgosAgentPipeline(h.input, h.dependencies);
  expect(h.launches).toEqual(
    ["investigation", "sop_summary", "review"].map((stage) => ({
      stage,
      env: h.input.commandEnvironment,
    })),
  );
});

it.each(["json", "schema", "read", "binding"] as const)(
  "R2 blocks an original bound retry with unsafe %s receipt errors without exposing content",
  async (failure) => {
    const h = await harness();
    h.input.item.originalAuth = {
      source: "task_creation",
      appId: "app-A",
      botId: "bot",
      botSource: "existing",
      credentialId: null,
      channel: "bot",
      bytedcliProfile: "profile-A",
      larkCliProfile: "lark-A",
      credentialRevision: "r1",
      actorOpenId: null,
      expiresAt: null,
    };
    h.failStage("investigation");
    await expect(executeArgosAgentPipeline(h.input, h.dependencies)).rejects.toThrow(
      "token expired",
    );
    const receipt = path.join(h.paths.runDirectory, "pipeline-receipts.json");
    const marker = "R2_DATA";
    if (failure === "json") await writeFile(receipt, `${marker} not-json`);
    if (failure === "schema") {
      const value = JSON.parse(await readFile(receipt, "utf8")) as {
        agents: Array<{ stage: string }>;
      };
      value.agents[0].stage = marker;
      await writeArgosJsonAtomic(receipt, value);
    }
    if (failure === "binding") {
      const value = JSON.parse(await readFile(receipt, "utf8")) as { taskId: string };
      value.taskId = marker;
      await writeArgosJsonAtomic(receipt, value);
    }
    if (failure === "read") await rm(receipt);
    const queue = new AlertTroubleshooterQueueStore(h.input.workspace.cwd, "plugin");
    const queueFile = path.join(
      h.input.workspace.cwd,
      "projects",
      "project",
      "plugin-data",
      "plugin",
      "alert-queue.json",
    );
    await writeArgosJsonAtomic(queueFile, {
      version: 2,
      items: [{ ...h.input.item, status: "pending" }],
    });
    await queue.enqueue("project", {
      recordId: "record",
      trigger: "manual",
      force: true,
      resumeExisting: true,
    });
    h.input.item = (await queue.claimNext("project"))!;
    expect(h.input.item.attempts).toBe(2);
    const beforeTask = structuredClone(h.input.item);
    const files = [
      queueFile,
      h.paths.runInput,
      h.paths.workItem,
      h.paths.workItems,
      h.paths.preparedAudit,
      ...(failure === "read" ? [] : [receipt]),
    ];
    const beforeFiles = await Promise.all(files.map((file) => readFile(file)));
    const beforeCalls = [...h.calls];
    const beforeLaunches = [...h.launches];
    h.failStage(null);
    const caught = await executeArgosAgentPipeline(h.input, h.dependencies).catch(
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(AlertTroubleshooterPendingError);
    const pending = caught as AlertTroubleshooterPendingError;
    expect(pending.reasonCode).toBe("task_original_resource_unknown");
    expect(pending.message).toBe(
      `[authorization] 原 Argos 产物来源无法验证：${failure === "binding" ? "运行清单不匹配" : "运行清单缺失或无效"}`,
    );
    expect(JSON.stringify({ error: pending.message })).not.toContain(marker);
    expect(pending.message).not.toContain(receipt);
    expect(h.calls).toEqual(beforeCalls);
    expect(h.launches).toEqual(beforeLaunches);
    expect(h.continuations).toEqual([]);
    expect(h.input.item).toEqual(beforeTask);
    expect(h.input.item.agentId).toBe("original-G");
    expect(h.input.item.originalResources?.resultDirectory).toBe(h.paths.runDirectory);
    expect(h.input.item.originalResources?.workItemsFile).toBe(h.paths.workItems);
    expect(await Promise.all(files.map((file) => readFile(file)))).toEqual(beforeFiles);
    expect(await queue.peek("project", h.input.item.id)).toEqual(beforeTask);
    await queue.complete("project", beforeTask.id, beforeTask.agentId, "pending", pending.message);
    const [publicTask] = await queue.list("project");
    expect(publicTask?.error).toBe(pending.message);
    expect(JSON.stringify(publicTask)).not.toContain(marker);
    expect(publicTask?.agentId).toBe("original-G");
    expect(publicTask?.originalAuth).toEqual(beforeTask.originalAuth);
    expect(publicTask?.originalResources).toEqual(beforeTask.originalResources);
  },
);

it("resumes D1/W1 and the accepted reviewer with a new same-identity environment without replaying preparation or publication", async () => {
  const h = await harness();
  h.failStage("review");
  await expect(executeArgosAgentPipeline(h.input, h.dependencies)).rejects.toThrow("token expired");
  const originalFiles = [
    h.paths.runInput,
    h.paths.workItem,
    h.paths.workItems,
    h.paths.preparedAudit,
    h.paths.investigationResult,
    h.paths.investigationReport,
    h.paths.publishDocumentAudit,
    h.paths.publishTotalSopAudit,
    h.paths.publishRuleSopAudit,
    h.paths.sopSummaryResult,
    h.paths.totalSopMarkdown,
    h.paths.ruleSopMarkdown,
  ];
  const originalBytes = await Promise.all(originalFiles.map((file) => readFile(file, "utf8")));
  const firstCalls = [...h.calls];
  const firstLaunches = [...h.launches];
  h.input.item.attempts = 2;
  h.input.commandEnvironment = { ...h.input.commandEnvironment, TASK_TEST_REVISION: "r2" };
  h.failStage(null);
  const result = await executeArgosAgentPipeline(h.input, h.dependencies);
  expect(result.agentId).toBe("original-G");
  expect(h.launches).toEqual(firstLaunches);
  expect(h.calls).toEqual([...firstCalls, "validate", "close/notify", "summary", "report"]);
  expect(h.continuations).toEqual([
    { agentId: "original-review", env: h.input.commandEnvironment },
  ]);
  expect(await Promise.all(originalFiles.map((file) => readFile(file, "utf8")))).toEqual(
    originalBytes,
  );
});

it("blocks completed artifacts with missing accepted SOP Agent provenance instead of trusting the files alone", async () => {
  const h = await harness();
  await executeArgosAgentPipeline(h.input, h.dependencies);
  h.input.item.attempts = 2;
  h.input.item.originalResources!.stageAgents = h.input.item.originalResources!.stageAgents!.filter(
    (agent) => agent.stage !== "sop_summary",
  );
  const before = [...h.calls];
  await expect(executeArgosAgentPipeline(h.input, h.dependencies)).rejects.toThrow(
    "原 sop_summary Agent",
  );
  expect(h.calls).toEqual(before);
});

it("consumes a successful close/notification receipt after a lost return without sending again", async () => {
  const h = await harness();
  h.failCloseAfterAudit();
  await expect(executeArgosAgentPipeline(h.input, h.dependencies)).rejects.toThrow(
    "expired after close receipt",
  );
  const before = [...h.calls];
  h.input.item.attempts = 2;
  const closeBytes = await readFile(h.paths.closeAudit, "utf8");
  const result = await executeArgosAgentPipeline(h.input, h.dependencies);
  expect(result.agentId).toBe("original-G");
  expect(h.calls).toEqual([...before, "summary", "report"]);
  expect(h.continuations).toEqual([]);
  expect(await readFile(h.paths.closeAudit, "utf8")).toBe(closeBytes);
});

it("consumes an accepted completed review artifact even when waiting lost its return", async () => {
  const h = await harness();
  h.failReviewAfterArtifact();
  await expect(executeArgosAgentPipeline(h.input, h.dependencies)).rejects.toThrow(
    "lost completed review return",
  );
  h.input.item.attempts = 2;
  await executeArgosAgentPipeline(h.input, h.dependencies);
  expect(h.continuations).toEqual([]);
  expect(h.launches.map((stage) => stage.stage)).toEqual([
    "investigation",
    "sop_summary",
    "review",
  ]);
});

it("never replays any completed operation or Agent when all original receipts exist", async () => {
  const h = await harness();
  const initial = await executeArgosAgentPipeline(h.input, h.dependencies);
  const calls = [...h.calls];
  const launches = [...h.launches];
  const receiptFile = path.join(h.paths.runDirectory, "pipeline-receipts.json");
  const bytes = await readFile(receiptFile, "utf8");
  h.input.item.attempts = 2;
  expect(await executeArgosAgentPipeline(h.input, h.dependencies)).toEqual(initial);
  expect(h.calls).toEqual(calls);
  expect(h.launches).toEqual(launches);
  expect(h.continuations).toEqual([]);
  expect(await readFile(receiptFile, "utf8")).toBe(bytes);
});

it("continues the accepted original investigation Agent when its output is the next missing operation", async () => {
  const h = await harness();
  h.failStage("investigation");
  await expect(executeArgosAgentPipeline(h.input, h.dependencies)).rejects.toThrow("token expired");
  h.input.item.attempts = 2;
  h.input.commandEnvironment = { ...h.input.commandEnvironment, TASK_TEST_REVISION: "r2" };
  h.failStage(null);
  await executeArgosAgentPipeline(h.input, h.dependencies);
  expect(h.launches.filter((stage) => stage.stage === "investigation")).toHaveLength(1);
  expect(h.continuations).toEqual([{ agentId: "original-G", env: h.input.commandEnvironment }]);
  expect(h.calls.filter((call) => call === "prepare/claim")).toHaveLength(1);
});

it("uses the accepted work item's original SOP target when current Project settings change during resume", async () => {
  const h = await harness();
  const originalSop = h.input.config.troubleshootingSopDoc;
  h.failStage("investigation");
  await expect(executeArgosAgentPipeline(h.input, h.dependencies)).rejects.toThrow("token expired");
  h.input.item.attempts = 2;
  h.input.config = {
    ...h.input.config,
    troubleshootingSopDoc: "https://example.feishu.cn/wiki/new-target",
  };
  h.failStage(null);
  await executeArgosAgentPipeline(h.input, h.dependencies);
  const total = JSON.parse(
    await readFile(
      path.join(h.paths.runDirectory, "sop-summary", "publish-total-input.json"),
      "utf8",
    ),
  ) as { troubleshooting_sop_doc: string };
  expect(total.troubleshooting_sop_doc).toBe(originalSop);
});

it("retains independent review rework and returns it only to original G with the managed environment", async () => {
  const h = await harness();
  h.reviewPasses([false, true]);
  await executeArgosAgentPipeline(h.input, h.dependencies);
  expect(h.continuations).toEqual([{ agentId: "original-G", env: h.input.commandEnvironment }]);
  expect(h.launches.map((stage) => stage.stage)).toEqual([
    "investigation",
    "sop_summary",
    "review",
    "sop_summary",
    "review",
  ]);
  expect(h.calls.filter((call) => call === "prepare/claim")).toHaveLength(1);
});

it.each(["attempt", "directory", "claim", "agent", "evidence"] as const)(
  "blocks unknown or mismatched original %s without commands, launches or continuation",
  async (change) => {
    const h = await harness();
    await executeArgosAgentPipeline(h.input, h.dependencies);
    const before = [...h.calls];
    const launches = [...h.launches];
    h.input.item.attempts = 2;
    const resources = h.input.item.originalResources!;
    if (change === "attempt") delete resources.originalArtifactAttempt;
    if (change === "directory")
      resources.resultDirectory = path.join(h.input.workspace.cwd, "other");
    if (change === "claim")
      resources.recordWorkflowRefs = { ...resources.recordWorkflowRefs!, baseToken: "other-base" };
    if (change === "agent") h.input.item.agentId = "replacement-G";
    if (change === "evidence") await writeFile(h.paths.investigationReport, "# changed source\n");
    await expect(executeArgosAgentPipeline(h.input, h.dependencies)).rejects.toThrow(
      "原 Argos 产物来源无法验证",
    );
    expect(h.calls).toEqual(before);
    expect(h.launches).toEqual(launches);
    expect(h.continuations).toEqual([]);
  },
);
