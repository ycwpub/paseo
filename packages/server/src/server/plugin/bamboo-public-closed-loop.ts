import { execFile } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AlertTroubleshooterConfig,
  AlertTroubleshooterRunReport,
} from "@getpaseo/protocol/messages";
import { createExternalProcessEnv } from "../paseo-env.js";
import { createStringCommandShellEnv } from "../../utils/string-command-shell.js";
import type {
  AlertTroubleshooterRecordExecutionInput,
  AlertTroubleshooterRecordExecutionResult,
} from "./alert-troubleshooter-agent-execution.js";
import { AlertTroubleshooterPendingError } from "./alert-troubleshooter-failure-policy.js";
import { BambooClosedLoopAuditPendingError } from "./bamboo-failure-taxonomy.js";
import {
  resolveCompatibleBambooRunnerPath,
  resolvePublicBambooCliExecutable,
} from "./bamboo-runner-contract.js";
import { BAMBOO_TASK_MEMORY_CHECK_PROMPT } from "./bamboo-task-memory-check.js";
import { bambooDateKeys } from "./bamboo-date-range.js";
import { BAMBOO_UNRELATED_CREDENTIAL_ENV_KEYS } from "./bamboo-bot-credential-resolver.js";

export interface BambooPublicWorkflow {
  mode: "single" | "batch";
  cwd?: string;
  resultDirectory: string;
  workItemsFile?: string;
  prepareFile?: string;
  legacyRecovery?: boolean;
  scanOutputFile?: string;
  scanWindow?: { start: string; end: string };
  dateKeys?: string[];
  scanInputs?: {
    groupIds: string[];
    scanDirUrl: string;
    troubleshootingSopDoc: string;
  };
}

export interface BambooGroupScanArgsInput {
  config: AlertTroubleshooterConfig;
  window: { start: Date; end: Date };
  resultDirectory: string;
  dateKeys?: string[];
}

export interface BambooPublicCommandOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
}

const execFileAsync = promisify(execFile);

function originalDateKeys(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length) {
    throw new Error("Bamboo dateKeys must be a nonempty list of unique YYYYMMDD dates");
  }
  for (const date of value) {
    if (typeof date !== "string" || !/^\d{8}$/u.test(date)) {
      throw new Error("Bamboo dateKeys must contain YYYYMMDD dates");
    }
    const parsed = new Date(
      `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T00:00:00Z`,
    );
    if (
      !Number.isFinite(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10).replaceAll("-", "") !== date
    ) {
      throw new Error("Bamboo dateKeys contains an invalid calendar date");
    }
  }
  return [...value] as string[];
}

export function buildBambooGroupScanArgs(input: BambooGroupScanArgsInput): string[] {
  const duration = input.window.end.getTime() - input.window.start.getTime();
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error("Bamboo scan window must have finite start/end and a positive duration");
  }
  if (!input.config.chats.length || !input.resultDirectory.trim()) {
    throw new Error("Bamboo group scan requires configured groups and a stable result directory");
  }
  return [
    "bamboo",
    "groups-scan-and-troubleshoot",
    "--group-id",
    input.config.chats.map((chat) => chat.chatId).join(","),
    "--scan-dir-url",
    input.config.attributionRecordRoot,
    "--troubleshooting-sop-doc",
    input.config.troubleshootingSopDoc,
    "--scan-minutes",
    String(duration / 60_000),
    "--end-time",
    input.window.end.toISOString(),
    "--result-dir",
    input.resultDirectory,
    ...originalDateKeys(
      input.dateKeys ?? bambooDateKeys(input.config.dateLookbackDays, input.window.end),
    ).flatMap((date) => ["--date-key", date]),
  ];
}

