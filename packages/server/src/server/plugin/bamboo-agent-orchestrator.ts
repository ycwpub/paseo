import type { AlertTroubleshooterConfig } from "@getpaseo/protocol/messages";
import type {
  AlertTroubleshooterRecordExecutionInput,
  AlertTroubleshooterRecordExecutionResult,
} from "./alert-troubleshooter-agent-execution.js";
import {
  bambooAgentArtifactPaths,
  buildBambooLocalValidation,
  ensureBambooAgentArtifactDirectories,
  existingBambooArtifact,
  readBambooInvestigationResult,
  readBambooSopSummaryResult,
  readRequiredBambooMarkdown,
  writeBambooAgentJsonAtomic,
  type BambooAgentArtifactPaths,
  type BambooInvestigationResult,
  type BambooSopSummaryResult,
} from "./bamboo-agent-artifact-store.js";
import {
  buildBambooRunSummary,
  closeBambooReadyWorkItem,
  prepareBambooAgentData,
  publishBambooSopSummary,
  renderBambooRunReport,
  validateBambooModelResult,
  validateBambooFinalDrain,
  validateBambooResultDirectory,
  type BambooCloseReadyResult,
  type BambooModelValidation,
  type BambooPreparedAgentData,
  type BambooResultDirectoryValidation,
  type BambooRunReport,
  type BambooRunSummary,
  type BambooSopPublication,
} from "./bamboo-agent-runner.js";
import {
  buildBambooInvestigationReworkPrompt,
  reviewBambooAgentArtifacts,
} from "./bamboo-agent-review-gate.js";
import {
  publishBambooTroubleshooterDocument,
  type BambooTroubleshooterDocumentPublication,
} from "./bamboo-troubleshooter-document-publisher.js";
import { AlertTroubleshooterPendingError } from "./alert-troubleshooter-failure-policy.js";
import {
  applyBambooPreparedRecordMetadata,
  resolveBambooPreparedRecordMetadata,
  type BambooPreparedRecordMetadata,
} from "./bamboo-prepared-record-metadata.js";
import { resolveBambooMessageReplyTarget } from "./bamboo-message-reply-target.js";
import { classifyBambooPreparedRuleSupport } from "./bamboo-rule-support-classifier.js";
import { bambooDateKeys } from "./bamboo-date-range.js";
import { buildBambooTaskRunReport } from "./bamboo-run-report.js";
import { BAMBOO_TASK_MEMORY_CHECK_PROMPT } from "./bamboo-task-memory-check.js";

const STAGE_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["completed"] },
    artifacts: { type: "array", items: { type: "string" } },
  },
  required: ["status", "artifacts"],
  additionalProperties: false,
};
const MAX_REVIEW_REWORKS = 2;

