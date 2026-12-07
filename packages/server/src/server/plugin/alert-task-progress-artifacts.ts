import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  AlertTroubleshooterTaskTriggerSchema,
  type AlertTroubleshooterTask,
} from "@getpaseo/protocol/messages";
import { bambooAgentArtifactPaths } from "./bamboo-agent-artifact-store.js";
import { argosAgentArtifactPaths } from "./argos-agent-artifact-store.js";
import { ReceiptSchema } from "./argos-agent-receipt-schema.js";
import { originalClaimHash } from "./alert-task-progress-contracts.js";
import { bambooReviewFiles, argosReviewFiles } from "./alert-task-review-contracts.js";
import {
  object,
  digest,
  type JsonObject,
  type ProgressPlugin,
} from "./alert-task-progress-values.js";

export {
  object,
  digest,
  publishedWikiUrl,
  type JsonObject,
  type ProgressPlugin,
} from "./alert-task-progress-values.js";
const MAX_BYTES = 1024 * 1024;
const within = (root: string, file: string) =>
  file === root || file.startsWith(`${root}${path.sep}`);
const exactPath = (file: string) => path.isAbsolute(file) && path.normalize(file) === file;

export class OriginalArtifactReader {
  private readonly consumed = new Map<string, string>();
  private readonly changedConsumed = new Set<string>();
  private constructor(
    readonly root: string,
    readonly allowed: Set<string>,
    readonly directory: string,
    private readonly cwd: string,
    private readonly realCwd: string,
    private readonly directories: Map<string, { dev: number; ino: number }>,
  ) {}
  static async create(cwd: string, root: string, files: string[]) {
    if (![cwd, root, ...files].every(exactPath) || !within(cwd, root)) return null;
    try {
      const realCwd = await realpath(cwd);
      const realRoot = await realpath(root);
      if (realRoot !== path.join(realCwd, path.relative(cwd, root))) return null;
      const directories = new Map<string, { dev: number; ino: number }>();
      let directory = realCwd;
      for (const part of [
        "",
        ...path.relative(realCwd, realRoot).split(path.sep).filter(Boolean),
      ]) {
        directory = path.join(directory, part);
        const info = await lstat(directory);
        if (!info.isDirectory() || info.isSymbolicLink()) return null;
        directories.set(directory, { dev: info.dev, ino: info.ino });
      }
      const reader = new OriginalArtifactReader(
        realRoot,
        new Set(files),
        root,
        cwd,
        realCwd,
        directories,
      );
      return (await reader.boundaryStable()) ? reader : null;
    } catch {
      return null;
    }
  }
  private async boundaryStable() {
    if ((await realpath(this.cwd)) !== this.realCwd) return false;
    return this.directoriesStable(this.directories);
  }
  private async directoriesStable(directories: Map<string, { dev: number; ino: number }>) {
    for (const [directory, original] of directories) {
      const current = await lstat(directory);
      if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino)
        return false;
    }
    return true;
  }
  private async parentDirectories(canonical: string) {
    const parents = new Map<string, { dev: number; ino: number }>();
    let directory = path.dirname(canonical);
    while (within(this.root, directory)) {
      const info = await lstat(directory);
      if (!info.isDirectory()) return null;
      parents.set(directory, { dev: info.dev, ino: info.ino });
      if (directory === this.root) break;
      directory = path.dirname(directory);
    }
    return parents;
  }
  async bytes(file: string): Promise<Buffer | null> {
    if (!this.allowed.has(file) || file.endsWith(".tmp")) return null;
    let handle;
    try {
      const canonical = path.join(this.realCwd, path.relative(this.cwd, file));
      if (
        !within(this.root, canonical) ||
        !(await this.boundaryStable()) ||
        (await realpath(file)) !== canonical
      )
        return null;
      const parents = await this.parentDirectories(canonical);
      if (!parents) return null;
      handle = await open(
        canonical,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      const before = await handle.stat();
      if (!before.isFile() || before.size < 1 || before.size > MAX_BYTES) return null;
      const buffer = Buffer.alloc(before.size + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const after = await handle.stat();
      const current = await lstat(canonical);
      if (
        bytesRead !== before.size ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.dev !== current.dev ||
        before.ino !== current.ino ||
        !(await this.boundaryStable()) ||
        (await realpath(file)) !== canonical
      )
        return null;
      if (!(await this.directoriesStable(parents))) return null;
      return buffer.subarray(0, bytesRead);
    } catch {
      return null;
    } finally {
      await handle?.close();
    }
  }
  async json(file: string): Promise<unknown> {
    const bytes = await this.bytes(file);
    if (!bytes) return null;
    const hash = digest(bytes);
    const previous = this.consumed.get(file);
    if (previous !== undefined && previous !== hash) this.changedConsumed.add(file);
    this.consumed.set(file, previous ?? hash);
    try {
      return JSON.parse(bytes.toString("utf8")) as unknown;
    } catch {
      return null;
    }
  }
  async matches(hashes: unknown, required: string[]): Promise<boolean> {
    const entries = Object.entries(object(hashes));
    if (!required.length || required.some((file) => !entries.some(([key]) => key === file)))
      return false;
    for (const [file, hash] of entries) {
      if (!this.allowed.has(file) || typeof hash !== "string" || !/^[a-f0-9]{64}$/u.test(hash))
        return false;
      // Bind parsed evidence as well as the current confined file, including restore-after-read.
      if (
        this.changedConsumed.has(file) ||
        (this.consumed.has(file) && this.consumed.get(file) !== hash)
      )
        return false;
      const bytes = await this.bytes(file);
      if (!bytes || digest(bytes) !== hash) return false;
    }
    return true;
  }
  async matchesRecorded(
    hashes: unknown,
    required: string[],
    captured: Readonly<Record<string, string>> = {},
  ): Promise<boolean> {
    const bound: JsonObject = {};
    for (const [key, hash] of Object.entries(object(hashes))) {
      const file = [...this.allowed].find(
        (allowed) =>
          allowed === key ||
          path.relative(this.directory, allowed).split(path.sep).join("/") === key,
      );
      if (!file || bound[file] !== undefined) return false;
      bound[file] = hash;
    }
    for (const [file, hash] of Object.entries(captured)) {
      if (!this.allowed.has(file) || bound[file] !== hash) return false;
    }
    return this.matches(bound, required);
  }
}

type Original = NonNullable<AlertTroubleshooterTask["originalResources"]>;
type InternalPaths =
  | ReturnType<typeof argosAgentArtifactPaths>
  | ReturnType<typeof bambooAgentArtifactPaths>;
function locationsMatch(original: Original, internal: InternalPaths) {
  const workflow = original.workflow;
  if (workflow)
    return (
      workflow.cwd === original.workspaceCwd &&
      workflow.resultDirectory === original.resultDirectory &&
      workflow.workItemsFile === original.workItemsFile
    );
  return (
    Boolean(original.originalArtifactAttempt) &&
    internal.runDirectory === original.resultDirectory &&
    internal.workItems === original.workItemsFile
  );
}

function progressPaths(
  plugin: ProgressPlugin,
  task: AlertTroubleshooterTask,
  original: Original & { resultDirectory: string; workItemsFile: string },
  internal: InternalPaths,
) {
  const root = original.resultDirectory;
  const relocate = (file: string) => path.join(root, path.relative(internal.runDirectory, file));
  const paths = {
    runInput: relocate(internal.runInput),
    workItems: original.workItemsFile,
    workItem: relocate(internal.workItem),
    result: relocate(internal.investigationResult),
    report: relocate(internal.investigationReport),
    sopDraft: relocate(internal.ruleSopDraft),
    review: relocate(internal.reviewResult),
    reviewInput: relocate(internal.reviewInput),
    prepared: relocate(internal.preparedAudit),
    validation: path.join(root, "validate-result-dir.json"),
    preReviewValidation: path.join(
      root,
      plugin === "argos" ? "validate-before-review.json" : `validate-${task.resultId}.json`,
    ),
    publish: relocate(internal.publishDocumentAudit),
    close: relocate(internal.closeAudit),
    closeReady: path.join(root, "close-ready.json"),
    sop: relocate(
      "publishSopAudit" in internal ? internal.publishSopAudit : internal.publishRuleSopAudit,
    ),
    sopSummary: relocate(internal.sopSummaryResult),
    totalSop: relocate(
      "publishTotalSopAudit" in internal ? internal.publishTotalSopAudit : internal.publishSopAudit,
    ),
    summary: relocate(internal.runSummary),
    runReport: relocate(internal.runReport),
    drain: path.join(root, "auto-troubleshoot-drain.json"),
    receipts: path.join(root, "pipeline-receipts.json"),
    state: path.join(root, "auto-orchestrator-state.json"),
    snapshot: path.join(root, `${task.resultId}.review-snapshot.json`),
    canonicalModelValidation: path.join(root, `${task.resultId}.model-validation.json`),
    canonicalReportValidation: path.join(root, `${task.resultId}.report-validation.json`),
    canonicalSopValidation: path.join(root, `${task.resultId}.sop-validation.json`),
    canonicalPreparedData: path.join(root, `${task.resultId}-prepared-data.json`),
    singleSummary: path.join(root, "single-summary.json"),
    ...(original.workflow?.prepareFile ? { prepare: original.workflow.prepareFile } : {}),
  };
  const knownFiles = Object.values(internal)
    .filter(
      (file): file is string => typeof file === "string" && within(internal.runDirectory, file),
    )
    .map(relocate);
  const reviewFiles = (
    plugin === "bamboo"
      ? bambooReviewFiles(internal as ReturnType<typeof bambooAgentArtifactPaths>)
      : argosReviewFiles(internal as ReturnType<typeof argosAgentArtifactPaths>)
  ).map(relocate);
  return { paths, knownFiles, reviewFiles };
}
type ProgressPaths = ReturnType<typeof progressPaths>["paths"];

function workItemMatches(item: JsonObject, task: AlertTroubleshooterTask, original: Original) {
  const refs = original.recordWorkflowRefs!;
  return (
    item.record_id === task.recordId &&
    item.base_token === refs.baseToken &&
    item.table_id === refs.tableId &&
    item.parent_wiki_token === refs.parentWikiToken &&
    item.target_space_id === refs.targetSpaceId &&
    typeof item.rule_id === "string" &&
    Boolean(item.rule_id)
  );
}

async function publicState(
  reader: OriginalArtifactReader,
  paths: ProgressPaths,
  task: AlertTroubleshooterTask,
  item: JsonObject,
) {
  const workflow = task.originalResources!.workflow!;
  const state = object(await reader.json(paths.state));
  const binding = object(state.claim_binding);
  const claim = object(object(binding.items)[task.resultId!]);
  if (
    state.kind !== "bamboo_alert_auto_orchestrator_state" ||
    state.work_items_file !== paths.workItems ||
    state.workflow_mode !== (workflow.mode === "single" ? "single_alert" : "directory") ||
    (workflow.mode === "single" && state.single_result_id !== task.resultId) ||
    [
      "record_id",
      "base_token",
      "table_id",
      "ai_session_id",
      "processing_started_at",
      "claim_writeback_status",
    ].some((key) => item[key] === undefined || claim[key] !== item[key]) ||
    claim.sha256 !== originalClaimHash(item)
  )
    return null;
  if (
    !paths.prepare ||
    state.prepare_file !== paths.prepare ||
    binding.prepare_file !== paths.prepare ||
    !(await reader.matches({ [paths.prepare]: binding.prepare_sha256 }, [paths.prepare]))
  )
    return null;
  return state;
}

async function internalBinding(
  plugin: ProgressPlugin,
  reader: OriginalArtifactReader,
  paths: ProgressPaths,
  task: AlertTroubleshooterTask,
) {
  const run = object(await reader.json(paths.runInput));
  if (
    run.version !== 1 ||
    run.result_id !== task.resultId ||
    run.queue_item_id !== task.id ||
    run.attempt !== task.originalResources!.originalArtifactAttempt ||
    !AlertTroubleshooterTaskTriggerSchema.safeParse(run.trigger).success ||
    run.writeback_owner !== "parent_orchestrator"
  )
    return null;
  if (plugin !== "argos") return { receipts: null };
  const parsed = ReceiptSchema.safeParse(await reader.json(paths.receipts));
  if (!parsed.success) return null;
  const { stageAgents: agents = [], ...resources } = task.originalResources!;
  const receipts = parsed.data;
  const inputs = receipts.operations.inputs;
  const inputFiles = [paths.workItem, paths.workItems, paths.runInput];
  if (
    inputs?.complete !== true ||
    Object.keys(inputs.hashes).length !== inputFiles.length ||
    !inputFiles.every((file) => Object.hasOwn(inputs.hashes, file)) ||
    !(await reader.matches(inputs.hashes, inputFiles))
  )
    return null;
  if (
    receipts.taskId !== task.id ||
    receipts.resultId !== task.resultId ||
    !isDeepStrictEqual(receipts.resources, resources) ||
    !isDeepStrictEqual(receipts.agents, agents)
  )
    return null;
  return { receipts };
}

function taskAgentMatches(plugin: ProgressPlugin, task: AlertTroubleshooterTask) {
  if (!task.agentId) return true;
  const original = task.originalResources!;
  if (plugin === "bamboo" && original.workflow)
    return (
      original.workflowAgentId === task.agentId ||
      Boolean(original.stageAgents?.some((agent) => agent.agentId === task.agentId))
    );
  if (plugin === "bamboo")
    return Boolean(original.stageAgents?.some((agent) => agent.agentId === task.agentId));
  const investigator =
    original.stageAgents?.filter((agent) => agent.stage === "investigation" && agent.round === 1) ??
    [];
  return investigator.length === 1 && investigator[0]!.agentId === task.agentId;
}
function hasOriginalLocation(task: AlertTroubleshooterTask): task is AlertTroubleshooterTask & {
  resultId: string;
  originalResources: Original & {
    workspaceCwd: string;
    resultDirectory: string;
    workItemsFile: string;
  };
} {
  const original = task.originalResources;
  return Boolean(
    original?.workspaceCwd &&
    original.resultDirectory &&
    original.workItemsFile &&
    task.resultId &&
    original.recordWorkflowRefs,
  );
}
export async function originalProgressArtifacts(
  plugin: ProgressPlugin,
  task: AlertTroubleshooterTask,
) {
  if (!hasOriginalLocation(task)) return null;
  const original = task.originalResources;
  // Reject lossy safeSegment collisions, not just traversal.
  if (
    ![task.id, task.resultId].every(
      (id) => /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/u.test(id) && id !== "." && id !== "..",
    )
  )
    return null;
  const workflow = plugin === "bamboo" ? original.workflow : undefined;
  const internal = (plugin === "bamboo" ? bambooAgentArtifactPaths : argosAgentArtifactPaths)({
    workspaceCwd: original.workspaceCwd,
    resultId: task.resultId,
    queueItemId: task.id,
    attempt: original.originalArtifactAttempt ?? 0,
  });
  if (!locationsMatch(original, internal)) return null;
  const root = original.resultDirectory;
  const { paths, knownFiles, reviewFiles } = progressPaths(
    plugin,
    task,
    { ...original, resultDirectory: root, workItemsFile: original.workItemsFile },
    internal,
  );
  const reader = await OriginalArtifactReader.create(original.workspaceCwd, root, [
    ...Object.values(paths),
    ...knownFiles,
  ]);
  if (!reader) return null;
  const rawItems = await reader.json(paths.workItems);
  if (!Array.isArray(rawItems)) return null;
  const items = rawItems.map(object).filter((item) => item.result_id === task.resultId);
  if (items.length !== 1) return null;
  const item = items[0]!;
  if (!workItemMatches(item, task, original)) return null;
  const agents = original.stageAgents ?? [];
  if (!taskAgentMatches(plugin, task)) return null;
  let receipts: ReturnType<typeof ReceiptSchema.parse> | null = null;
  let state: JsonObject = {};
  if (workflow) {
    const bound = await publicState(reader, paths, task, item);
    if (!bound) return null;
    state = bound;
  } else {
    const bound = await internalBinding(plugin, reader, paths, task);
    if (!bound) return null;
    receipts = bound.receipts;
  }
  return { reader, paths, item, agents, receipts, state, workflow, reviewFiles };
}

// Recorded title contract from the upstream publisher; no runner import or network read.
export function originalPublicationTitle(
  item: JsonObject,
  plugin: ProgressPlugin = "bamboo",
  result: JsonObject = {},
): string | null {
  if (plugin === "argos") return originalArgosPublicationTitle(item, result);
  return originalBambooPublicationTitle(item);
}
function originalArgosPublicationTitle(item: JsonObject, result: JsonObject) {
  const raw = String(item.rule_name || result.rule_name || "").trim();
  const withoutStatus = raw.replace(/^(?:\[[^\]]+\]|【[^】]+】)+\s*/gu, "");
  const name = (withoutStatus.split(/[：:]/u)[0] || withoutStatus)
    .replace(/[\\/\n\r\t]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 60);
  const time = item.result_time || result.result_time;
  let day = String(item.date_key || result.date_key || "").trim();
  if (!day && time) {
    const date = new Date(typeof time === "number" ? time : String(time));
    if (!Number.isNaN(date.getTime()))
      day = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
  }
  const id = String(item.result_id || "").trim();
  return id && name && day ? `${id}:${name}:${day}排查结果` : null;
}
function originalBambooPublicationTitle(item: JsonObject): string | null {
  const name = item.task_name ?? item.taskName;
  const time = item.task_time ?? item.taskTime;
  const input = time || item.task_date || item.taskDate;
  if (typeof name !== "string" || !name.trim() || !input) return null;
  const text = String(input).trim();
  let date = /^\d{8}$/u.test(text) ? text : null;
  const separated = /(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})/u.exec(text);
  if (!date && separated && !/(?:Z|[+-]\d{2}:?\d{2}|UTC|GMT)$/iu.test(text))
    date = `${separated[1]}${separated[2]!.padStart(2, "0")}${separated[3]!.padStart(2, "0")}`;
  if (!date) {
    const n = Number(text);
    const parsed = Number.isFinite(n) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(text);
    if (Number.isNaN(parsed.getTime())) return null;
    const parts = new Intl.DateTimeFormat("en", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(parsed);
    date = ["year", "month", "day"].map((key) => parts.find((p) => p.type === key)?.value).join("");
  }
  return `${item.result_id}:${name.trim()}:${date}排查结果`;
}