export function originalBambooBatchConfig(
  workflow: BambooPublicWorkflow,
  config: AlertTroubleshooterConfig,
): AlertTroubleshooterConfig {
  const inputs = workflow.scanInputs;
  if (
    !inputs ||
    !Array.isArray(inputs.groupIds) ||
    inputs.groupIds.some((id) => !text(id)) ||
    !text(inputs.scanDirUrl) ||
    typeof inputs.troubleshootingSopDoc !== "string"
  ) {
    pending("Missing or invalid original paseoWorkflow.scanInputs; do not guess batch scope");
  }
  return {
    ...config,
    chats: inputs.groupIds.map((chatId) => ({ chatId })),
    attributionRecordRoot: inputs.scanDirUrl,
    troubleshootingSopDoc: inputs.troubleshootingSopDoc,
  };
}

export function buildOriginalBambooGroupScanArgs(
  workflow: BambooPublicWorkflow,
  config: AlertTroubleshooterConfig,
  resultDirectory = workflow.resultDirectory,
): string[] {
  const window = workflow.scanWindow;
  if (!window || !text(window.start) || !text(window.end)) {
    pending(
      "Original public group scan has no checkpoint or plan; persisted scanWindow is required",
    );
  }
  try {
    return buildBambooGroupScanArgs({
      config: originalBambooBatchConfig(workflow, config),
      window: { start: new Date(window.start), end: new Date(window.end) },
      resultDirectory,
      dateKeys: originalDateKeys(workflow.dateKeys),
    });
  } catch (error) {
    if (error instanceof AlertTroubleshooterPendingError) throw error;
    pending("Invalid persisted original public group scan inputs", error);
  }
}

function originalScopeContext(
  workflow: BambooPublicWorkflow,
  config: AlertTroubleshooterConfig,
): { config: AlertTroubleshooterConfig; prompt: string } {
  if (workflow.mode === "batch" && workflow.scanInputs === undefined) {
    // Legacy local requests are target-bound by the store; recover SOP/groups from real artifacts.
    return {
      config,
      prompt:
        "Recover original groups, directory and SOP only from the real original plan/checkpoint and work items. Never substitute current configuration.",
    };
  }
  const scopeConfig =
    workflow.mode === "batch" ? originalBambooBatchConfig(workflow, config) : config;
  return {
    config: scopeConfig,
    prompt: `scan_dir_url: ${scopeConfig.attributionRecordRoot}\ntroubleshooting_sop_doc: ${scopeConfig.troubleshootingSopDoc}`,
  };
}

function bambooExecutionEnvironment(overrides: NodeJS.ProcessEnv = {}) {
  const env = createExternalProcessEnv(
    createStringCommandShellEnv(createExternalProcessEnv(process.env, overrides)),
  );
  if (env.PASEO_BAMBOO_BYTEDCLI_PROFILE) {
    // Blank overrides survive downstream Agent environment merges; bytedcli treats them as unset.
    for (const key of BAMBOO_UNRELATED_CREDENTIAL_ENV_KEYS) env[key] = "";
  }
  return env;
}