export interface BambooAgentOrchestratorDependencies {
  prepareAgentData(input: {
    config: AlertTroubleshooterConfig;
    record: AlertTroubleshooterRecordExecutionInput["record"];
    workspaceCwd: string;
    outputDirectory: string;
    auditFile: string;
    commandEnvironment?: NodeJS.ProcessEnv;
  }): Promise<BambooPreparedAgentData>;
  persistPreparedMetadata(input: {
    execution: AlertTroubleshooterRecordExecutionInput;
    metadata: BambooPreparedRecordMetadata;
  }): Promise<void>;
  publishDocument(input: {
    config: AlertTroubleshooterConfig;
    record: AlertTroubleshooterRecordExecutionInput["record"];
    workspaceCwd: string;
    wikiTarget: { spaceId: string; parentNodeToken: string };
    markdownFile?: string;
    auditFile?: string;
    commandEnvironment?: NodeJS.ProcessEnv;
  }): Promise<BambooTroubleshooterDocumentPublication>;
  publishSop(input: {
    config: AlertTroubleshooterConfig;
    record: AlertTroubleshooterRecordExecutionInput["record"];
    workspaceCwd: string;
    ruleId: string;
    markdownFile: string;
    auditFile: string;
    commandEnvironment?: NodeJS.ProcessEnv;
  }): Promise<BambooSopPublication>;
  validateModelResult(input: {
    workspaceCwd: string;
    resultFile: string;
    workItemFile: string;
    markdownFile: string;
    auditFile: string;
    commandEnvironment?: NodeJS.ProcessEnv;
  }): Promise<BambooModelValidation>;
  validateResultDirectory(input: {
    workspaceCwd: string;
    resultDirectory: string;
    workItemsFile: string;
    auditFile: string;
    commandEnvironment?: NodeJS.ProcessEnv;
  }): Promise<BambooResultDirectoryValidation>;
  closeReadyWorkItem(input: {
    workspaceCwd: string;
    resultDirectory: string;
    workItemsFile: string;
    auditFile: string;
    commandEnvironment?: NodeJS.ProcessEnv;
  }): Promise<BambooCloseReadyResult>;
  buildRunSummary(input: {
    workspaceCwd: string;
    scanDirectoryUrl: string;
    resultDirectory: string;
    workItemsFile: string;
    auditFile: string;
    dateKeys?: string[];
    commandEnvironment?: NodeJS.ProcessEnv;
  }): Promise<BambooRunSummary>;
  validateFinalDrain(input: {
    workspaceCwd: string;
    scanDirectoryUrl: string;
    resultDirectory: string;
    workItemsFile: string;
    auditFile: string;
    dateKeys?: string[];
    commandEnvironment?: NodeJS.ProcessEnv;
  }): Promise<BambooRunSummary>;
  renderRunReport(input: {
    workspaceCwd: string;
    resultDirectory: string;
    runSummaryFile: string;
    auditFile: string;
    commandEnvironment?: NodeJS.ProcessEnv;
  }): Promise<BambooRunReport>;
}

export type BambooAgentOrchestrator = (
  input: AlertTroubleshooterRecordExecutionInput,
  dependencies?: BambooAgentOrchestratorDependencies,
) => Promise<AlertTroubleshooterRecordExecutionResult>;

export const defaultBambooAgentOrchestratorDependencies: BambooAgentOrchestratorDependencies = {
  prepareAgentData: prepareBambooAgentData,
  persistPreparedMetadata: async () => {},
  publishDocument: publishBambooTroubleshooterDocument,
  publishSop: publishBambooSopSummary,
  validateModelResult: validateBambooModelResult,
  validateResultDirectory: validateBambooResultDirectory,
  closeReadyWorkItem: closeBambooReadyWorkItem,
  buildRunSummary: buildBambooRunSummary,
  validateFinalDrain: validateBambooFinalDrain,
  renderRunReport: renderBambooRunReport,
};

function investigationPrompt(input: {
  runInput: string;
  preparedAudit: string;
  investigationInput: string;
  resultFile: string;
  reportFile: string;
  ruleSopDraft: string;
  troubleshootingSkills: readonly string[];
  referenceFeishuDocs: readonly string[];
}): string {
  return [
    "你是 Bamboo 单条报警排查 Agent。你拥有独立上下文，不得依赖其它 Agent 的聊天记录。",
    "先运行 `life-settle-ai-assistant bamboo guide alert-troubleshooter`，遵循其中的 Shared project context、归因枚举、证据和样本点查要求。",
    BAMBOO_TASK_MEMORY_CHECK_PROMPT,
    `代码生成的任务输入：${input.runInput}`,
    `代码准备的排查数据：${input.preparedAudit}`,
    `本阶段输入清单：${input.investigationInput}`,
    input.troubleshootingSkills.length > 0
      ? `按需使用这些增强 Skill：${input.troubleshootingSkills.join("、")}`
      : "未配置额外增强 Skill。",
    input.referenceFeishuDocs.length > 0
      ? `补充参考飞书文档：${input.referenceFeishuDocs.join("、")}`
      : "未配置额外参考飞书文档。",
    "只读取上述本地文件、当前可见记忆和完成排查所需的只读证据。不得扫描或认领其它记录，不得更新 Base、飞书文档、Bamboo 卡片或群消息。",
    `先把完整结果 JSON 写入 ${input.resultFile}.tmp，再原子重命名为 ${input.resultFile}。`,
    'JSON 必须满足 Runner 模型结果契约：version=1、result_id、status、summary/ai_summary、固定 attribution_result、confidence、sample_count_authority、sample_checks、evidence_items、writeback_owner="parent_orchestrator"。有有效样本时必须包含真实点查证据；不得留下 TBD/TODO/请填写等占位内容。',
    "status=succeeded 时设置 success=true；等待授权时设置 status=pending、waiting_for_user_authorization=true 和结构化 pending_admission。不得用权限不足推导业务对象不存在。",
    `把完整排查报告先写入 ${input.reportFile}.tmp，再原子重命名为 ${input.reportFile}。`,
    "排查报告必须包含以下五个原样标题：一、基础信息；二、原始Bamboo结果摘要；三、深度排查过程；四、证据链汇总；五、归因结论与建议。",
    `把本规则可复用 SOP 草稿先写入 ${input.ruleSopDraft}.tmp，再原子重命名为 ${input.ruleSopDraft}。没有可沉淀内容时也要写明原因。`,
    "最终回复只确认本地文件已经完成，不要在回复中传递排查正文。",
  ].join("\n\n");
}

