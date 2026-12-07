import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, stat, rm, symlink, rename } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AlertTroubleshooterTaskSchema } from "@getpaseo/protocol/messages";
import { bambooAgentArtifactPaths } from "./bamboo-agent-artifact-store.js";
import { argosAgentArtifactPaths } from "./argos-agent-artifact-store.js";
import { projectAlertTaskBusinessProgress } from "./alert-task-business-progress.js";
import { originalClaimHash } from "./alert-task-progress-contracts.js";
import { OriginalArtifactReader, digest } from "./alert-task-progress-artifacts.js";
import { resolveBambooAlertRunnerPath } from "./bamboo-troubleshooter-document-publisher.js";
import { AlertTroubleshooterQueueStore } from "./alert-troubleshooter-queue-store.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
async function fixture(plugin: "bamboo" | "argos" = "argos") {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "business-progress-"));
  roots.push(cwd);
  const paths = { argos: argosAgentArtifactPaths, bamboo: bambooAgentArtifactPaths }[plugin]({
    workspaceCwd: cwd,
    queueItemId: "queue-1",
    resultId: "123",
    attempt: 1,
  });
  const sopFile = "publishSopAudit" in paths ? paths.publishSopAudit : paths.publishRuleSopAudit;
  const refs = {
    baseToken: "base",
    tableId: "table",
    parentWikiToken: "parent",
    targetSpaceId: "space",
  };
  const agents = [
    { stage: "investigation" as const, round: 1, agentId: "G" },
    { stage: "sop_summary" as const, round: 1, agentId: "S" },
    { stage: "review" as const, round: 1, agentId: "R" },
  ];
  const task = AlertTroubleshooterTaskSchema.parse({
    id: "queue-1",
    recordId: "record",
    uniqueId: "123",
    resultId: "123",
    tableDate: "20261206",
    messageId: "msg",
    trigger: "table",
    status: "pending",
    attempts: 2,
    queuedAt: "2026-12-06T00:00:00Z",
    updatedAt: "2026-12-06T00:00:00Z",
    agentId: "G",
    error: null,
    originalResources: {
      workspaceId: "workspace",
      workspaceCwd: cwd,
      resultDirectory: paths.runDirectory,
      workItemsFile: paths.workItems,
      originalArtifactAttempt: 1,
      stageAgents: agents,
      recordWorkflowRefs: refs,
    },
  });
  const files = new Set<string>();
  async function text(file: string, value: string) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, value);
    files.add(file);
  }
  const json = (file: string, value: unknown) => text(file, JSON.stringify(value));
  const item = {
    result_id: "123",
    record_id: "record",
    rule_id: "rule",
    base_token: "base",
    table_id: "table",
    parent_wiki_token: "parent",
    target_space_id: "space",
    ...(plugin === "argos"
      ? {
          rule_name: "[FIRING] Alert: detail",
          result_time: "2025-12-05T20:00:00Z",
          date_key: "20251205",
        }
      : { task_name: "Alert", task_date: "20261206" }),
    message_id: "msg",
    troubleshooting_sop_doc: "https://a.feishu.cn/wiki/sop",
    ...(plugin === "bamboo" ? { inspect_result: { false_data_length: 1 } } : {}),
  };
  const result = {
    version: 1,
    result_id: "123",
    rule_id: "rule",
    rule_name: "Alert",
    status: "succeeded",
    summary: "Evidence",
    attribution_result:
      plugin === "argos" ? "[有效告警]上游流量波动" : "[有效告警]代码问题(新问题)",
    confidence: 1,
    ai_summary: `Rule SQL and current object query establish the observed difference; ${plugin === "bamboo" ? "[有效告警]代码问题(新问题)" : "[有效告警]上游流量波动"}`,
    sample_count_authority: {
      source: "bamboo_false_data_length",
      authoritativeSamples: 1,
      authoritative_samples: 1,
      sources: [{ source: "bamboo_false_data_length", count: 1, known: true, priority: 100 }],
      positiveSources: [
        { source: "bamboo_false_data_length", count: 1, known: true, priority: 100 },
      ],
      positive_sources: [
        { source: "bamboo_false_data_length", count: 1, known: true, priority: 100 },
      ],
      conflict: false,
      sample_count_conflict: false,
      canQuickCloseZeroSamples: false,
      can_quick_close_zero_samples: false,
      nonOverride: true,
    },
    sample_checks: [
      {
        object_type: "order",
        object_id: "original-order",
        tool: "recorded_readonly_query",
        current_state: "paid",
        evidence: "Original local query result",
      },
    ],
    evidence_items: [
      {
        category: plugin === "bamboo" ? "rule" : "log",
        source: "local_rule_or_log",
        summary: "proof",
      },
      { category: "metric", tool: "recorded_metric_query", summary: "proof" },
    ],
    writeback_owner: "parent_orchestrator",
    feishu_doc_url: "https://a.feishu.cn/wiki/node",
    ai_result: "https://a.feishu.cn/wiki/node",
    sop_writeback_status: "succeeded",
    sop_doc_url: "https://a.feishu.cn/wiki/sop",
  };
  const review = {
    review_passed: true,
    blockers: [],
    required_rework_prompt: "",
    checked_files:
      plugin === "bamboo"
        ? [
            paths.workItem,
            paths.investigationResult,
            paths.investigationReport,
            paths.publishDocumentAudit,
            sopFile,
            (paths as ReturnType<typeof bambooAgentArtifactPaths>).modelValidationAudit,
          ]
        : [
            paths.workItem,
            paths.preparedAudit,
            paths.investigationResult,
            paths.investigationReport,
            paths.publishDocumentAudit,
            (paths as ReturnType<typeof argosAgentArtifactPaths>).publishTotalSopAudit,
            sopFile,
            (paths as ReturnType<typeof argosAgentArtifactPaths>).preReviewValidationAudit,
          ],
    validation_command: "validate",
    review_summary: "checked",
    result_id: "123",
    review_round: 1,
    reviewer_agent_id: "R",
  };
  const publication = {
    success: true,
    result_id: "123",
    rule_id: "rule",
    record_id: "record",
    title: plugin === "argos" ? "123:Alert:20251205排查结果" : "123:Alert:20261206排查结果",
    parent_wiki_token: "parent",
    target_space_id: "space",
    feishu_doc_url: "https://a.feishu.cn/wiki/node",
    wiki_token: "node",
    doc_token: "doc",
    doc_archive_status: plugin === "argos" ? "created" : "succeeded",
    doc_write_status: "created",
    mergedMarkdown: "# Evidence\n",
    readback_verified: true,
    readback_markdown_sha256: sha("# Evidence\n"),
  };
  const sopPublication = {
    success: true,
    result_id: "123",
    rule_id: "rule",
    troubleshooting_sop_doc: "https://a.feishu.cn/wiki/sop",
    sop_writeback_status: "succeeded",
    sop_doc_url: "https://a.feishu.cn/wiki/sop",
    sop_title: "rule:Alert排查sop",
    sop_doc_archive_status: "succeeded",
    sop_doc_write_status: "updated",
    sop_doc_token: "sop-doc",
    sop_wiki_node_token: "sop",
    sop_parent_wiki_token: "sop",
    sop_target_space_id: "sop-space",
  };
  const closeEntry = {
    result_id: "123",
    record_id: "record",
    status: "succeeded",
    base_writeback_status: "succeeded",
    card_update_status: "succeeded",
    message_reply_status: "succeeded",
    notification_writeback_status: "succeeded",
  };
  const close =
    plugin === "argos"
      ? {
          success: true,
          closed: 1,
          skipped: 0,
          results: [
            {
              ...closeEntry,
              doc_archive_status: "succeeded",
              sop_writeback_status: "succeeded",
              total_sop_writeback_status: "succeeded",
            },
          ],
        }
      : {
          success: true,
          processed: 1,
          business_close: { success: true },
          notification_close: { success: true },
          results: [closeEntry],
        };
  const summary = {
    ready_to_report_complete: true,
    final_drain: { ready_to_report_complete: true },
  };
  const receipts = {
    version: 1,
    taskId: task.id,
    resultId: task.resultId,
    resources: { ...task.originalResources, stageAgents: undefined },
    agents,
    round: 1,
    operations: {
      investigation: {
        complete: true,
        hashes: { [paths.investigationReport]: sha("report"), [paths.ruleSopDraft]: sha("sop") },
      },
      "sop:1": { complete: true, hashes: {} },
      "review:1": { complete: true, hashes: { [paths.reviewResult]: sha(JSON.stringify(review)) } },
    } as Record<string, { complete: boolean; hashes: Record<string, string> }>,
  };
  await json(paths.runInput, {
    version: 1,
    result_id: "123",
    queue_item_id: task.id,
    attempt: 1,
    trigger: task.trigger,
    writeback_owner: "parent_orchestrator",
  });
  await json(paths.workItems, [item]);
  if (plugin === "bamboo")
    await json((paths as ReturnType<typeof bambooAgentArtifactPaths>).workItem, item);
  else {
    await json(paths.workItem, [item]);
    await json(paths.preparedAudit, {
      success: true,
      result_id: "123",
      input_file: path.join(paths.preparedDirectory, "single-input-123.json"),
      inspect_file: path.join(paths.preparedDirectory, "inspect-123.json"),
    });
    await json(paths.sopSummaryResult, {
      version: 1,
      result_id: "123",
      rule_id: "rule",
      status: "ready",
      summary: "Original SOP",
    });
    await json((paths as ReturnType<typeof argosAgentArtifactPaths>).publishTotalSopAudit, {
      total_sop_writeback_status: "succeeded",
    });
  }
  await json(paths.investigationResult, result);
  await text(paths.investigationReport, "report");
  await text(paths.ruleSopDraft, "sop");
  await json(paths.reviewResult, review);
  await json(paths.reviewInput, {
    version: 1,
    result_id: "123",
    round: 1,
    agent_id: "R",
    checked_files: review.checked_files,
    output_file: paths.reviewResult,
  });
  const validation =
    plugin === "bamboo"
      ? {
          success: true,
          close_ready: 1,
          close_blocked: 0,
          per_result_close_readiness: [{ result_id: "123", ready_for_close: true, blockers: [] }],
        }
      : {
          kind: "argos_alarm_validate_result_dir",
          success: true,
          total: 1,
          valid: 1,
          invalid: 0,
          results: [
            {
              result_id: "123",
              result_file_seen: true,
              overall_valid: true,
              blockers: [],
              close_readiness: { ready_for_close: true, blockers: [] },
            },
          ],
          per_result_close_readiness: { "123": { ready_for_close: true, blockers: [] } },
        };
  await json(path.join(paths.runDirectory, "validate-result-dir.json"), validation);
  await json(
    path.join(
      paths.runDirectory,
      plugin === "bamboo" ? "validate-123.json" : "validate-before-review.json",
    ),
    plugin === "bamboo"
      ? {
          kind: "bamboo_model_result_validation",
          version: "hardened.v1",
          result_id: "123",
          overallValid: true,
          source_sha256: {
            model_result: sha(JSON.stringify(result)),
            work_item: sha(JSON.stringify(item)),
            report: sha("report"),
          },
          l2Semantics: {
            valid: true,
            hardFailCodes: [],
            sampleCountAuthority: result.sample_count_authority,
            investigationEvidence: {
              valid: true,
              hardFailCodes: [],
              sampleChecks: { valid: true, validChecks: [{ index: 0 }], invalidChecks: [] },
              evidenceCategories: { hasRuleEvidence: true, hasOnlineEvidence: true },
              sampleGroupCoverage: { valid: true },
            },
          },
        }
      : {
          ...validation,
          success: false,
          valid: 0,
          invalid: 1,
          results: [
            {
              result_id: "123",
              result_file_seen: true,
              overall_valid: false,
              blockers: [{ code: "missing_review_audit", severity: "hard_fail" }],
              close_readiness: {
                ready_for_close: false,
                blockers: ["missing_review_audit"],
              },
            },
          ],
          per_result_close_readiness: {
            "123": { ready_for_close: false, blockers: ["missing_review_audit"] },
          },
        },
  );
  await json(paths.publishDocumentAudit, publication);
  await json(sopFile, sopPublication);
  await json(paths.closeAudit, close);
  await json(paths.runSummary, summary);
  await json(paths.runReport, {
    success: true,
    ...summary,
    ready_to_report_complete_reason: "complete",
  });
  if (plugin === "bamboo") {
    await json((paths as ReturnType<typeof bambooAgentArtifactPaths>).closeReadyAudit, {
      success: true,
      ready_count: 1,
      skipped_count: 0,
      close_results: [close],
    });
    await json(
      bambooAgentArtifactPaths({
        workspaceCwd: cwd,
        queueItemId: task.id,
        resultId: "123",
        attempt: 1,
      }).autoDrainAudit,
      summary,
    );
  }
  const bind = async (key: string, operationFiles: string[]) => {
    receipts.operations[key] = {
      complete: true,
      hashes: Object.fromEntries(
        await Promise.all(operationFiles.map(async (file) => [file, digest(await readFile(file))])),
      ),
    };
    await json(path.join(paths.runDirectory, "pipeline-receipts.json"), receipts);
  };
  if (plugin === "argos") {
    const p = paths as ReturnType<typeof argosAgentArtifactPaths>;
    for (const [key, operationFiles] of Object.entries({
      inputs: [p.workItem, p.workItems, p.runInput],
      investigation: [p.investigationReport, p.ruleSopDraft],
      prepare: [p.preparedAudit],
      "sop:1": [p.sopSummaryResult],
      "document:1": [p.publishDocumentAudit],
      "sop-total:1": [p.publishTotalSopAudit],
      "sop-rule:1": [p.publishRuleSopAudit],
      "published-result:1": [p.investigationResult],
      "pre-review:1": [p.preReviewValidationAudit],
      "review:1": [p.reviewResult],
      "final-validation": [p.finalValidationAudit],
      close: [p.closeAudit],
      summary: [p.runSummary],
      report: [p.runReport],
    }))
      await bind(key, operationFiles);
  }
  return {
    cwd,
    paths,
    sopFile,
    task,
    json,
    text,
    files,
    item,
    result,
    review,
    publication,
    sopPublication,
    close,
    closeEntry: plugin === "argos" ? close.results[0]! : closeEntry,
    receipts,
    bind,
    inspect: () => projectAlertTaskBusinessProgress(plugin, task),
  };
}