export async function runPublicBambooCommand(
  args: readonly string[],
  options: BambooPublicCommandOptions,
): Promise<string> {
  const env = bambooExecutionEnvironment(options.env);
  const executable = await resolvePublicBambooCliExecutable({ env });
  env.PATH = [path.dirname(executable), env.PATH].filter(Boolean).join(path.delimiter);
  const { stdout } = await execFileAsync(executable, [...args], {
    cwd: options.cwd,
    env,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return stdout;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function pending(message: string, cause?: unknown): never {
  throw new AlertTroubleshooterPendingError(
    message,
    "public_closed_loop_audit_blocked",
    cause === undefined ? undefined : { cause },
  );
}

function workflowFor(input: AlertTroubleshooterRecordExecutionInput): BambooPublicWorkflow {
  const workflow = object(input.record.extra?.paseoWorkflow);
  if (
    !workflow ||
    (workflow.mode !== "single" && workflow.mode !== "batch") ||
    !text(workflow.resultDirectory) ||
    ["cwd", "scanOutputFile", "workItemsFile", "prepareFile"].some(
      (field) => workflow[field] !== undefined && !text(workflow[field]),
    ) ||
    (workflow.legacyRecovery !== undefined && typeof workflow.legacyRecovery !== "boolean") ||
    (workflow.legacyRecovery === true &&
      (workflow.mode !== "single" || !text(workflow.workItemsFile) || !text(workflow.prepareFile)))
  ) {
    pending("Missing or invalid persisted record.extra.paseoWorkflow; do not prepare a new claim");
  }
  let dateKeys: string[] | undefined;
  if (workflow.mode === "batch" || workflow.dateKeys !== undefined) {
    try {
      dateKeys = originalDateKeys(workflow.dateKeys);
    } catch (error) {
      pending(
        "Missing or invalid original paseoWorkflow.dateKeys; do not guess prepare/drain dates",
        error,
      );
    }
  }
  return { ...workflow, ...(dateKeys ? { dateKeys } : {}) } as unknown as BambooPublicWorkflow;
}

async function readOptionalAudit(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const audit = object(JSON.parse(await readFile(file, "utf8")));
    if (!audit) pending(`Bamboo audit is not a JSON object: ${file}`);
    return audit;
  } catch (error) {
    if (object(error)?.code === "ENOENT") return undefined;
    if (error instanceof AlertTroubleshooterPendingError) throw error;
    pending(`Missing or unreadable Bamboo physical audit: ${file}`, error);
  }
}

async function readAudit(file: string): Promise<Record<string, unknown>> {
  const audit = await readOptionalAudit(file);
  if (!audit) pending(`Missing or unreadable Bamboo physical audit: ${file}`);
  return audit;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function singleResultId(input: AlertTroubleshooterRecordExecutionInput): string {
  const id = text(input.record.resultId);
  let urlId = "";
  if (input.record.bambooUrl) {
    try {
      urlId = new URL(input.record.bambooUrl).searchParams.get("id") ?? "";
    } catch {
      pending("Invalid Bamboo result URL");
    }
  }
  if (id && urlId && id !== urlId) pending("Bamboo result_id and bamboo_url scope mismatch");
  const resultId = id || urlId;
  if (!/^[1-9]\d*$/u.test(resultId))
    pending("Single Bamboo workflow requires a positive result_id");
  return resultId;
}

async function singleScopeInstructions(input: {
  record: AlertTroubleshooterRecordExecutionInput["record"];
  resultId: string;
  resultDirectory: string;
  workItemsFile: string;
  prepareFile?: string;
}): Promise<{ prompt: string; reuseOriginal: boolean }> {
  const artifacts: string[] = [];
  for (const file of [
    input.prepareFile ?? path.join(input.resultDirectory, "prepare.json"),
    input.workItemsFile,
    path.join(input.resultDirectory, "work-items.json"),
    path.join(input.resultDirectory, "auto-orchestrator-state.json"),
  ]) {
    try {
      await stat(file);
      artifacts.push(file);
    } catch (error) {
      if (object(error)?.code !== "ENOENT") {
        pending(
          `Cannot determine original single claim artifacts: ${file}; do not reprepare`,
          error,
        );
      }
    }
  }
  return {
    prompt: [
      `Only result_id=${input.resultId}; bamboo_url=${input.record.bambooUrl ?? ""}; original message_id=${input.record.messageId ?? ""}. Never group scan or directory drain.`,
      artifacts.length
        ? `Original single claim artifacts exist: ${artifacts.join(", ")}. Do not run prepare-single-alert, reprepare or claim again. Resume the original workflow even when the old parent task or Agent ID is absent; a replacement parent only consumes original prepare/work items and runner recovery actions.`
        : "Use prepare-single-alert for new requests only and only verify-single-alert for this scope.",
    ].join("\n"),
    reuseOriginal: artifacts.length > 0,
  };
}

async function batchScopeInstructions(input: {
  workflow: BambooPublicWorkflow;
  config: AlertTroubleshooterConfig;
  resultDirectory: string;
  scanOutputFile?: string;
  executable: string;
}): Promise<{ prompt: string; reuseOriginal: boolean }> {
  const checkpointFile = path.join(input.resultDirectory, "auto-orchestrator-state.json");
  const checkpoint = await readOptionalAudit(checkpointFile);
  if (!input.scanOutputFile) {
    if (!checkpoint) originalBambooBatchConfig(input.workflow, input.config);
    return checkpoint
      ? {
          prompt: `Original directory checkpoint: ${checkpointFile}. Consume resume-auto-orchestration. Do not run groups-scan-and-troubleshoot or reprepare the original claim.`,
          reuseOriginal: true,
        }
      : {
          prompt:
            "Directory polling only: follow the batch guide's prepare-auto-troubleshoot preflight and preparation against the configured directory. Do not run groups-scan-and-troubleshoot.",
          reuseOriginal: false,
        };
  }
  const plan = await readOptionalAudit(input.scanOutputFile);
  if (plan && plan.host_error === undefined) {
    return {
      prompt: `Read the real original public scan plan: ${input.scanOutputFile}. Consume its prepare_file, dispatch_plan, original workItems and artifact references. Do not run groups-scan-and-troubleshoot again, rebuild work items or claim already claimed records.`,
      reuseOriginal: true,
    };
  }
  if (checkpoint) {
    return {
      prompt: `Original scan output ${input.scanOutputFile} is missing or contains host_error. Recover the original checkpoint ${checkpointFile} with resume-auto-orchestration, actual review mode/isolation and host receipts. Do not run groups-scan-and-troubleshoot or prepare/claim again.`,
      reuseOriginal: true,
    };
  }
  const args = buildOriginalBambooGroupScanArgs(
    input.workflow,
    input.config,
    input.resultDirectory,
  );
  return {
    prompt: `Original scan output ${input.scanOutputFile} is missing or contains host_error and no checkpoint exists. Recheck ${checkpointFile} immediately before execution; if it appears consume resume-auto-orchestration instead. Run the original public group scan once with the exact persisted inputs: ${[input.executable, ...args].map(shellQuote).join(" ")}. Capture its original stdout to ${shellQuote(input.scanOutputFile)} and consume the real plan and work items. Never invent work items or manually prepare/claim first; uncertain side effects require original checkpoint/readback recovery, not blind retries.`,
    reuseOriginal: false,
  };
}

function auditReasons(audit: Record<string, unknown>): string {
  return [
    text(audit.ready_to_report_complete_reason),
    text(audit.reason),
    text(audit.next_action),
    Array.isArray(audit.blockers) ? JSON.stringify(audit.blockers) : "",
    object(audit.notification_close)?.success === false
      ? `notification_close=${JSON.stringify(audit.notification_close)}`
      : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function assertReady(audit: Record<string, unknown>, file: string): void {
  if (
    audit.ready_to_report_complete !== true ||
    object(audit.business_close)?.success === false ||
    object(audit.notification_close)?.success === false ||
    (Array.isArray(audit.blockers) && audit.blockers.length > 0)
  ) {
    throw new BambooClosedLoopAuditPendingError(
      `Bamboo closed-loop audit not ready: ${file}; ${auditReasons(audit) || "no ready signal"}`,
      audit,
    );
  }
}

async function assertDirectoryScope(
  audit: Record<string, unknown>,
  directory: string,
  file: string,
): Promise<void> {
  if (audit.result_dir === undefined) return;
  if (!text(audit.result_dir)) pending(`Bamboo result directory scope mismatch: ${file}`);
  try {
    if (
      (await realpath(path.resolve(directory, text(audit.result_dir)))) !==
      (await realpath(directory))
    ) {
      pending(`Bamboo result directory scope mismatch: ${file}`);
    }
  } catch (error) {
    if (error instanceof AlertTroubleshooterPendingError) throw error;
    pending(`Bamboo result directory scope mismatch: ${file}`, error);
  }
}

function taskReport(
  audit: Record<string, unknown>,
  auditFile: string,
): AlertTroubleshooterRunReport {
  return {
    readyToReportComplete: true,
    reason:
      text(audit.ready_to_report_complete_reason) ||
      text(audit.completion_message) ||
      text(audit.summary) ||
      "Physical Bamboo closed-loop verification is ready",
    ...(audit.metrics === undefined ? {} : { metrics: audit.metrics }),
    ...(audit.artifact_consistency === undefined
      ? {}
      : { artifactConsistency: audit.artifact_consistency }),
    ...(audit.cleanup_plan === undefined ? {} : { cleanupPlan: audit.cleanup_plan }),
    ...(object(audit.scan)?.groups === undefined ? {} : { scanGroups: object(audit.scan)?.groups }),
    ...(audit.daily_bases === undefined ? {} : { dailyBases: audit.daily_bases }),
    ...(audit.business_close === undefined ? {} : { businessClose: audit.business_close }),
    ...(audit.notification_close === undefined
      ? {}
      : { notificationClose: audit.notification_close }),
    auditFiles: audit.audit_files ?? audit.audit_paths ?? { final: auditFile },
    publicClosedLoop: audit,
  };
}

async function completionFromArtifacts(input: {
  workflow: BambooPublicWorkflow;
  resultId: string;
  resultDirectory: string;
  agentId: string;
  audit: Record<string, unknown>;
  summary?: Record<string, unknown>;
}): Promise<AlertTroubleshooterRecordExecutionResult> {
  const auditFile = path.join(
    input.resultDirectory,
    input.workflow.mode === "single" ? "single-summary.json" : "run-report.json",
  );
  const audit = input.audit;
  assertReady(audit, auditFile);
  await assertDirectoryScope(audit, input.resultDirectory, auditFile);
  if (input.workflow.mode === "single") {
    if (String(audit.result_id) !== input.resultId) {
      pending(`Bamboo single-summary result_id scope mismatch: ${auditFile}`);
    }
    if (audit.status !== "succeeded")
      pending(`Single target status is not succeeded: ${auditFile}`);
  } else {
    // render-run-report omits final_drain; verify the original physical summary as well.
    const summaryFile = path.join(input.resultDirectory, "run-summary.json");
    const summary = input.summary;
    if (!summary) pending(`Missing host Bamboo final-drain audit: ${summaryFile}`);
    assertReady(summary, summaryFile);
    await assertDirectoryScope(summary, input.resultDirectory, summaryFile);
    if (object(summary.final_drain)?.ready_to_report_complete !== true) {
      throw new BambooClosedLoopAuditPendingError(
        `Bamboo final-drain not ready: ${summaryFile}; ${auditReasons(summary)}`,
        summary,
      );
    }
  }
  return {
    agentId: input.agentId,
    completion: {
      status: "succeeded",
      summary:
        text(audit.completion_message) ||
        text(audit.summary) ||
        text(audit.ready_to_report_complete_reason) ||
        "Bamboo directory closed-loop verification is ready",
      ...(text(audit.ai_result) ? { documentUrl: text(audit.ai_result) } : {}),
    },
    persistenceHandled: true,
    report: taskReport(audit, auditFile),
  };
}

async function runHostVerification(
  runner: string,
  args: string[],
  options: BambooPublicCommandOptions,
  outputFile: string,
): Promise<Record<string, unknown>> {
  try {
    const previous = await stat(outputFile, { bigint: true }).catch((error: unknown) => {
      if (object(error)?.code === "ENOENT") return undefined;
      throw error;
    });
    // Use PATH's standalone Node, not the daemon's potentially Electron execPath.
    await execFileAsync("node", [runner, ...args], {
      cwd: options.cwd,
      env: options.env,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    const current = await stat(outputFile, { bigint: true });
    // Keep prior summary metadata available to the runner, but never accept a stale output.
    if (
      previous &&
      current.ino === previous.ino &&
      current.mtimeNs === previous.mtimeNs &&
      current.ctimeNs === previous.ctimeNs
    ) {
      throw new Error("Installed runner did not refresh its physical verification output");
    }
    return await readAudit(outputFile);
  } catch (error) {
    pending(`Bamboo host verification failed: ${args[0]}; ${outputFile}`, error);
  }
}

async function requireOriginalArtifacts(files: readonly string[]): Promise<void> {
  for (const file of files) {
    try {
      const value: unknown = JSON.parse(await readFile(file, "utf8"));
      if (!object(value) && !Array.isArray(value))
        throw new Error("Expected original JSON artifact");
    } catch (error) {
      pending(
        `Bamboo host verification failed: missing or invalid original artifact ${file}; no upstream recheck executed`,
        error,
      );
    }
  }
}

async function assertLegacySingleArtifacts(
  prepareFile: string,
  workItemsFile: string,
  record: AlertTroubleshooterRecordExecutionInput["record"],
): Promise<void> {
  try {
    const prepared = await readAudit(prepareFile);
    const workItems: unknown = JSON.parse(await readFile(workItemsFile, "utf8"));
    if (
      prepared.result_id !== record.resultId ||
      !Array.isArray(workItems) ||
      workItems.length !== 1 ||
      object(workItems[0])?.result_id !== record.resultId ||
      object(workItems[0])?.record_id !== record.recordId
    )
      pending("Legacy Bamboo original prepare/work items scope mismatch; do not reprepare");
  } catch (error) {
    if (error instanceof AlertTroubleshooterPendingError) throw error;
    pending("Missing or invalid legacy Bamboo original work items; do not reprepare", error);
  }
}

export async function executeBambooPublicClosedLoop(
  input: AlertTroubleshooterRecordExecutionInput,
): Promise<AlertTroubleshooterRecordExecutionResult> {
  const workflow = workflowFor(input);
  const cwd = workflow.cwd ?? input.workspace.cwd;
  const resultDirectory = path.resolve(cwd, workflow.resultDirectory);
  const resultId = workflow.mode === "single" ? singleResultId(input) : "";
  const workItemsFile = workflow.workItemsFile
    ? path.resolve(cwd, workflow.workItemsFile)
    : path.join(
        resultDirectory,
        workflow.mode === "single" ? `work-items-${resultId}.json` : "work-items.json",
      );
  const prepareFile = workflow.prepareFile ? path.resolve(cwd, workflow.prepareFile) : undefined;
  if (workflow.legacyRecovery) {
    await assertLegacySingleArtifacts(prepareFile!, workItemsFile, input.record);
  }
  const env = bambooExecutionEnvironment(input.commandEnvironment);
  const executable = await resolvePublicBambooCliExecutable({ env });
  env.PATH = [path.dirname(executable), env.PATH].filter(Boolean).join(path.delimiter);
  const runner = await resolveCompatibleBambooRunnerPath({ env });
  const guideName =
    workflow.mode === "single" ? "alarm-troubleshoot-closed" : "alarms-troubleshoot-closed";
  const guide = await runPublicBambooCommand(["bamboo", "guide", guideName], { cwd, env });
  if (!guide.trim()) pending(`Installed Bamboo guide is empty: ${guideName}`);
  const installedGuide = guide.replaceAll(
    "scripts/bamboo/bamboo-alert-runner.mjs",
    shellQuote(runner),
  );
  const scanOutputFile = workflow.scanOutputFile
    ? path.resolve(cwd, workflow.scanOutputFile)
    : undefined;
  const scope =
    workflow.mode === "single"
      ? await singleScopeInstructions({
          record: input.record,
          resultId,
          resultDirectory,
          workItemsFile,
          prepareFile,
        })
      : await batchScopeInstructions({
          workflow,
          config: input.config,
          resultDirectory,
          scanOutputFile,
          executable,
        });
  const scopeContext = originalScopeContext(workflow, input.config);
  const prompt = [
    input.prompt,
    `You are the Bamboo closed-loop parent orchestrator. Consume installed bamboo guide ${guideName}.`,
    BAMBOO_TASK_MEMORY_CHECK_PROMPT,
    `Original project command cwd: ${cwd}\nOriginal task workspace: ${input.workspace.cwd}\nStable original result directory: ${resultDirectory}\nOriginal work-items path (runner creates this; never handbuild it): ${workItemsFile}`,
    scopeContext.prompt,
    scope.prompt,
    workflow.mode === "batch"
      ? `Original directory dateKeys: ${JSON.stringify(workflow.dateKeys)}. Every prepare and drain command MUST use exactly these repeated arguments: ${workflow
          .dateKeys!.flatMap((date) => ["--date-key", date])
          .map(shellQuote)
          .join(" ")}. Never substitute the current date or the guide's default dates.`
      : "Single verification remains scoped to this original result_id and work item.",
    input.item.agentId || scope.reuseOriginal
      ? `Resume the original workflow and claim, using the existing parent when available. Consume ${shellQuote(runner)} resume-auto-orchestration with --result-dir ${shellQuote(resultDirectory)} and --work-items-file ${shellQuote(workItemsFile)}, actual --review-mode and --readonly-isolation, and a real --review-fallback-reason for downgrade. Follow its unique next_action and original artifact references. Do not reprepare, re-claim, rescan or blindly replay publish/close/notifications. Single resumes only verify this result, never directory drain.`
      : "For a new request only, follow the scope entry above; retain the runner's exact original prepare/work items for recovery.",
    "Execute the guide's shared parent stages, not a custom Paseo business stage loop. Query real host lifecycle and reviewer delivery receipts. Prefer actually created fresh-context investigators and reviewers; absent tool isolation use instruction_only with its real reason. Only actual creation failures or missing creation APIs permit inherited_context/same_session downgrade with reason. Never fabricate tool_enforced isolation, reviewer IDs, receipts or review success.",
    `Persist the final physical ${workflow.mode === "single" ? "single-summary.json" : "run-summary.json and run-report.json"} in ${resultDirectory}. Assistant lastMessage, workItems=[], close success or URL existence alone cannot complete this task.`,
    `Original alert message:\n${input.record.messageText}`,
    `Original enhancement skills: ${JSON.stringify(input.config.troubleshootingSkills)}\nOriginal reference documents: ${JSON.stringify(input.config.referenceFeishuDocs)}`,
    "Installed guide (all runner paths below refer to the installed package; keep commands at original project cwd):",
    installedGuide,
  ].join("\n\n");
  const agent = input.item.agentId
    ? await input.continueAgent(input.item.agentId, { stage: "parent_orchestration", prompt, env })
    : await input.launchAgent({
        stage: "parent_orchestration",
        title:
          workflow.mode === "single"
            ? `Bamboo closed loop · ${resultId}`
            : "Bamboo batch closed loop",
        prompt,
        cwd,
        env,
        labels: { bambooAgentRole: "parent_orchestration", bambooWorkflowMode: workflow.mode },
        notifyOnFinish: false,
        onAgentAccepted: async (agentId) => {
          await input.acceptOriginalResources?.({ workflowAgentId: agentId });
        },
      });
  const commandOptions = { cwd, env };
  const scopeArgs = ["--work-items-file", workItemsFile, "--result-dir", resultDirectory];
  await requireOriginalArtifacts([
    workItemsFile,
    ...(workflow.mode === "single"
      ? [
          path.join(resultDirectory, `${resultId}.json`),
          path.join(resultDirectory, `${resultId}.review.json`),
          path.join(resultDirectory, `close-${resultId}.json`),
        ]
      : []),
  ]);
  let audit: Record<string, unknown>;
  let summary: Record<string, unknown> | undefined;
  if (workflow.mode === "single") {
    const outputFile = path.join(resultDirectory, "single-summary.json");
    audit = await runHostVerification(
      runner,
      ["verify-single-alert", "--result-id", resultId, ...scopeArgs, "--output-file", outputFile],
      commandOptions,
      outputFile,
    );
  } else {
    const summaryFile = path.join(resultDirectory, "run-summary.json");
    summary = await runHostVerification(
      runner,
      [
        "final-drain-check",
        "--scan-dir-url",
        scopeContext.config.attributionRecordRoot,
        ...workflow.dateKeys!.flatMap((date) => ["--date-key", date]),
        ...scopeArgs,
        "--output-file",
        summaryFile,
      ],
      commandOptions,
      summaryFile,
    );
    const reportFile = path.join(resultDirectory, "run-report.json");
    audit = await runHostVerification(
      runner,
      ["render-run-report", "--run-summary-file", summaryFile, "--output-file", reportFile],
      commandOptions,
      reportFile,
    );
  }
  return await completionFromArtifacts({
    workflow,
    resultId,
    resultDirectory,
    agentId: agent.agentId,
    audit,
    summary,
  });
}