function sopSummaryPrompt(input: {
  preparedAudit: string;
  investigationResult: string;
  investigationReport: string;
  ruleSopDraft: string;
  summaryInput: string;
  summaryResult: string;
  summaryMarkdown: string;
}): string {
  return [
    "你是 Bamboo SOP 文档汇总 Agent。你拥有独立上下文，只能通过本地文件接收上游结果。",
    "先运行 `life-settle-ai-assistant bamboo guide alert-troubleshooter`，仅提炼本条规则可复用、已被证据验证的步骤。",
    BAMBOO_TASK_MEMORY_CHECK_PROMPT,
    `代码准备的数据：${input.preparedAudit}`,
    `排查结果：${input.investigationResult}`,
    `排查报告：${input.investigationReport}`,
    `规则 SOP 草稿：${input.ruleSopDraft}`,
    `本阶段输入清单：${input.summaryInput}`,
    "汇总可复用的规则排查步骤；不要执行飞书文档发布、Base 回写、卡片更新、群消息回复或任何其它写副作用。",
    `先把结果 JSON 写入 ${input.summaryResult}.tmp，再原子重命名为 ${input.summaryResult}。`,
    'JSON 必须包含 version=1、result_id、status="ready|skipped"、summary，可发布时必须包含 rule_id。',
    `先把最终 SOP Markdown 写入 ${input.summaryMarkdown}.tmp，再原子重命名为 ${input.summaryMarkdown}。`,
    "最终回复只确认本地文件已经完成，不要在回复中传递 SOP 正文。",
  ].join("\n\n");
}

function buildRunnerWorkItem(input: {
  execution: AlertTroubleshooterRecordExecutionInput;
  prepared: BambooPreparedAgentData;
  resultId: string;
}): Record<string, unknown> {
  const closeContext = input.execution.closeContext;
  if (!closeContext) {
    throw new Error("无法解析 Bamboo 日报 Base 的关闭上下文，不能执行受控 close");
  }
  const record = input.execution.record;
  const replyMessageId = resolveBambooMessageReplyTarget(record.messageId);
  const extra = {
    ...record.extra,
    ...(record.messageId ? { message_id: record.messageId } : {}),
    ...(record.chatId ? { chat_id: record.chatId, group_id: record.chatId } : {}),
    ...(record.chatName ? { chat_name: record.chatName } : {}),
    trigger: record.trigger,
  };
  return {
    ...input.prepared.work_item,
    result_id: input.resultId,
    record_id: record.recordId,
    base_token: closeContext.baseToken,
    table_id: closeContext.tableId,
    parent_wiki_token: closeContext.parentWikiToken,
    target_space_id: closeContext.targetSpaceId,
    task_name: record.taskName ?? `Bamboo result_id ${input.resultId}`,
    task_date: record.tableDate,
    task_time: record.taskTime ?? record.messageTime ?? "",
    ...(replyMessageId ? { message_id: replyMessageId } : {}),
    rule_id: record.ruleId ?? input.prepared.rule_id ?? "",
    expected_rule_id: record.ruleId ?? input.prepared.rule_id ?? "",
    bamboo_url: record.bambooUrl ?? "",
    alarm_record_detail_id: record.alarmRecordDetailId ?? "",
    task_id: record.taskId ?? "",
    troubleshooting_sop_doc: input.execution.config.troubleshootingSopDoc,
    extra,
    source: "paseo-bamboo-agent-orchestrator",
  };
}