async function materialWorkflowFixture(container: "result" | "data" = "result") {
  const f = await fixture("bamboo");
  const normalize = (
    await import(
      pathToFileURL(
        path.join(path.dirname(await resolveBambooAlertRunnerPath()), "bamboo-alert-workflow.mjs"),
      ).href
    )
  ).normalizeAuthoritativeSampleCount;
  const item = {
    ...f.item,
    inspect_result: undefined,
    task_result_num: 1,
    ai_session_id: "claim",
    processing_started_at: "2026-12-06",
    claim_writeback_status: "succeeded",
  };
  const prepared = {
    result_id: "123",
    rule_id: "rule",
    inspect_result: { [container]: { id: "123", rules_id: "rule", false_data_length: 1 } },
  };
  const preparedFile = path.join(f.paths.runDirectory, "123-prepared-data.json");
  await f.json(preparedFile, prepared);
  const base = normalize({ base_task_result_num: 1 });
  const saved = normalize(prepared.inspect_result[container]);
  const sources = [...base.sources];
  for (const source of saved.sources) {
    sources.push({
      ...source,
      material_file: "123-prepared-data.json",
      material_sha256: sha(JSON.stringify(prepared)),
    });
  }
  const result = {
    ...f.result,
    sample_count_authority: normalize(
      {
        ...(container === "result" ? prepared.inspect_result.result : {}),
        ...prepared.inspect_result,
        base_task_result_num: 1,
      },
      { inspectedAuthority: { sources }, declaredModel: f.result },
    ),
  };
  await f.json(f.paths.workItems, [item]);
  await f.json(f.paths.investigationResult, result);
  const prepareFile = path.join(f.paths.runDirectory, "prepare-single.json");
  await f.json(prepareFile, { success: true, result_id: "123" });
  f.task.originalResources!.workflow = {
    mode: "single",
    cwd: f.cwd,
    resultDirectory: f.paths.runDirectory,
    workItemsFile: f.paths.workItems,
    prepareFile,
  };
  const snapshotId = sha("original-material-snapshot");
  const host = {
    result_id: "123",
    role: "reviewer",
    claim_scope_sha256: originalClaimHash(item),
    state: "completed",
    delivered: true,
    agent_id: "R",
    review_round: 1,
    review_snapshot_id: snapshotId,
  };
  await f.json(path.join(f.paths.runDirectory, "auto-orchestrator-state.json"), {
    kind: "bamboo_alert_auto_orchestrator_state",
    workflow_mode: "single_alert",
    single_result_id: "123",
    work_items_file: f.paths.workItems,
    prepare_file: prepareFile,
    claim_binding: {
      prepare_file: prepareFile,
      prepare_sha256: sha(JSON.stringify({ success: true, result_id: "123" })),
      items: { "123": { ...item, sha256: originalClaimHash(item) } },
    },
    agent_receipts: { "123": { reviewer: host } },
  });
  const review = {
    ...f.review,
    review_snapshot_id: snapshotId,
    host_receipt: host,
    evidence_sha256: {
      "123.json": sha(JSON.stringify(result)),
      "123-prepared-data.json": sha(JSON.stringify(prepared)),
    },
  };
  const snapshotFile = path.join(f.paths.runDirectory, "123.review-snapshot.json");
  const snapshot = {
    result_id: "123",
    review_round: 1,
    review_snapshot_id: snapshotId,
    evidence_sha256: review.evidence_sha256,
  };
  await f.json(f.paths.reviewResult, review);
  await f.json(snapshotFile, snapshot);
  const proofFile = path.join(f.paths.runDirectory, "123.model-validation.json");
  const proof = JSON.parse(
    await readFile(path.join(f.paths.runDirectory, "validate-123.json"), "utf8"),
  );
  proof.source_sha256 = {
    model_result: sha(JSON.stringify(result)),
    work_item: sha(JSON.stringify([item])),
    report: sha("report"),
  };
  proof.l2Semantics.sampleCountAuthority = result.sample_count_authority;
  await f.json(proofFile, proof);
  return {
    ...f,
    item,
    result,
    prepared,
    preparedFile,
    review,
    snapshot,
    snapshotFile,
    proof,
    proofFile,
  };
}