async function preparePipelineArtifacts(input: {
  execution: AlertTroubleshooterRecordExecutionInput;
  dependencies: BambooAgentOrchestratorDependencies;
  paths: BambooAgentArtifactPaths;
  resultId: string;
}): Promise<{
  prepared: BambooPreparedAgentData;
  execution: AlertTroubleshooterRecordExecutionInput;
}> {
  const previousReviewResult = await existingBambooArtifact(input.paths.previousReviewResult);
  await ensureBambooAgentArtifactDirectories(input.paths);
  const prepared = await input.dependencies.prepareAgentData({
    config: input.execution.config,
    record: input.execution.record,
    workspaceCwd: input.execution.workspace.cwd,
    outputDirectory: input.paths.preparedDirectory,
    auditFile: input.paths.preparedAudit,
    commandEnvironment: input.execution.commandEnvironment,
  });
  const metadata = resolveBambooPreparedRecordMetadata({
    resultId: input.resultId,
    record: input.execution.record,
    prepared,
  });
  await input.dependencies.persistPreparedMetadata({
    execution: input.execution,
    metadata,
  });
  const execution = {
    ...input.execution,
    record: applyBambooPreparedRecordMetadata(input.execution.record, metadata),
  };
  await writeBambooAgentJsonAtomic(input.paths.runInput, {
    version: 1,
    result_id: input.resultId,
    queue_item_id: execution.item.id,
    attempt: execution.item.attempts,
    trigger: execution.item.trigger,
    record: execution.record,
    wiki_target: execution.wikiTarget ?? null,
    processing_instructions: execution.prompt,
    previous_review_result: previousReviewResult,
    writeback_owner: "parent_orchestrator",
  });
  const workItem = buildRunnerWorkItem({
    execution,
    prepared,
    resultId: input.resultId,
  });
  await Promise.all([
    writeBambooAgentJsonAtomic(input.paths.workItem, workItem),
    writeBambooAgentJsonAtomic(input.paths.workItems, [workItem]),
    writeBambooAgentJsonAtomic(input.paths.resultWorkItems, [workItem]),
  ]);
  await writeBambooAgentJsonAtomic(input.paths.investigationInput, {
    version: 1,
    run_input: input.paths.runInput,
    prepared_audit: input.paths.preparedAudit,
    prepared_data_path: prepared.prepared_data_path ?? null,
    total_sop_local_path: prepared.total_sop_local_path ?? null,
    rule_sop_local_path: prepared.rule_sop_local_path ?? null,
    work_item: input.paths.workItem,
    troubleshooting_skills: execution.config.troubleshootingSkills,
    reference_feishu_docs: execution.config.referenceFeishuDocs,
    output_files: {
      result: input.paths.investigationResult,
      report: input.paths.investigationReport,
      rule_sop_draft: input.paths.ruleSopDraft,
    },
  });
  return { prepared, execution };
}

async function runInvestigationStage(input: {
  execution: AlertTroubleshooterRecordExecutionInput;
  paths: BambooAgentArtifactPaths;
  resultId: string;
}): Promise<{
  agentId: string;
  result: BambooInvestigationResult;
  reportMarkdown: string;
}> {
  const agent = await input.execution.launchAgent({
    stage: "investigation",
    onAgentAccepted: async (agentId) => {
      await input.execution.acceptOriginalResources?.({
        stageAgents: [{ stage: "investigation", round: 1, agentId }],
      });
    },
    title: `Bamboo 排查 · ${input.resultId}`,
    prompt: investigationPrompt({
      runInput: input.paths.runInput,
      preparedAudit: input.paths.preparedAudit,
      investigationInput: input.paths.investigationInput,
      resultFile: input.paths.investigationResult,
      reportFile: input.paths.investigationReport,
      ruleSopDraft: input.paths.ruleSopDraft,
      troubleshootingSkills: input.execution.config.troubleshootingSkills,
      referenceFeishuDocs: input.execution.config.referenceFeishuDocs,
    }),
    outputSchema: STAGE_OUTPUT_SCHEMA,
    labels: { bambooAgentRole: "investigation", bambooResultId: input.resultId },
  });
  const result = await readBambooInvestigationResult(input.paths.investigationResult);
  const reportMarkdown = await readRequiredBambooMarkdown(
    input.paths.investigationReport,
    "排查报告",
  );
  await readRequiredBambooMarkdown(input.paths.ruleSopDraft, "规则 SOP 草稿");
  return { agentId: agent.agentId, result, reportMarkdown };
}