async function manualQueueRetry(
  f: Awaited<ReturnType<typeof fixture>>,
  plugin: "bamboo" | "argos",
  status: "paused" | "failed" | "pending",
) {
  const originalTask = AlertTroubleshooterTaskSchema.parse({ ...f.task, status });
  const artifacts = await Promise.all(
    [...f.files].map(async (file) => [await readFile(file), (await stat(file)).mtimeMs]),
  );
  const home = path.join(f.cwd, "queue-home");
  const queueFile = path.join(
    home,
    "projects",
    "project",
    "plugin-data",
    plugin,
    "alert-queue.json",
  );
  await mkdir(path.dirname(queueFile), { recursive: true });
  await writeFile(queueFile, JSON.stringify({ version: 2, items: [originalTask] }));
  const queueBefore = await readFile(queueFile);
  const queue = new AlertTroubleshooterQueueStore(
    home,
    plugin,
    () => new Date("2026-12-06T00:01:00Z"),
  );
  expect(await queue.peek("project", originalTask.id)).toEqual(originalTask);
  const enqueued = await queue.enqueue("project", {
    ...originalTask,
    trigger: "manual",
    force: true,
    resumeExisting: true,
  });
  expect(enqueued).toEqual({
    ...originalTask,
    trigger: "manual",
    status: "queued",
    error: null,
    nextRetryAt: null,
    retryStopped: false,
    updatedAt: "2026-12-06T00:01:00.000Z",
  });
  const claimed = AlertTroubleshooterTaskSchema.parse(await queue.claimNext("project"));
  expect(claimed).toEqual({
    ...enqueued,
    status: "running",
    attempts: originalTask.attempts + 1,
  });
  expect(await queue.peek("project", originalTask.id)).toEqual(claimed);
  expect(JSON.parse(await readFile(queueFile, "utf8"))).toEqual({
    version: 2,
    items: [claimed],
  });
  expect(await readFile(queueFile)).not.toEqual(queueBefore);
  expect(
    await Promise.all(
      [...f.files].map(async (file) => [await readFile(file), (await stat(file)).mtimeMs]),
    ),
  ).toEqual(artifacts);
  return { claimed, artifacts };
}