async function runSopSummaryStage(input: {
  execution: AlertTroubleshooterRecordExecutionInput;
  paths: BambooAgentArtifactPaths;
  resultId: string;
  prepared: BambooPreparedAgentData;
  round: number;
}): Promise<{ result: BambooSopSummaryResult; markdown: string }> {
  await writeBambooAgentJsonAtomic(input.paths.sopSummaryInput, {
    version: 1,
    result_id: input.resultId,
    prepared_audit: input.paths.preparedAudit,
    investigation_result: input.paths.investigationResult,
    investigation_report: input.paths.investigationReport,
    rule_sop_draft: input.paths.ruleSopDraft,
    current_total_sop: input.prepared.total_sop_local_path ?? null,
    current_rule_sop: input.prepared.rule_sop_local_path ?? null,
    output_files: {
      result: input.paths.sopSummaryResult,
      markdown: input.paths.sopSummaryMarkdown,
    },
  });
  await input.execution.launchAgent({
    stage: "sop_summary",
    onAgentAccepted: async (agentId) => {
      await input.execution.acceptOriginalResources?.({
        stageAgents: [{ stage: "sop_summary", round: input.round, agentId }],
      });
    },
    title: `Bamboo SOP 汇总 · ${input.resultId}`,
    prompt: sopSummaryPrompt({
      preparedAudit: input.paths.preparedAudit,
      investigationResult: input.paths.investigationResult,
      investigationReport: input.paths.investigationReport,
      ruleSopDraft: input.paths.ruleSopDraft,
      summaryInput: input.paths.sopSummaryInput,
      summaryResult: input.paths.sopSummaryResult,
      summaryMarkdown: input.paths.sopSummaryMarkdown,
    }),
    outputSchema: STAGE_OUTPUT_SCHEMA,
    labels: { bambooAgentRole: "sop_summary", bambooResultId: input.resultId },
  });
  return {
    result: await readBambooSopSummaryResult(input.paths.sopSummaryResult),
    markdown: await readRequiredBambooMarkdown(input.paths.sopSummaryMarkdown, "SOP 汇总文档"),
  };
}

interface BambooPublishedArtifacts {
  document: BambooTroubleshooterDocumentPublication;
  sop: BambooSopPublication;
}

function assertLocalArtifacts(input: {
  resultId: string;
  investigation: BambooInvestigationResult;
  reportMarkdown: string;
  sopSummary: BambooSopSummaryResult;
  sopMarkdown: string;
}): void {
  const validation = buildBambooLocalValidation(input);
  if (!validation.valid) {
    throw new Error(`Bamboo 本地产物校验失败：${validation.blockers.join("；")}`);
  }
}

async function publishAgentArtifacts(input: {
  execution: AlertTroubleshooterRecordExecutionInput;
  dependencies: BambooAgentOrchestratorDependencies;
  paths: BambooAgentArtifactPaths;
  investigation: BambooInvestigationResult;
  sopSummary: BambooSopSummaryResult;
  prepared: BambooPreparedAgentData;
}): Promise<BambooPublishedArtifacts> {
  if (!input.execution.wikiTarget) {
    throw new Error("无法解析当前日报 Base 的 Wiki 节点，不能归档排查文档");
  }
  const document = await input.dependencies.publishDocument({
    config: input.execution.config,
    record: input.execution.record,
    workspaceCwd: input.execution.workspace.cwd,
    wikiTarget: input.execution.wikiTarget,
    markdownFile: input.paths.investigationReport,
    auditFile: input.paths.publishDocumentAudit,
    commandEnvironment: input.execution.commandEnvironment,
  });
  let sop: BambooSopPublication;
  if (input.sopSummary.status === "ready") {
    const ruleId =
      input.sopSummary.rule_id?.trim() ||
      input.investigation.rule_id?.trim() ||
      input.prepared.rule_id;
    if (!ruleId) throw new Error("SOP 汇总结果为 ready，但缺少 rule_id");
    sop = await input.dependencies.publishSop({
      config: input.execution.config,
      record: input.execution.record,
      workspaceCwd: input.execution.workspace.cwd,
      ruleId,
      markdownFile: input.paths.sopSummaryMarkdown,
      auditFile: input.paths.publishSopAudit,
      commandEnvironment: input.execution.commandEnvironment,
    });
  } else {
    sop = {
      success: true,
      sop_writeback_status: "skipped",
      sop_writeback_reason: input.sopSummary.summary,
    };
    await writeBambooAgentJsonAtomic(input.paths.publishSopAudit, sop);
  }
  if (!sop.success || sop.sop_writeback_status === "failed") {
    throw new Error(`Bamboo SOP 发布失败：${sop.sop_writeback_reason ?? "runner 未返回成功终态"}`);
  }
  return { document, sop };
}

async function writeFinalModelResult(input: {
  paths: BambooAgentArtifactPaths;
  investigation: BambooInvestigationResult;
  publication: BambooPublishedArtifacts;
}): Promise<void> {
  const status = input.investigation.status;
  if (status === "not_support") {
    throw new Error("非离线 Hive 规则应在认领阶段标记 not_support，不应启动排查 Agent");
  }
  await writeBambooAgentJsonAtomic(input.paths.investigationResult, {
    ...input.investigation,
    success: status === "succeeded",
    status,
    summary: input.investigation.summary,
    ai_summary: input.investigation.summary,
    feishu_doc_url: input.publication.document.documentUrl,
    doc_url: input.publication.document.documentUrl,
    ai_result: input.publication.document.documentUrl,
    ...(input.publication.document.documentToken
      ? { doc_token: input.publication.document.documentToken }
      : {}),
    doc_write_status: input.publication.document.writeStatus ?? "updated",
    doc_archive_status: "succeeded",
    doc_archive_reason:
      input.publication.document.archiveReason ?? "已由受控 runner 归档到当前日报 Base Wiki 节点",
    sop_writeback_status: input.publication.sop.sop_writeback_status,
    sop_writeback_reason:
      input.publication.sop.sop_writeback_reason ??
      (input.publication.sop.sop_writeback_status === "succeeded"
        ? "规则 SOP 已由受控 runner 写回"
        : "本次没有可复用 SOP 更新"),
    ...(input.publication.sop.sop_doc_url
      ? {
          sop_doc_url: input.publication.sop.sop_doc_url,
          sop_doc_archive_status: "succeeded",
        }
      : {}),
    writeback_owner: "parent_orchestrator",
  });
}

function closeWarning(close: BambooCloseReadyResult): string | undefined {
  const notificationFailures = close.close_results.filter(
    (result) => result.notification_close.success === false,
  );
  if (notificationFailures.length === 0) return undefined;
  return `业务排查已关闭，但通知回写部分失败：${JSON.stringify(
    notificationFailures.map((result) => result.notification_close),
  )}`;
}