describe("original business progress, read only", () => {
  it.each([
    ["argos", "paused"],
    ["argos", "failed"],
    ["argos", "pending"],
    ["bamboo", "paused"],
    ["bamboo", "failed"],
    ["bamboo", "pending"],
  ] as const)(
    "I1 physical queue manual retry retains original %s progress from %s",
    async (plugin, status) => {
      const f = await fixture(plugin);
      const original = await f.inspect();
      expect(original.phases.map((phase) => phase.status)).toEqual(Array(6).fill("succeeded"));
      const { claimed, artifacts } = await manualQueueRetry(f, plugin, status);
      const projection = await projectAlertTaskBusinessProgress(plugin, claimed);
      expect(projection.phases).toEqual(original.phases);
      expect(projection.agentExecutionState).toBe(original.agentExecutionState);
      expect(projection.taskExecutionState).toBe("running");
      expect(
        await Promise.all(
          [...f.files].map(async (file) => [await readFile(file), (await stat(file)).mtimeMs]),
        ),
      ).toEqual(artifacts);
    },
  );
  it.each([
    "task",
    "result",
    "attempt",
    "claim",
    "directory",
    "agent",
    "resources",
    "workItem",
    "workItems",
    "runInput",
  ] as const)("I1 physical queue retry still rejects original Argos %s drift", async (kind) => {
    const f = await fixture("argos");
    const { claimed } = await manualQueueRetry(f, "argos", "paused");
    if (kind === "task") claimed.id = "other";
    if (kind === "result") claimed.resultId = "456";
    if (kind === "attempt") claimed.originalResources!.originalArtifactAttempt = 2;
    if (kind === "claim") claimed.recordId = "other";
    if (kind === "directory")
      claimed.originalResources!.resultDirectory = path.join(f.cwd, "other");
    if (kind === "agent") claimed.agentId = "other";
    if (kind === "resources") claimed.originalResources!.workspaceId = "other";
    if (kind === "workItem" || kind === "workItems" || kind === "runInput") {
      const file = f.paths[kind];
      await writeFile(file, (await readFile(file, "utf8")) + "\n");
    }
    const projection = await projectAlertTaskBusinessProgress("argos", claimed);
    expect(projection.phases.every((phase) => phase.status === "unknown")).toBe(true);
    expect(projection.phases.every((phase) => phase.evidence.length === 0)).toBe(true);
    expect(projection.agentExecutionState).toBe("unknown");
  });
  it("quality I4 inputs accepts the complete canonical owning receipt without writes", async () => {
    const f = await fixture();
    const files = [f.paths.workItem, f.paths.workItems, f.paths.runInput];
    const before = await Promise.all(
      files.map(async (file) => [await readFile(file), (await stat(file)).mtimeMs]),
    );
    expect(f.receipts.operations.inputs).toEqual({
      complete: true,
      hashes: Object.fromEntries(
        await Promise.all(files.map(async (file) => [file, digest(await readFile(file))])),
      ),
    });
    expect((await f.inspect()).phases.map((entry) => entry.status)).toEqual(
      Array(6).fill("succeeded"),
    );
    expect(
      await Promise.all(
        files.map(async (file) => [await readFile(file), (await stat(file)).mtimeMs]),
      ),
    ).toEqual(before);
  });
  it.each(["workItem", "workItems", "runInput"] as const)(
    "quality I4 inputs rejects real-file %s drift with its original digest",
    async (field) => {
      const f = await fixture();
      const file = f.paths[field];
      const original = await readFile(file);
      expect(f.receipts.operations.inputs!.hashes[file]).toBe(digest(original));
      await f.text(file, original.toString("utf8") + "\n");
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual(
        JSON.parse(original.toString("utf8")),
      );
      expect(digest(await readFile(file))).not.toBe(digest(original));
      const projection = await f.inspect();
      expect(projection.phases.map((entry) => entry.status)).toEqual(Array(6).fill("unknown"));
    },
  );
  it("quality I4 inputs rejects processing instructions drift outside selected identity fields", async () => {
    const f = await fixture();
    const input = JSON.parse(await readFile(f.paths.runInput, "utf8"));
    await f.json(f.paths.runInput, { ...input, processing_instructions: "changed instructions" });
    expect((await f.inspect()).phases.map((entry) => entry.status)).toEqual(
      Array(6).fill("unknown"),
    );
  });
  it.each([
    "missing",
    "incomplete",
    "empty",
    "missing_path",
    "extra_path",
    "wrong_set",
    "relative_path",
    "wrong_hash",
    "invalid_hash",
  ] as const)("quality I4 inputs rejects %s operation proof", async (kind) => {
    const f = await fixture();
    const entry = f.receipts.operations.inputs!;
    if (kind === "missing") delete f.receipts.operations.inputs;
    if (kind === "incomplete") entry.complete = false;
    if (kind === "empty") entry.hashes = {};
    if (kind === "missing_path") delete entry.hashes[f.paths.workItem];
    if (kind === "extra_path" || kind === "wrong_set")
      entry.hashes[f.paths.investigationResult] = digest(
        await readFile(f.paths.investigationResult),
      );
    if (kind === "wrong_set") delete entry.hashes[f.paths.workItem];
    if (kind === "relative_path") {
      entry.hashes[path.basename(f.paths.workItem)] = entry.hashes[f.paths.workItem]!;
      delete entry.hashes[f.paths.workItem];
    }
    if (kind === "wrong_hash") entry.hashes[f.paths.workItems] = sha("other bytes");
    if (kind === "invalid_hash") entry.hashes[f.paths.runInput] = "invalid";
    await f.json(path.join(f.paths.runDirectory, "pipeline-receipts.json"), f.receipts);
    expect((await f.inspect()).phases.map((phase) => phase.status)).toEqual(
      Array(6).fill("unknown"),
    );
  });
  it("quality I1 accepts the actual cleared-review pre-validation only after associated passing review", async () => {
    const f = await fixture();
    const p = f.paths as ReturnType<typeof argosAgentArtifactPaths>;
    const before = await readFile(p.preReviewValidationAudit);
    const audit = JSON.parse(before.toString("utf8"));
    expect([audit.success, audit.total, audit.valid, audit.invalid]).toEqual([false, 1, 0, 1]);
    expect(audit.results[0].close_readiness.blockers).toEqual(["missing_review_audit"]);
    expect((await f.inspect()).phases.map((entry) => entry.status)).toEqual(
      Array(6).fill("succeeded"),
    );
    expect(await readFile(p.preReviewValidationAudit)).toEqual(before);
    await rm(p.reviewResult);
    expect((await f.inspect()).phases[2]?.status).toBe("unknown");
  });
  it.each([
    "other_blocker",
    "false_without_blocker",
    "success_disagreement",
    "valid_count",
    "invalid_count",
    "total_count",
    "extra_result",
    "wrong_result",
    "extra_readiness",
    "readiness_disagreement",
    "entry_blockers",
    "overall_disagreement",
    "missing_overall",
  ] as const)("quality I1 rejects producer pre-validation %s", async (kind) => {
    const f = await fixture();
    const p = f.paths as ReturnType<typeof argosAgentArtifactPaths>;
    const audit = JSON.parse(await readFile(p.preReviewValidationAudit, "utf8"));
    if (kind === "other_blocker") {
      audit.per_result_close_readiness["123"].blockers.push("invalid_evidence");
      audit.results[0].close_readiness.blockers.push("invalid_evidence");
      audit.results[0].blockers.push({ code: "invalid_evidence", severity: "hard_fail" });
    }
    if (kind === "false_without_blocker") {
      audit.per_result_close_readiness["123"] = { ready_for_close: true, blockers: [] };
      audit.results[0].close_readiness = { ready_for_close: true, blockers: [] };
      audit.results[0].blockers = [];
    }
    if (kind === "success_disagreement") audit.success = true;
    if (kind === "valid_count") audit.valid = 1;
    if (kind === "invalid_count") audit.invalid = 0;
    if (kind === "total_count") audit.total = 2;
    if (kind === "extra_result") audit.results.push({ ...audit.results[0], result_id: "other" });
    if (kind === "wrong_result") audit.results[0].result_id = "other";
    if (kind === "extra_readiness")
      audit.per_result_close_readiness.other = audit.results[0].close_readiness;
    if (kind === "readiness_disagreement") audit.results[0].close_readiness.ready_for_close = true;
    if (kind === "entry_blockers")
      audit.results[0].blockers.push({ code: "other", severity: "hard_fail" });
    if (kind === "overall_disagreement") audit.results[0].overall_valid = true;
    if (kind === "missing_overall") delete audit.results[0].overall_valid;
    await f.json(p.preReviewValidationAudit, audit);
    await f.bind("pre-review:1", [p.preReviewValidationAudit]);
    expect((await f.inspect()).phases[2]?.status).not.toBe("succeeded");
  });
  it.each(["bamboo", "argos"] as const)(
    "quality I2 rejects each omitted owning %s review file",
    async (plugin) => {
      const f = await fixture(plugin);
      expect(f.review.checked_files).toHaveLength(plugin === "bamboo" ? 6 : 8);
      for (const omitted of f.review.checked_files) {
        const review = {
          ...f.review,
          checked_files: f.review.checked_files.filter((file) => file !== omitted),
        };
        await f.json(f.paths.reviewResult, review);
        if (plugin === "argos") await f.bind("review:1", [f.paths.reviewResult]);
        expect((await f.inspect()).phases[2]?.status).not.toBe("succeeded");
      }
    },
  );
  it.each(["bamboo", "argos"] as const)(
    "quality I2 rejects incomplete original %s review input",
    async (plugin) => {
      const f = await fixture(plugin);
      const input = JSON.parse(await readFile(f.paths.reviewInput, "utf8"));
      await f.json(f.paths.reviewInput, { ...input, checked_files: [f.paths.investigationResult] });
      expect((await f.inspect()).phases[2]?.status).not.toBe("succeeded");
    },
  );
  it.each(["bamboo", "argos"] as const)(
    "quality I2 preserves evidenced failed %s verdict despite coverage omission",
    async (plugin) => {
      const f = await fixture(plugin);
      await f.json(f.paths.reviewResult, {
        ...f.review,
        review_passed: false,
        checked_files: [f.paths.investigationResult],
      });
      if (plugin === "argos") await f.bind("review:1", [f.paths.reviewResult]);
      expect((await f.inspect()).phases[2]?.status).toBe("failed");
    },
  );
  it.each(["false_success", "closed", "skipped", "extra", "wrong_record", "wrong_result"] as const)(
    "quality I3 rejects original Argos aggregate %s with matching operation proof",
    async (kind) => {
      const f = await fixture();
      const close = {
        ...f.close,
        ...(kind === "false_success" ? { success: false } : {}),
        ...(kind === "closed" ? { closed: 0 } : {}),
        ...(kind === "skipped" ? { skipped: 1 } : {}),
        results: [
          {
            ...f.closeEntry,
            ...(kind === "wrong_record" ? { record_id: "other" } : {}),
            ...(kind === "wrong_result" ? { result_id: "other" } : {}),
          },
          ...(kind === "extra"
            ? [{ ...f.closeEntry, result_id: "other", record_id: "other" }]
            : []),
        ],
      };
      await f.json(f.paths.closeAudit, close);
      await f.bind("close", [f.paths.closeAudit]);
      const projection = await f.inspect();
      if (["false_success", "closed", "skipped", "extra"].includes(kind))
        expect(projection.phases.slice(3, 5).map((entry) => entry.status)).toEqual([
          "succeeded",
          "succeeded",
        ]);
      expect(projection.phases[5]?.status).not.toBe("succeeded");
    },
  );
  it.each(["business", "notification"] as const)(
    "quality I3 keeps independently evidenced %s failure separate",
    async (kind) => {
      const f = await fixture();
      await f.json(f.paths.closeAudit, {
        ...f.close,
        success: false,
        closed: 0,
        skipped: 1,
        results: [
          {
            ...f.closeEntry,
            ...(kind === "business"
              ? { sop_writeback_status: "failed" }
              : { message_reply_status: "failed" }),
          },
        ],
      });
      await f.bind("close", [f.paths.closeAudit]);
      const projection = await f.inspect();
      expect(projection.phases[3]?.status).toBe(kind === "business" ? "failed" : "succeeded");
      expect(projection.phases[4]?.status).toBe(kind === "notification" ? "failed" : "succeeded");
      expect(projection.phases[5]?.status).not.toBe("succeeded");
    },
  );
  it.each([
    ["close", "closeAudit", 3],
    ["summary", "runSummary", 5],
    ["report", "runReport", 5],
    ["final-validation", "finalValidationAudit", 5],
    ["published-result:1", "investigationResult", 0],
    ["document:1", "publishDocumentAudit", 1],
    ["pre-review:1", "preReviewValidationAudit", 2],
    ["review:1", "reviewResult", 2],
    ["sop:1", "sopSummaryResult", 2],
    ["sop-total:1", "publishTotalSopAudit", 2],
    ["sop-rule:1", "publishRuleSopAudit", 2],
    ["investigation", "investigationReport", 2],
    ["prepare", "preparedAudit", 2],
  ] as const)(
    "quality I4 rejects real-file %s drift with its old receipt",
    async (key, field, index) => {
      const f = await fixture();
      const file = (f.paths as ReturnType<typeof argosAgentArtifactPaths>)[field];
      const original = await readFile(file);
      expect(f.receipts.operations[key]!.hashes[file]).toBe(digest(original));
      await f.text(file, original.toString("utf8") + "\n");
      expect(digest(await readFile(file))).not.toBe(digest(original));
      const projection = await f.inspect();
      expect(projection.phases[index]?.status).not.toBe("succeeded");
      expect(projection.phases[5]?.status).not.toBe("succeeded");
    },
  );
  it.each([
    ["close", "closeAudit"],
    ["summary", "runSummary"],
    ["report", "runReport"],
    ["final-validation", "finalValidationAudit"],
  ] as const)(
    "quality I4 rejects %s semantic promotion after recording incomplete original bytes",
    async (key, field) => {
      const f = await fixture();
      const file = (f.paths as ReturnType<typeof argosAgentArtifactPaths>)[field];
      const original = JSON.parse(await readFile(file, "utf8"));
      let incomplete = { ...original, ready_to_report_complete: false };
      if (field === "closeAudit")
        incomplete = { ...original, success: false, closed: 0, skipped: 1 };
      if (field === "finalValidationAudit")
        incomplete = { ...original, success: false, valid: 0, invalid: 1 };
      await f.json(file, incomplete);
      await f.bind(key, [file]);
      await f.json(file, original);
      const projection = await f.inspect();
      expect(projection.phases[5]?.status).not.toBe("succeeded");
    },
  );
  it.each([
    "missing",
    "incomplete",
    "empty",
    "wrong_hash",
    "extra_path",
    "relative_path",
    "old_round",
  ] as const)("quality I4 rejects missing or inconsistent operation %s proof", async (kind) => {
    const f = await fixture();
    const entry = f.receipts.operations.summary!;
    if (kind === "missing") delete f.receipts.operations.summary;
    if (kind === "incomplete") entry.complete = false;
    if (kind === "empty") entry.hashes = {};
    if (kind === "wrong_hash") entry.hashes[f.paths.runSummary] = sha("wrong");
    if (kind === "extra_path")
      entry.hashes[f.paths.runInput] = digest(await readFile(f.paths.runInput));
    if (kind === "relative_path")
      entry.hashes = { "run-summary.json": entry.hashes[f.paths.runSummary]! };
    if (kind === "old_round") {
      f.receipts.round = 2;
      f.task.originalResources!.stageAgents!.push({ stage: "review", round: 2, agentId: "R2" });
      f.receipts.agents = f.task.originalResources!.stageAgents!;
    }
    await f.json(path.join(f.paths.runDirectory, "pipeline-receipts.json"), f.receipts);
    expect((await f.inspect()).phases[5]?.status).not.toBe("succeeded");
  });
  it.each(["relative", "absolute"] as const)(
    "material buffer SPEC rejects restored recorded bytes with equal deduplicated authority (%s keys)",
    async (keys) => {
      const f = await materialWorkflowFixture();
      const normalize = (
        await import(
          pathToFileURL(
            path.join(
              path.dirname(await resolveBambooAlertRunnerPath()),
              "bamboo-alert-workflow.mjs",
            ),
          ).href
        )
      ).normalizeAuthoritativeSampleCount;
      const authority = (bytes: Buffer) => {
        const prepared = JSON.parse(bytes.toString("utf8"));
        const inspect = prepared.inspect_result;
        const saved = normalize({ ...inspect.result, ...inspect });
        const current = normalize({ base_task_result_num: f.item.task_result_num });
        const sources = [...current.sources];
        for (const source of saved.sources) {
          sources.push({
            ...source,
            material_file: "123-prepared-data.json",
            material_sha256: digest(bytes),
          });
        }
        return normalize(
          { ...inspect.result, ...inspect, base_task_result_num: f.item.task_result_num },
          {
            inspectedAuthority: normalize({}, { inspectedAuthority: { sources } }),
            declaredModel: f.result,
          },
        );
      };
      const reader = (await OriginalArtifactReader.create(f.cwd, f.paths.runDirectory, [
        f.paths.investigationResult,
        f.preparedFile,
      ]))!;
      const original = (await reader.bytes(f.preparedFile))!;
      await f.json(f.preparedFile, { ...f.prepared, source_note: "changed captured bytes" });
      const captured = (await reader.bytes(f.preparedFile))!;
      expect(digest(captured)).not.toBe(digest(original));
      expect(authority(captured)).toEqual(authority(original));
      expect(authority(captured)).toEqual(f.result.sample_count_authority);
      expect(
        authority(captured).sources.filter(
          (source: Record<string, unknown>) =>
            source.material_file !== undefined || source.material_sha256 !== undefined,
        ),
      ).toEqual([]);
      await f.text(f.preparedFile, original.toString("utf8"));
      const recorded =
        keys === "relative"
          ? f.review.evidence_sha256
          : {
              [f.paths.investigationResult]: f.review.evidence_sha256["123.json"],
              [f.preparedFile]: f.review.evidence_sha256["123-prepared-data.json"],
            };
      const required = [f.paths.investigationResult, f.preparedFile];
      expect(await reader.matchesRecorded(recorded, required)).toBe(true);
      expect(
        await reader.matchesRecorded(recorded, required, {
          [f.preparedFile]: digest(captured),
        }),
      ).toBe(false);
      expect(await readFile(f.preparedFile)).toEqual(original);
    },
  );
  it.each(["result", "data"] as const)(
    "material navigation SPEC accepts bound original public Bamboo %s material authority",
    async (container) => {
      const f = await materialWorkflowFixture(container);
      expect(f.item.inspect_result).toBeUndefined();
      expect(f.result).not.toHaveProperty("inspect_result");
      expect(f.result.sample_count_authority.source).toBe("bamboo_false_data_length");
      expect(f.result.sample_count_authority.conflict).toBe(false);
      if (container === "data") {
        // This producer path retains its material source binding without a review dependency.
        await rm(f.paths.reviewResult);
        await rm(f.snapshotFile);
      }
      const before = await readFile(f.preparedFile);
      const mtime = (await stat(f.preparedFile)).mtimeMs;
      expect((await f.inspect()).phases[0]?.status).toBe("succeeded");
      expect(await readFile(f.preparedFile)).toEqual(before);
      expect((await stat(f.preparedFile)).mtimeMs).toBe(mtime);
    },
  );
  it.each([
    "result_identity",
    "rule_identity",
    "raw_identity",
    "raw_rule",
    "incomplete",
    "inspect_incomplete",
    "missing_identity",
    "hash_drift",
    "absent",
    "unbound",
    "snapshot_drift",
    "validation_hash",
    "unsupported_validation",
  ] as const)("material navigation SPEC rejects original Bamboo material %s", async (kind) => {
    const f = await materialWorkflowFixture();
    const raw = f.prepared.inspect_result.result!;
    const prepared = {
      ...f.prepared,
      ...(kind === "result_identity" ? { result_id: "other" } : {}),
      ...(kind === "rule_identity" ? { rule_id: "other" } : {}),
      ...(kind === "incomplete" ? { requires_material_read: true } : {}),
      inspect_result: {
        ...(kind === "inspect_incomplete" ? { requires_material_read: true } : {}),
        result: {
          ...raw,
          ...(kind === "raw_identity" ? { id: "other" } : {}),
          ...(kind === "raw_rule" ? { rules_id: "other" } : {}),
          ...(kind === "missing_identity" ? { id: undefined, rules_id: undefined } : {}),
        },
        ...(kind === "missing_identity" ? { resultId: "other" } : {}),
      },
    };
    await f.json(f.preparedFile, prepared);
    const hashes = {
      ...f.review.evidence_sha256,
      "123-prepared-data.json": sha(JSON.stringify(prepared)),
    };
    if (kind === "unbound") delete (hashes as Record<string, string>)["123-prepared-data.json"];
    await f.json(f.paths.reviewResult, { ...f.review, evidence_sha256: hashes });
    await f.json(f.snapshotFile, { ...f.snapshot, evidence_sha256: hashes });
    if (kind === "hash_drift") await f.text(f.preparedFile, `${JSON.stringify(prepared)}\n`);
    if (kind === "absent") await rm(f.preparedFile);
    if (kind === "snapshot_drift")
      await f.json(f.snapshotFile, { ...f.snapshot, review_snapshot_id: "foreign" });
    if (kind === "validation_hash") f.proof.source_sha256.work_item = sha("foreign");
    if (kind === "unsupported_validation") f.proof.version = "legacy";
    await f.json(f.proofFile, f.proof);
    expect((await f.inspect()).phases[0]?.status).toBe("unknown");
  });
  it.each(["file", "hash"] as const)(
    "material navigation SPEC rejects original material source %s drift",
    async (kind) => {
      const f = await materialWorkflowFixture("data");
      await rm(f.paths.reviewResult);
      const source = f.result.sample_count_authority.sources.find(
        (entry: Record<string, unknown>) => entry.material_file,
      );
      if (kind === "file") source.material_file = "foreign-prepared-data.json";
      else source.material_sha256 = sha("foreign");
      await f.json(f.paths.investigationResult, f.result);
      f.proof.source_sha256.model_result = sha(JSON.stringify(f.result));
      f.proof.l2Semantics.sampleCountAuthority = f.result.sample_count_authority;
      await f.json(f.proofFile, f.proof);
      expect((await f.inspect()).phases[0]?.status).toBe("unknown");
    },
  );
  it("material navigation SPEC rejects absent material already named by original item authority", async () => {
    const f = await materialWorkflowFixture("data");
    const item = { ...f.item, sample_count_authority: f.result.sample_count_authority };
    await f.json(f.paths.workItems, [item]);
    const stateFile = path.join(f.paths.runDirectory, "auto-orchestrator-state.json");
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    state.claim_binding.items["123"] = { ...item, sha256: originalClaimHash(item) };
    await f.json(stateFile, state);
    f.proof.source_sha256.work_item = sha(JSON.stringify([item]));
    await f.json(f.proofFile, f.proof);
    await rm(f.preparedFile);
    expect((await f.inspect()).phases[0]?.status).toBe("unknown");
  });
  it("native SPEC uses normally captured Argos title fields without Bamboo aliases", async () => {
    const f = await fixture("argos");
    expect(f.item).not.toHaveProperty("task_name");
    expect(f.item).not.toHaveProperty("task_date");
    expect((await f.inspect()).phases[1]?.status).toBe("succeeded");
    await f.json(f.paths.workItems, [{ ...f.item, date_key: undefined, result_time: undefined }]);
    await f.bind("inputs", [f.paths.workItem, f.paths.workItems, f.paths.runInput]);
    expect((await f.inspect()).phases[1]?.status).toBe("unknown");
  });
  it("native SPEC matches Argos status detail slash whitespace and 60-character title normalization", async () => {
    const f = await fixture("argos");
    for (const [ruleName, normalized] of [
      ["[FIRING]【P1】  Raw/Name\\sub\n \t: original detail", "Raw Name sub"],
      [`[FIRING] ${"long".repeat(20)}: original detail`, "long".repeat(15)],
    ]) {
      await f.json(f.paths.workItems, [{ ...f.item, rule_name: ruleName }]);
      await f.bind("inputs", [f.paths.workItem, f.paths.workItems, f.paths.runInput]);
      await f.json(f.paths.publishDocumentAudit, {
        ...f.publication,
        title: `123:${normalized}:20251205排查结果`,
      });
      await f.bind("document:1", [f.paths.publishDocumentAudit]);
      expect((await f.inspect()).phases[1]?.status).toBe("succeeded");
    }
  });
  it.each(["bamboo", "argos"] as const)(
    "native SPEC rejects %s unapproved attribution",
    async (plugin) => {
      const f = await fixture(plugin);
      await f.json(f.paths.investigationResult, { ...f.result, attribution_result: "confirmed" });
      expect((await f.inspect()).phases[0]?.status).toBe("unknown");
    },
  );
  it.each(["source", "detail"] as const)(
    "native SPEC rejects Argos evidence missing %s",
    async (missing) => {
      const f = await fixture("argos");
      await f.json(f.paths.investigationResult, {
        ...f.result,
        evidence_items: f.result.evidence_items.map((item) => ({
          ...item,
          ...(missing === "source"
            ? { source: undefined, tool: undefined, type: undefined }
            : { summary: undefined }),
        })),
      });
      expect((await f.inspect()).phases[0]?.status).toBe("unknown");
    },
  );
  it.each([
    "absent_checks",
    "invalid_check",
    "rule_category",
    "validation_hash",
    "validation_semantics",
  ] as const)("native SPEC rejects Bamboo effective sample %s", async (kind) => {
    const f = await fixture("bamboo");
    const result = {
      ...f.result,
      ...(kind === "absent_checks" ? { sample_checks: [] } : {}),
      ...(kind === "invalid_check"
        ? { sample_checks: [{ object_id: "original-order", tool: "query" }] }
        : {}),
      ...(kind === "rule_category"
        ? {
            summary: "Observed value",
            ai_summary: "Observed value",
            evidence_items: [{ source: "metrics", summary: "observed value" }],
          }
        : {}),
    };
    await f.json(f.paths.investigationResult, result);
    const file = path.join(f.paths.runDirectory, "validate-123.json");
    const proof = JSON.parse(await readFile(file, "utf8"));
    proof.source_sha256.model_result = sha(JSON.stringify(result));
    if (kind === "validation_hash") proof.source_sha256.work_item = sha("foreign");
    if (kind === "validation_semantics") proof.l2Semantics.investigationEvidence.valid = false;
    await f.json(file, proof);
    expect((await f.inspect()).phases[0]?.status).toBe("unknown");
  });
  it.each(["source", "count", "unknown"] as const)(
    "native SPEC rejects Bamboo original authority %s contradiction",
    async (kind) => {
      const f = await fixture("bamboo");
      const authority = {
        ...f.result.sample_count_authority,
        ...(kind === "source" ? { source: "synthetic_acceptance_fixture" } : {}),
        ...(kind === "count" ? { authoritativeSamples: 2, authoritative_samples: 2 } : {}),
      };
      const result = { ...f.result, sample_count_authority: authority };
      await f.json(f.paths.investigationResult, result);
      const item = kind === "unknown" ? { ...f.item, inspect_result: undefined } : f.item;
      await f.json(f.paths.workItems, [item]);
      const paths = f.paths as ReturnType<typeof bambooAgentArtifactPaths>;
      await f.json(paths.workItem, item);
      const proof = JSON.parse(await readFile(paths.modelValidationAudit, "utf8"));
      proof.source_sha256.model_result = sha(JSON.stringify(result));
      proof.source_sha256.work_item = sha(JSON.stringify(item));
      proof.l2Semantics.sampleCountAuthority = authority;
      await f.json(paths.modelValidationAudit, proof);
      expect((await f.inspect()).phases[0]?.status).toBe("unknown");
    },
  );
  it("native SPEC required but absent SOP revision remains unknown with valid physical target", async () => {
    const f = await fixture("bamboo");
    await f.json(f.paths.workItems, [{ ...f.item, sop_revision_review_required: true }]);
    expect((await f.inspect()).phases[3]?.status).toBe("unknown");
    expect((await f.inspect()).phases[4]?.status).toBe("succeeded");
  });
  it.each(["failed", "counts", "selected", "scope", "business", "notification", "entry"] as const)(
    "native SPEC rejects contradictory Bamboo close-ready %s",
    async (kind) => {
      const f = await fixture("bamboo");
      await f.json(path.join(f.paths.runDirectory, "close-ready.json"), {
        success: true,
        ready_count: 1,
        skipped_count: 0,
        close_results: [f.close],
        ...(kind === "failed"
          ? { success: false, ready_count: 0, skipped_count: 1, close_results: [] }
          : {}),
        ...(kind === "counts" ? { ready_count: 2 } : {}),
        ...(kind === "selected" ? { ready_result_ids: ["other"], skipped_result_ids: [] } : {}),
        ...(kind === "scope" ? { result_dir: path.join(f.cwd, "foreign") } : {}),
        ...(kind === "business"
          ? { close_results: [{ ...f.close, business_close: { success: false } }] }
          : {}),
        ...(kind === "notification"
          ? { close_results: [{ ...f.close, notification_close: { success: false } }] }
          : {}),
        ...(kind === "entry"
          ? { close_results: [{ ...f.close, results: [{ ...f.closeEntry, result_id: "other" }] }] }
          : {}),
      });
      const p = await f.inspect();
      expect(p.phases.slice(0, 5).map((phase) => phase.status)).toEqual(Array(5).fill("succeeded"));
      expect(p.phases[5]?.status).not.toBe("succeeded");
      expect(p.blocker).toBe("final_verification");
    },
  );
  it("native SPEC accepts actual internal and public directory aggregate contracts", async () => {
    const f = await fixture("bamboo");
    expect((await f.inspect()).phases[5]?.status).toBe("succeeded");
    await f.json(path.join(f.paths.runDirectory, "close-ready.json"), {
      kind: "bamboo_alert_close_ready_work_items",
      success: true,
      result_dir: f.paths.runDirectory,
      ready_count: 1,
      skipped_count: 0,
      ready_result_ids: ["123"],
      skipped_result_ids: [],
      validation: JSON.parse(
        await readFile(path.join(f.paths.runDirectory, "validate-result-dir.json"), "utf8"),
      ),
      close_results: [f.close],
    });
    expect((await f.inspect()).phases[5]?.status).toBe("succeeded");
  });
  it.each(["root", "parent"] as const)(
    "native SPEC foreign %s artifacts cannot authorize opener references",
    async (kind) => {
      const f = await fixture("argos");
      const original = kind === "root" ? f.paths.runDirectory : path.dirname(f.paths.runDirectory);
      const foreign = path.join(f.cwd, "foreign");
      await rename(original, foreign);
      const before = await Promise.all(
        [...f.files].map(async (file) => {
          const moved = path.join(foreign, path.relative(original, file));
          return [await readFile(moved), (await stat(moved)).mtimeMs];
        }),
      );
      await symlink(foreign, original);
      const p = await f.inspect();
      expect(
        p.phases.every((phase) => phase.status === "unknown" && phase.evidence.length === 0),
      ).toBe(true);
      expect(
        await Promise.all(
          [...f.files].map(async (file) => [await readFile(file), (await stat(file)).mtimeMs]),
        ),
      ).toEqual(before);
    },
  );
  it.each(["bamboo", "argos"] as const)(
    "projects all six independent phases for %s",
    async (plugin) => {
      const f = await fixture(plugin);
      const before = await Promise.all(
        [...f.files].map(async (file) => [await readFile(file), (await stat(file)).mtimeMs]),
      );
      const taskBefore = JSON.stringify(f.task);
      const projection = await f.inspect();
      expect(projection.phases.map((p) => p.status)).toEqual(Array(6).fill("succeeded"));
      expect(projection.taskExecutionState).toBe("pending");
      expect(projection.agentExecutionState).toBe(plugin === "argos" ? "completed" : "unknown");
      expect(JSON.stringify(f.task)).toBe(taskBefore);
      expect(
        await Promise.all(
          [...f.files].map(async (file) => [await readFile(file), (await stat(file)).mtimeMs]),
        ),
      ).toEqual(before);
    },
  );
  it("keeps ended investigation distinct from pending publication across reopen/retry", async () => {
    const f = await fixture();
    await rm(f.paths.publishDocumentAudit);
    const first = await f.inspect();
    expect(first.agentExecutionState).toBe("completed");
    expect(first.phases[0]?.status).toBe("succeeded");
    expect(first.phases[1]?.status).toBe("pending");
    expect(first.phases[5]?.status).not.toBe("succeeded");
    expect(await f.inspect()).toEqual(first);
  });
  it.each(["readback", "target", "preview", "url", "hash"] as const)(
    "rejects publication %s drift",
    async (kind) => {
      const f = await fixture();
      await f.json(f.paths.publishDocumentAudit, {
        ...f.publication,
        ...(kind === "readback" ? { readback_verified: undefined } : {}),
        ...(kind === "target" ? { parent_wiki_token: "other" } : {}),
        ...(kind === "preview" ? { preview: true } : {}),
        ...(kind === "url" ? { feishu_doc_url: "https://evil.example/wiki/node" } : {}),
        ...(kind === "hash" ? { readback_markdown_sha256: sha("drift") } : {}),
      });
      expect((await f.inspect()).phases[1]?.status).not.toBe("succeeded");
    },
  );
  it("preserves an evidenced failed review", async () => {
    const f = await fixture();
    const review = { ...f.review, review_passed: false, blockers: ["unsafe text must not escape"] };
    await f.json(f.paths.reviewResult, review);
    f.receipts.operations["review:1"].hashes[f.paths.reviewResult] = sha(JSON.stringify(review));
    await f.json(path.join(f.paths.runDirectory, "pipeline-receipts.json"), f.receipts);
    const p = await f.inspect();
    expect(p.phases[2]?.status).toBe("failed");
    expect(JSON.stringify(p)).not.toContain("unsafe text");
    f.receipts.round = 2;
    await f.json(path.join(f.paths.runDirectory, "pipeline-receipts.json"), f.receipts);
    expect((await f.inspect()).phases[2]?.status).toBe("failed");
  });
  it("does not require Bamboo's current queue Agent to remain the investigator", async () => {
    const f = await fixture("bamboo");
    f.task.agentId = "R";
    expect((await f.inspect()).phases[0]?.status).toBe("succeeded");
  });
  it("keeps Bamboo business and notification outcomes independent with per-result close receipts", async () => {
    const f = await fixture("bamboo");
    await rm(f.sopFile);
    let p = await f.inspect();
    expect(p.phases[3]?.status).toBe("unknown");
    expect(p.phases[4]?.status).toBe("succeeded");
    await f.json(f.sopFile, { success: false, sop_writeback_status: "failed" });
    p = await f.inspect();
    expect(p.phases[3]?.status).toBe("failed");
    expect(p.phases[4]?.status).toBe("succeeded");
    await f.json(f.paths.closeAudit, {
      ...f.close,
      notification_close: { success: false },
      results: [{ ...f.closeEntry, message_reply_status: "failed" }],
    });
    expect((await f.inspect()).phases[4]?.status).toBe("failed");
  });
  it("does not accept minimal or preview Bamboo SOP publication receipts", async () => {
    const f = await fixture("bamboo");
    for (const drift of [
      { preview: true },
      { rule_id: "other" },
      { troubleshooting_sop_doc: "https://a.feishu.cn/wiki/other" },
      { sop_doc_archive_status: "failed" },
      { sop_doc_write_status: "pending" },
      { sop_title: "other" },
      { sop_doc_token: undefined },
      { sop_parent_wiki_token: "other" },
    ]) {
      await f.json(f.sopFile, { ...f.sopPublication, ...drift });
      expect((await f.inspect()).phases[3]?.status).not.toBe("succeeded");
      expect((await f.inspect()).phases[4]?.status).toBe("succeeded");
    }
    await f.json(f.sopFile, {
      success: true,
      sop_writeback_status: "succeeded",
      sop_doc_url: f.result.sop_doc_url,
    });
    expect((await f.inspect()).phases[3]?.status).toBe("unknown");
  });
  it("rejects passing Argos review-input binding drift", async () => {
    const f = await fixture();
    const input = JSON.parse(await readFile(f.paths.reviewInput, "utf8"));
    expect((await f.inspect()).phases[2]?.status).toBe("succeeded");
    for (const drift of [
      { version: 2 },
      { result_id: "other" },
      { round: 2 },
      { output_file: "/etc/passwd" },
      { agent_id: "other" },
    ]) {
      await f.json(f.paths.reviewInput, { ...input, ...drift });
      expect((await f.inspect()).phases[2]?.status).toBe("unknown");
    }
  });
  it.each(["bamboo", "argos"] as const)(
    "rejects %s validation and final recorded disagreements",
    async (plugin) => {
      const f = await fixture(plugin);
      if (plugin === "bamboo") {
        await f.json(path.join(f.paths.runDirectory, "validate-123.json"), {
          overallValid: true,
          overall_valid: false,
        });
        expect((await f.inspect()).phases[2]?.status).not.toBe("succeeded");
        await f.json(path.join(f.paths.runDirectory, "validate-123.json"), { overallValid: true });
      }
      const validationFile = path.join(f.paths.runDirectory, "validate-result-dir.json");
      const validation = JSON.parse(await readFile(validationFile, "utf8"));
      await f.json(
        validationFile,
        plugin === "bamboo"
          ? {
              ...validation,
              per_result_close_readiness: [
                { result_id: "123", ready_for_close: true, blockers: ["blocked"] },
              ],
            }
          : { ...validation, invalid: 1 },
      );
      expect((await f.inspect()).phases[5]?.status).not.toBe("succeeded");
      await f.json(validationFile, validation);
      for (const drift of [
        { blockers: ["blocked"] },
        { business_close: { success: false } },
        { notification_close: { success: false } },
        { result_dir: path.join(f.cwd, "other") },
        { final_drain: { ready_to_report_complete: true, blockers: ["blocked"] } },
      ]) {
        await f.json(f.paths.runSummary, {
          ready_to_report_complete: true,
          final_drain: { ready_to_report_complete: true },
          ...drift,
        });
        expect((await f.inspect()).phases[5]?.status).not.toBe("succeeded");
      }
    },
  );
  it.each(["host_receipt", "snapshot_sha256"] as const)(
    "does not ignore a supplied unbound review %s",
    async (field) => {
      const f = await fixture();
      const review = {
        ...f.review,
        [field]: field === "host_receipt" ? { agent_id: "other" } : sha("missing"),
      };
      await f.json(f.paths.reviewResult, review);
      f.receipts.operations["review:1"].hashes[f.paths.reviewResult] = sha(JSON.stringify(review));
      await f.json(path.join(f.paths.runDirectory, "pipeline-receipts.json"), f.receipts);
      expect((await f.inspect()).phases[2]?.status).toBe("unknown");
    },
  );
  it.each(["bamboo", "argos"] as const)(
    "requires the original %s validation gates",
    async (plugin) => {
      const f = await fixture(plugin);
      const preReview = path.join(
        f.paths.runDirectory,
        plugin === "bamboo" ? "validate-123.json" : "validate-before-review.json",
      );
      await rm(preReview);
      expect((await f.inspect()).phases[2]?.status).toBe("unknown");
      await f.json(
        preReview,
        plugin === "bamboo"
          ? { overallValid: true }
          : {
              success: true,
              total: 1,
              valid: 1,
              invalid: 0,
              results: [{ result_id: "123" }],
              per_result_close_readiness: { "123": { ready_for_close: true, blockers: [] } },
            },
      );
      await rm(path.join(f.paths.runDirectory, "validate-result-dir.json"));
      expect((await f.inspect()).phases[5]?.status).not.toBe("succeeded");
      await f.json(
        path.join(f.paths.runDirectory, "validate-result-dir.json"),
        plugin === "bamboo"
          ? {
              success: true,
              close_ready: 1,
              close_blocked: 0,
              per_result_close_readiness: [
                { result_id: "other", ready_for_close: true, blockers: [] },
              ],
            }
          : {
              success: true,
              total: 1,
              valid: 1,
              invalid: 0,
              results: [{ result_id: "other" }],
              per_result_close_readiness: { other: { ready_for_close: true, blockers: [] } },
            },
      );
      expect((await f.inspect()).phases[5]?.status).not.toBe("succeeded");
    },
  );
  it.each(["bamboo", "argos"] as const)(
    "does not accept %s final report disagreement",
    async (plugin) => {
      const f = await fixture(plugin);
      await f.json(f.paths.runReport, {
        success: true,
        ready_to_report_complete: false,
        final_drain: { ready_to_report_complete: true },
      });
      expect((await f.inspect()).phases[5]?.status).not.toBe("succeeded");
    },
  );
  it.each(["business", "notification"] as const)("does not conflate %s failures", async (kind) => {
    const f = await fixture();
    await f.json(f.paths.closeAudit, {
      ...f.close,
      results: [
        {
          ...f.closeEntry,
          ...(kind === "business"
            ? { sop_writeback_status: "failed" }
            : { message_reply_status: "failed" }),
        },
      ],
    });
    await f.bind("close", [f.paths.closeAudit]);
    const p = await f.inspect();
    expect(p.phases[3]?.status).toBe(kind === "business" ? "failed" : "succeeded");
    expect(p.phases[4]?.status).toBe(kind === "notification" ? "failed" : "succeeded");
    expect(p.phases[5]?.status).not.toBe("succeeded");
  });
  it("does not use an unrelated close or a false final drain", async () => {
    const f = await fixture();
    await f.json(f.paths.runSummary, {
      ready_to_report_complete: true,
      final_drain: { ready_to_report_complete: false },
    });
    await f.bind("summary", [f.paths.runSummary]);
    expect((await f.inspect()).phases[5]?.status).toBe("pending");
    await f.json(f.paths.closeAudit, {
      ...f.close,
      results: [{ ...f.closeEntry, result_id: "456" }],
    });
    expect((await f.inspect()).phases[3]?.status).not.toBe("succeeded");
  });
  it("uses pending result schema without claiming investigation success", async () => {
    const f = await fixture();
    await f.json(f.paths.investigationResult, {
      ...f.result,
      status: "pending",
      pending_reason: "auth",
      pending_admission: {},
    });
    expect((await f.inspect()).phases[0]?.status).toBe("pending");
  });
  it.each(["legacy", "task", "result", "attempt", "claim", "directory", "agent"] as const)(
    "refuses unproved %s association",
    async (kind) => {
      const f = await fixture();
      if (kind === "legacy") delete f.task.originalResources;
      if (kind === "task") f.task.id = "other";
      if (kind === "result") f.task.resultId = "456";
      if (kind === "attempt") f.task.originalResources!.originalArtifactAttempt = 2;
      if (kind === "claim") await f.json(f.paths.workItems, [{ ...f.item, record_id: "other" }]);
      if (kind === "directory")
        f.task.originalResources!.resultDirectory = path.join(f.cwd, "other");
      if (kind === "agent") f.task.agentId = "other";
      expect((await f.inspect()).phases.every((p) => p.status === "unknown")).toBe(true);
    },
  );
  it.each(["null", "empty", "partial", "oversize", "directory", "symlink", "staging"] as const)(
    "rejects %s artifacts",
    async (kind) => {
      const f = await fixture();
      await rm(f.paths.investigationResult);
      if (kind === "directory") await mkdir(f.paths.investigationResult);
      else if (kind === "symlink") {
        const outside = await mkdtemp(path.join(os.tmpdir(), "outside-progress-"));
        roots.push(outside);
        await writeFile(path.join(outside, "result"), JSON.stringify(f.result));
        await symlink(path.join(outside, "result"), f.paths.investigationResult);
      } else if (kind === "staging") await f.json(`${f.paths.investigationResult}.tmp`, f.result);
      else
        await f.text(
          f.paths.investigationResult,
          {
            null: "null",
            empty: "{}",
            partial: "{",
            oversize: " ".repeat(1024 * 1024 + 1),
          }[kind],
        );
      expect((await f.inspect()).phases[0]?.status).not.toBe("succeeded");
    },
  );
  it("does not read receipt supplied paths or accept receipt resource drift", async () => {
    const f = await fixture();
    f.receipts.operations.investigation.hashes = {
      "/etc/passwd": sha("secret"),
    } as typeof f.receipts.operations.investigation.hashes;
    await f.json(path.join(f.paths.runDirectory, "pipeline-receipts.json"), f.receipts);
    expect((await f.inspect()).agentExecutionState).toBe("unknown");
    f.receipts.resources.workspaceId = "other";
    await f.json(path.join(f.paths.runDirectory, "pipeline-receipts.json"), f.receipts);
    expect((await f.inspect()).phases.every((p) => p.status === "unknown")).toBe(true);
  });
  it("does not require unrelated batch drain for an exactly bound public single workflow", async () => {
    const f = await fixture("bamboo");
    const prepareFile = path.join(f.paths.runDirectory, "prepare-single.json");
    await f.json(prepareFile, { success: true, result_id: "123" });
    f.task.originalResources!.workflow = {
      mode: "single",
      cwd: f.cwd,
      resultDirectory: f.paths.runDirectory,
      workItemsFile: f.paths.workItems,
      prepareFile,
    };
    const item = {
      ...f.item,
      ai_session_id: "claim",
      processing_started_at: "2026-12-06",
      claim_writeback_status: "succeeded",
    };
    await f.json(f.paths.workItems, [item]);
    const snapshotId = sha("snapshot");
    const host = {
      result_id: "123",
      role: "reviewer",
      claim_scope_sha256: originalClaimHash(item),
      state: "completed",
      delivered: true,
      agent_id: "R",
      review_round: 1,
      review_snapshot_id: snapshotId,
    };
    const state = {
      kind: "bamboo_alert_auto_orchestrator_state",
      workflow_mode: "single_alert",
      single_result_id: "123",
      work_items_file: f.paths.workItems,
      prepare_file: prepareFile,
      claim_binding: {
        prepare_file: prepareFile,
        prepare_sha256: sha(JSON.stringify({ success: true, result_id: "123" })),
        items: { "123": { ...item, sha256: originalClaimHash(item) } },
      },
      agent_receipts: { "123": { reviewer: host } },
      next_action: "verify_single_alert_required",
    };
    await f.json(path.join(f.paths.runDirectory, "auto-orchestrator-state.json"), state);
    const prepared = {
      result_id: "123",
      rule_id: "rule",
      inspect_result: { result: { id: "123", rules_id: "rule", false_data_length: 1 } },
    };
    await f.json(f.paths.reviewResult, {
      ...f.review,
      review_snapshot_id: snapshotId,
      host_receipt: host,
      evidence_sha256: {
        "123.json": sha(JSON.stringify(f.result)),
        "123-prepared-data.json": sha(JSON.stringify(prepared)),
      },
    });
    await f.json(path.join(f.paths.runDirectory, "123-prepared-data.json"), prepared);
    await f.json(path.join(f.paths.runDirectory, "123.review-snapshot.json"), {
      result_id: "123",
      review_snapshot_id: snapshotId,
      review_round: 1,
    });
    const sourceHashes = {
      model_result: sha(JSON.stringify(f.result)),
      work_item: sha(JSON.stringify([item])),
      report: sha("report"),
    };
    await f.json(path.join(f.paths.runDirectory, "123.model-validation.json"), {
      ...JSON.parse(await readFile(path.join(f.paths.runDirectory, "validate-123.json"), "utf8")),
      kind: "bamboo_model_result_validation",
      result_id: "123",
      overallValid: true,
      source_sha256: sourceHashes,
    });
    await f.json(path.join(f.paths.runDirectory, "123.report-validation.json"), {
      kind: "bamboo_report_draft_validation",
      result_id: "123",
      success: true,
      source_sha256: sourceHashes,
    });
    const formalReview = JSON.parse(await readFile(f.paths.reviewResult, "utf8"));
    await f.json(f.paths.closeAudit, {
      ...f.close,
      review_round: 1,
      review_snapshot_id: snapshotId,
      review_sha256: sha(JSON.stringify(formalReview)),
      results: [{ ...f.closeEntry, review_audit: { valid: true, review: formalReview } }],
    });
    const reviewBytes = await readFile(f.paths.reviewResult);
    const closeBytes = await readFile(f.paths.closeAudit);
    const singleSummary = {
      kind: "bamboo_single_alert_verification",
      result_id: "123",
      result_dir: f.paths.runDirectory,
      base_token: "base",
      table_id: "table",
      record_id: "record",
      ai_result: f.result.ai_result,
      review_round: 1,
      review_snapshot_id: snapshotId,
      review_sha256: sha(reviewBytes.toString("utf8")),
      close_sha256: sha(closeBytes.toString("utf8")),
      close_review_binding: { success: true },
      business_close: { success: true },
      notification_close: { success: true },
      blockers: [],
      validation: JSON.parse(
        await readFile(path.join(f.paths.runDirectory, "validate-result-dir.json"), "utf8"),
      ),
      status: "succeeded",
      ready_to_report_complete: true,
    };
    const summaryFile = path.join(f.paths.runDirectory, "single-summary.json");
    await f.json(summaryFile, singleSummary);
    await rm(f.paths.runSummary);
    expect((await f.inspect()).phases[5]!.status).toBe("succeeded");
    for (const drift of [
      { result_dir: path.join(f.cwd, "unrelated") },
      { business_close: { success: false } },
      { notification_close: { success: false } },
      { blockers: ["failed"] },
      { review_sha256: sha("other") },
      { close_sha256: sha("other") },
      { base_token: "other" },
      { review_snapshot_id: "other" },
      { validation: { success: false } },
    ]) {
      await f.json(summaryFile, { ...singleSummary, ...drift });
      expect((await f.inspect()).phases[5]!.status).not.toBe("succeeded");
    }
    await f.json(summaryFile, singleSummary);
    f.task.agentId = "parent";
    f.task.originalResources!.workflowAgentId = "parent";
    delete f.task.originalResources!.stageAgents;
    expect((await f.inspect()).phases.map((p) => p.status)).toEqual(Array(6).fill("succeeded"));
    delete f.task.originalResources!.workflowAgentId;
    expect((await f.inspect()).phases.every((p) => p.status === "unknown")).toBe(true);
    f.task.originalResources!.workflowAgentId = "parent";
    await rm(f.paths.publishDocumentAudit);
    expect((await f.inspect()).nextAction).toBe("verify_single_alert_required");
    await f.json(path.join(f.paths.runDirectory, "auto-orchestrator-state.json"), {
      ...state,
      claim_binding: {
        ...state.claim_binding,
        items: { "123": { ...item, sha256: sha("wrong") } },
      },
    });
    expect((await f.inspect()).phases.every((p) => p.status === "unknown")).toBe(true);
  });
});