async function runFinalDrain(input: {
  execution: AlertTroubleshooterRecordExecutionInput;
  dependencies: BambooAgentOrchestratorDependencies;
  paths: BambooAgentArtifactPaths;
  close: BambooCloseReadyResult;
}): Promise<{
  warning?: string;
  report?: ReturnType<typeof buildBambooTaskRunReport>;
}> {
  try {
    const dateKeys = bambooDateKeys(input.execution.config.dateLookbackDays);
    const summary = await input.dependencies.buildRunSummary({
      workspaceCwd: input.execution.workspace.cwd,
      scanDirectoryUrl: input.execution.config.attributionRecordRoot,
      resultDirectory: input.paths.runDirectory,
      workItemsFile: input.paths.workItems,
      auditFile: input.paths.autoDrainAudit,
      dateKeys,
      commandEnvironment: input.execution.commandEnvironment,
    });
    const strictDrain = await input.dependencies.validateFinalDrain({
      workspaceCwd: input.execution.workspace.cwd,
      scanDirectoryUrl: input.execution.config.attributionRecordRoot,
      resultDirectory: input.paths.runDirectory,
      workItemsFile: input.paths.workItems,
      auditFile: input.paths.runSummary,
      dateKeys,
      commandEnvironment: input.execution.commandEnvironment,
    });
    const report = await input.dependencies.renderRunReport({
      workspaceCwd: input.execution.workspace.cwd,
      resultDirectory: input.paths.runDirectory,
      runSummaryFile: input.paths.runSummary,
      auditFile: input.paths.runReport,
      commandEnvironment: input.execution.commandEnvironment,
    });
    const ready =
      summary.ready_to_report_complete === true &&
      summary.final_drain?.ready_to_report_complete === true &&
      strictDrain.ready_to_report_complete === true &&
      strictDrain.final_drain?.ready_to_report_complete === true &&
      report.ready_to_report_complete;
    return {
      ...(ready
        ? {}
        : { warning: `最终 drain 尚未清零：${report.ready_to_report_complete_reason}` }),
      report: buildBambooTaskRunReport({
        summary,
        strictDrain,
        report,
        close: input.close,
      }),
    };
  } catch (error) {
    return {
      warning: `业务排查已关闭，但最终 drain/report 生成失败：${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

async function runReviewedBambooInvestigation(input: {
  execution: AlertTroubleshooterRecordExecutionInput;
  dependencies: BambooAgentOrchestratorDependencies;
  paths: BambooAgentArtifactPaths;
  resultId: string;
  prepared: BambooPreparedAgentData;
}): Promise<{
  investigation: Awaited<ReturnType<typeof runInvestigationStage>>;
  publication: BambooPublishedArtifacts;
}> {
  let investigation = await runInvestigationStage(input);
  let publication!: BambooPublishedArtifacts;
  for (let reviewRound = 1; ; reviewRound += 1) {
    const sopSummary = await runSopSummaryStage({
      execution: input.execution,
      paths: input.paths,
      resultId: input.resultId,
      prepared: input.prepared,
      round: reviewRound,
    });
    assertLocalArtifacts({
      resultId: input.resultId,
      investigation: investigation.result,
      reportMarkdown: investigation.reportMarkdown,
      sopSummary: sopSummary.result,
      sopMarkdown: sopSummary.markdown,
    });
    publication = await publishAgentArtifacts({
      execution: input.execution,
      dependencies: input.dependencies,
      paths: input.paths,
      investigation: investigation.result,
      sopSummary: sopSummary.result,
      prepared: input.prepared,
    });
    await writeFinalModelResult({
      paths: input.paths,
      investigation: investigation.result,
      publication,
    });
    const modelValidation = await input.dependencies.validateModelResult({
      workspaceCwd: input.execution.workspace.cwd,
      resultFile: input.paths.investigationResult,
      workItemFile: input.paths.workItem,
      markdownFile: input.paths.investigationReport,
      auditFile: input.paths.modelValidationAudit,
      commandEnvironment: input.execution.commandEnvironment,
    });
    const review = await reviewBambooAgentArtifacts({
      execution: input.execution,
      paths: input.paths,
      resultId: input.resultId,
      validation: modelValidation,
      round: reviewRound,
    });
    if (review.passed) return { investigation, publication };
    if (reviewRound > MAX_REVIEW_REWORKS) {
      throw new AlertTroubleshooterPendingError(
        `Bamboo 排查审核经过 ${MAX_REVIEW_REWORKS} 次返工后仍未通过：${
          review.blockers.join("；") || review.reviewSummary
        }${review.requiredReworkPrompt ? `。返工要求：${review.requiredReworkPrompt}` : ""}`,
        "review_rework_exhausted",
      );
    }
    await input.execution.continueAgent(investigation.agentId, {
      stage: "investigation_rework",
      prompt: buildBambooInvestigationReworkPrompt({
        resultId: input.resultId,
        review,
        paths: input.paths,
      }),
      outputSchema: STAGE_OUTPUT_SCHEMA,
    });
    investigation = {
      agentId: investigation.agentId,
      result: await readBambooInvestigationResult(input.paths.investigationResult),
      reportMarkdown: await readRequiredBambooMarkdown(
        input.paths.investigationReport,
        "返工排查报告",
      ),
    };
    await readRequiredBambooMarkdown(input.paths.ruleSopDraft, "返工规则 SOP 草稿");
  }
}

export async function executeBambooAgentPipeline(
  input: AlertTroubleshooterRecordExecutionInput,
  dependencies: BambooAgentOrchestratorDependencies = defaultBambooAgentOrchestratorDependencies,
): Promise<AlertTroubleshooterRecordExecutionResult> {
  const resultId = input.record.resultId?.trim();
  if (!resultId) throw new Error("Bamboo 排查记录缺少 result_id");
  const paths = bambooAgentArtifactPaths({
    workspaceCwd: input.workspace.cwd,
    resultId,
    queueItemId: input.item.id,
    attempt: input.item.attempts,
  });
  await input.acceptOriginalResources?.({
    workspaceId: input.workspace.workspaceId,
    workspaceCwd: input.workspace.cwd,
    resultDirectory: paths.runDirectory,
    workItemsFile: paths.workItems,
    originalArtifactAttempt: input.item.attempts,
    ...(input.closeContext ? { recordWorkflowRefs: input.closeContext } : {}),
  });
  const pipeline = await preparePipelineArtifacts({
    execution: input,
    dependencies,
    paths,
    resultId,
  });
  const support = classifyBambooPreparedRuleSupport(pipeline.prepared);
  if (!support.supported) {
    return {
      agentId: "",
      completion: {
        status: "not_support",
        summary: support.summary,
      },
    };
  }
  const { investigation, publication } = await runReviewedBambooInvestigation({
    execution: pipeline.execution,
    dependencies,
    paths,
    resultId,
    prepared: pipeline.prepared,
  });
  const directoryValidation = await dependencies.validateResultDirectory({
    workspaceCwd: pipeline.execution.workspace.cwd,
    resultDirectory: paths.runDirectory,
    workItemsFile: paths.workItems,
    auditFile: paths.resultDirectoryValidationAudit,
    commandEnvironment: pipeline.execution.commandEnvironment,
  });
  const readiness = directoryValidation.per_result_close_readiness.find(
    (item) => item.result_id === resultId,
  );
  if (
    !directoryValidation.success ||
    directoryValidation.close_ready !== 1 ||
    !readiness?.ready_for_close
  ) {
    throw new AlertTroubleshooterPendingError(
      `Bamboo 结果目录未通过 close 门禁：${
        readiness?.blockers.join("；") || "runner validate-result-dir 返回未就绪"
      }`,
      "close_readiness_blocked",
    );
  }
  const close = await dependencies.closeReadyWorkItem({
    workspaceCwd: pipeline.execution.workspace.cwd,
    resultDirectory: paths.runDirectory,
    workItemsFile: paths.workItems,
    auditFile: paths.closeReadyAudit,
    commandEnvironment: pipeline.execution.commandEnvironment,
  });
  const businessCloseSucceeded =
    close.ready_count === 1 &&
    close.skipped_count === 0 &&
    close.close_results.length === 1 &&
    close.close_results[0]?.business_close.success === true;
  if (!businessCloseSucceeded) {
    throw new Error(`Bamboo runner close 未完成业务闭环：${JSON.stringify(close)}`);
  }
  const finalDrain = await runFinalDrain({
    execution: pipeline.execution,
    dependencies,
    paths,
    close,
  });
  const warnings = [closeWarning(close), finalDrain.warning]
    .filter((warning): warning is string => Boolean(warning))
    .join("；");

  return {
    agentId: investigation.agentId,
    completion: {
      status: investigation.result.status,
      summary: investigation.result.summary,
      documentUrl: publication.document.documentUrl,
    },
    persistenceHandled: true,
    ...(warnings ? { completionWarning: warnings } : {}),
    ...(finalDrain.report ? { report: finalDrain.report } : {}),
  };
}
