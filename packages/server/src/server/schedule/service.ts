import { randomUUID } from "node:crypto";
import {
  assertCandidateListSingleProviderForWrite,
  collectModelScenarioReferences,
  modelScenarioProviderOptions,
} from "@getpaseo/protocol/model-scenarios";
import type { LarkModelRouting } from "../model-scenarios/lark-routing.js";
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentSessionConfig } from "../agent/agent-sdk-types.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import { curateAgentActivity } from "../agent/activity-curator.js";
import { ensureAgentLoaded } from "../agent/agent-loading.js";
import {
  formatSystemNotificationPrompt,
  startAgentRun,
  type AgentRunController,
} from "../agent/agent-prompt.js";
import { resolveCreateAgentTitles } from "../agent/create-agent-title.js";
import { type BoundCreateAgentCommand, formatProviderModel } from "../agent/create-agent/create.js";
import { buildAssistantInitialPrompt } from "../assistants/assistant-prompt.js";
import type { AssistantStore } from "../assistants/assistant-store.js";
import type { PersistedWorkspaceRecord } from "../workspace-registry.js";
import { getManagedProjectIdForSourceDirectory } from "../project/managed-project-source-identity.js";
import type { CreatePaseoWorktreeWorkflowResult } from "../worktree-session.js";
import { ScheduleStore } from "./store.js";
export { InvalidScheduleIdError } from "./store.js";
import { computeNextRunAt, validateScheduleCadence } from "./cron.js";
import { foldFeatureValues } from "../agent/option-controls.js";
import type {
  CreateScheduleInput,
  ScheduleExecutionResult,
  ScheduleRun,
  ScheduleRunConfigSnapshot,
  ScheduleTarget,
  StoredSchedule,
  UpdateScheduleInput,
  UpdateScheduleBashConfig,
  UpdateScheduleNewAgentConfig,
} from "@getpaseo/protocol/schedule/types";
import type { FirstAgentContext } from "@getpaseo/protocol/messages";
import type { WorkflowRun, WorkflowTargetInputMode } from "@getpaseo/protocol/workflow/types";
import { parseScheduledWorkflowCommand } from "./workflow-command.js";
import { buildBashScheduleEnvironment } from "./bash-process-env.js";
import { validateScheduleNotification } from "./result-notification-rules.js";
import {
  deliverScheduleResultNotification,
  recoverScheduleResultNotifications,
  type ScheduleNotificationSender,
} from "./result-notification-delivery.js";
import { normalizeTaskLockConfig } from "@getpaseo/protocol/task-lock";
import type { TaskLockCoordinator } from "../task-lock/coordinator.js";

const SCHEDULE_TICK_INTERVAL_MS = 1000;
const DEFAULT_BASH_SCHEDULE_SHELL = "/bin/bash";
const DEFAULT_BASH_SCHEDULE_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_BASH_SCHEDULE_OUTPUT_CHARS = 200_000;

// A run failed because its target no longer exists: the agent was deleted or
// archived, or a new-agent cwd was removed. These are permanent, so the schedule
// is completed instead of retried until it burns down to its expiry.
export class ScheduleTargetGoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleTargetGoneError";
  }
}

export class ScheduleExecutionError extends Error {
  constructor(
    message: string,
    readonly output: string | null,
    readonly finalOutput: string | null = null,
  ) {
    super(message);
    this.name = "ScheduleExecutionError";
  }
}

export class ScheduleNotFoundError extends Error {
  constructor(id: string) {
    super(`Schedule not found: ${id}`);
    this.name = "ScheduleNotFoundError";
  }
}

export class ScheduleStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleStateConflictError";
  }
}

function trimOptionalName(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cloneScheduleTarget(target: ScheduleTarget): ScheduleTarget {
  return JSON.parse(JSON.stringify(target)) as ScheduleTarget;
}

function cloneScheduleCadence(cadence: StoredSchedule["cadence"]): StoredSchedule["cadence"] {
  return JSON.parse(JSON.stringify(cadence)) as StoredSchedule["cadence"];
}

function buildScheduleRunConfigSnapshot(schedule: StoredSchedule): ScheduleRunConfigSnapshot {
  return {
    name: schedule.name,
    prompt: schedule.prompt,
    cadence: cloneScheduleCadence(schedule.cadence),
    target: cloneScheduleTarget(schedule.target),
    maxRuns: schedule.maxRuns,
    expiresAt: schedule.expiresAt,
    resultNotification: schedule.resultNotification
      ? structuredClone(schedule.resultNotification)
      : null,
    taskLock: schedule.taskLock ? structuredClone(schedule.taskLock) : null,
  };
}

function buildScheduleFireBody(schedule: StoredSchedule, runId: string): string {
  const heading = schedule.name
    ? `Schedule "${schedule.name}" fired (id=${schedule.id}, run=${runId}).`
    : `Schedule fired (id=${schedule.id}, run=${runId}).`;
  return `${heading}\n${schedule.prompt}`;
}

function normalizePrompt(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) {
    throw new Error("Schedule prompt is required");
  }
  return trimmed;
}

function advanceNextRunAtPast(
  cadence: StoredSchedule["cadence"],
  nextRunAt: Date,
  now: Date,
): Date {
  let next = nextRunAt;
  while (next.getTime() <= now.getTime()) {
    next = computeNextRunAt(cadence, next);
  }
  return next;
}

function trimOptionalConfigValue(
  value: string | null | undefined,
  fieldName: string,
): string | null {
  if (value == null) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${fieldName} cannot be empty`);
  }
  return trimmed;
}

function applyBashConfig(
  target: Extract<ScheduleTarget, { type: "bash" }>,
  patch: UpdateScheduleBashConfig,
): Extract<ScheduleTarget, { type: "bash" }> {
  const config = { ...target.config };
  if (patch.cwd !== undefined) {
    config.cwd = trimOptionalConfigValue(patch.cwd, "cwd") ?? config.cwd;
  }
  if (patch.shell !== undefined) {
    const shell = trimOptionalConfigValue(patch.shell, "shell");
    if (shell) {
      config.shell = shell;
    } else {
      delete config.shell;
    }
  }
  if (patch.timeoutMs !== undefined) {
    if (patch.timeoutMs == null) {
      delete config.timeoutMs;
    } else if (!Number.isInteger(patch.timeoutMs) || patch.timeoutMs <= 0) {
      throw new Error("timeoutMs must be a positive integer");
    } else {
      config.timeoutMs = patch.timeoutMs;
    }
  }
  return { ...target, config };
}

function applyNewAgentScenarioPatch(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
  patch: UpdateScheduleNewAgentConfig,
): void {
  for (const key of ["modelScenarioId", "speed", "planMode"] as const) {
    if (patch[key] === undefined) continue;
    if (patch[key] == null) delete config[key];
    else Object.assign(config, { [key]: patch[key] });
  }
  if (patch.models !== undefined) {
    if (patch.models == null || patch.models.length === 0) delete config.models;
    else config.models = patch.models;
  }
}
export function applyNewAgentConfig(
  target: Extract<ScheduleTarget, { type: "new-agent" }>,
  patch: UpdateScheduleNewAgentConfig,
): Extract<ScheduleTarget, { type: "new-agent" }> {
  const config = { ...target.config };
  if (patch.provider !== undefined) {
    const trimmed = patch.provider.trim();
    if (!trimmed) {
      throw new Error("provider cannot be empty");
    }
    config.provider = trimmed;
  }
  applyNewAgentScenarioPatch(config, patch);
  if (patch.cwd !== undefined) {
    const trimmed = patch.cwd.trim();
    if (!trimmed) {
      throw new Error("cwd cannot be empty");
    }
    config.cwd = trimmed;
  }
  if (patch.model !== undefined) {
    const trimmed = patch.model?.trim();
    if (trimmed) {
      config.model = trimmed;
    } else {
      delete config.model;
    }
  }
  if (patch.modeId !== undefined) {
    const trimmed = patch.modeId?.trim();
    if (trimmed) {
      config.modeId = trimmed;
    } else {
      delete config.modeId;
    }
  }
  if (patch.thinkingOptionId !== undefined) {
    const trimmed = patch.thinkingOptionId?.trim();
    if (trimmed) {
      config.thinkingOptionId = trimmed;
    } else {
      delete config.thinkingOptionId;
    }
  }
  if (patch.assistantId !== undefined) {
    const trimmed = patch.assistantId?.trim();
    if (trimmed) {
      config.assistantId = trimmed;
    } else {
      delete config.assistantId;
    }
  }
  if (patch.archiveOnFinish !== undefined) {
    config.archiveOnFinish = patch.archiveOnFinish;
  }
  if (patch.background !== undefined) {
    config.background = patch.background;
  }
  if (patch.isolation !== undefined) {
    config.isolation = patch.isolation;
  }
  applyReviewPatch(config, patch);
  return { ...target, config };
}

function applyReviewPatch(
  config: { review?: Extract<ScheduleTarget, { type: "new-agent" }>["config"]["review"] },
  patch: UpdateScheduleNewAgentConfig,
) {
  if (patch.review === undefined) return;
  if (patch.review === null) delete config.review;
  else config.review = patch.review;
}

function scheduleTargetModels(target: ScheduleTarget) {
  return target.type === "new-agent" ? target.config.models : undefined;
}

/**
 * Enforces the same-provider candidate rule for schedule tasks. New targets
 * are strict; an already-stored legacy mixed target keeps being editable.
 */
function assertScheduleTargetSingleProvider(
  target: ScheduleTarget,
  legacyTarget?: ScheduleTarget,
): void {
  assertCandidateListSingleProviderForWrite(
    scheduleTargetModels(target),
    legacyTarget ? scheduleTargetModels(legacyTarget) : undefined,
  );
}

function normalizeMaxRuns(value: number | null | undefined): number | null {
  if (value == null) {
    return null;
  }
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error("maxRuns must be a positive integer");
  }
  return value;
}

function countCompletedRuns(schedule: StoredSchedule): number {
  return schedule.runs.filter((run) => run.status !== "running").length;
}

function shouldArchiveScheduleRunWorkspace(input: {
  agentId: string | null;
  archiveOnFinish?: boolean;
}): boolean {
  return input.agentId === null || (input.archiveOnFinish ?? true);
}

function shouldCompleteSchedule(schedule: StoredSchedule, now: Date): boolean {
  if (schedule.expiresAt && new Date(schedule.expiresAt).getTime() <= now.getTime()) {
    return true;
  }
  if (schedule.maxRuns == null) {
    return false;
  }
  return countCompletedRuns(schedule) >= schedule.maxRuns;
}

function requireSchedule(schedule: StoredSchedule | null, id: string): StoredSchedule {
  if (!schedule) {
    throw new ScheduleNotFoundError(id);
  }
  return schedule;
}

function completeSchedule(schedule: StoredSchedule, now: Date): StoredSchedule {
  return {
    ...schedule,
    status: "completed",
    nextRunAt: null,
    pausedAt: null,
    updatedAt: now.toISOString(),
  };
}

function isScheduleExpired(schedule: StoredSchedule, now: Date): boolean {
  if (!schedule.expiresAt) {
    return false;
  }
  return new Date(schedule.expiresAt).getTime() <= now.getTime();
}

function reviveEndedScheduleConstraints(
  schedule: StoredSchedule,
  now: Date,
): Pick<StoredSchedule, "expiresAt" | "maxRuns"> {
  let expiresAt = schedule.expiresAt;
  if (isScheduleExpired(schedule, now)) {
    expiresAt = null;
  }

  let maxRuns = schedule.maxRuns;
  const completedRuns = countCompletedRuns(schedule);
  if (maxRuns !== null && completedRuns >= maxRuns) {
    maxRuns = completedRuns + 1;
  }

  return { expiresAt, maxRuns };
}

function needsScheduleRevival(schedule: StoredSchedule, now: Date): boolean {
  if (schedule.status === "completed") {
    return true;
  }
  if (isScheduleExpired(schedule, now)) {
    return true;
  }
  return schedule.maxRuns !== null && countCompletedRuns(schedule) >= schedule.maxRuns;
}

function mergeScheduleCadenceTimezone(
  current: StoredSchedule["cadence"],
  next: StoredSchedule["cadence"],
): StoredSchedule["cadence"] {
  if (
    current.type === "cron" &&
    next.type === "cron" &&
    next.timezone === undefined &&
    current.timezone !== undefined
  ) {
    return {
      ...next,
      timezone: current.timezone,
    };
  }
  return next;
}

function mergeArchiveOnFinish(current: ScheduleTarget, next: ScheduleTarget): ScheduleTarget {
  if (
    current.type !== "new-agent" ||
    next.type !== "new-agent" ||
    next.config.archiveOnFinish !== undefined ||
    current.config.archiveOnFinish === undefined
  ) {
    return next;
  }
  return {
    ...next,
    config: { ...next.config, archiveOnFinish: current.config.archiveOnFinish },
  };
}

function mergeRunVisibility(current: ScheduleTarget, next: ScheduleTarget): ScheduleTarget {
  const merged = mergeArchiveOnFinish(current, next);
  if (
    current.type !== "new-agent" ||
    merged.type !== "new-agent" ||
    merged.config.background !== undefined ||
    current.config.background === undefined
  ) {
    return merged;
  }
  return {
    ...merged,
    config: { ...merged.config, background: current.config.background },
  };
}

function buildRunOutput(params: {
  output: string | null;
  timelineText: string;
  finalText: string;
}): string | null {
  if (params.output && params.output.trim().length > 0) {
    return params.output;
  }
  if (params.finalText.trim().length > 0) {
    return params.finalText.trim();
  }
  if (params.timelineText.trim().length > 0) {
    return params.timelineText.trim();
  }
  return null;
}

type ScheduleAgentManager = Pick<
  AgentRunController,
  | "getAgent"
  | "tryRunOutOfBand"
  | "hasInFlightRun"
  | "reloadStalePluginSession"
  | "replaceAgentRun"
  | "steerOrReplaceActiveTurn"
  | "streamAgent"
  | "reloadAgentSession"
> &
  Pick<
    AgentManager,
    | "createAgentFromRecord"
    | "getRegisteredProviderIds"
    | "resumeAgentFromPersistence"
    | "runAgent"
    | "waitForAgentEvent"
    | "waitForAgentClose"
    | "setDaemonBackgroundWork"
    | "removeDaemonBackgroundWork"
  >;

interface ScheduleWorkspaceCreateInput {
  cwd: string;
  firstAgentContext: FirstAgentContext;
}

export interface ScheduleServiceOptions {
  modelRouting?: LarkModelRouting;
  paseoHome: string;
  logger: Logger;
  agentManager: ScheduleAgentManager;
  agentStorage: AgentStorage;
  createAgent: BoundCreateAgentCommand;
  createDirectoryWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<PersistedWorkspaceRecord>;
  createPaseoWorktreeWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<CreatePaseoWorktreeWorkflowResult>;
  archiveWorkspace: (workspaceId: string) => Promise<void>;
  ensureBackgroundTaskProject?: (input: {
    projectId: string;
    displayName?: string;
  }) => Promise<unknown>;
  assistantStore?: Pick<AssistantStore, "get">;
  workflowService?: {
    runScript: (input: {
      scriptPath: string;
      inputPayload: string;
      targetNodeId?: string;
      targetInputMode?: WorkflowTargetInputMode;
    }) => Promise<WorkflowRun>;
    runScriptAndWait: (input: {
      scriptPath: string;
      inputPayload: string;
      targetNodeId?: string;
      targetInputMode?: WorkflowTargetInputMode;
    }) => Promise<WorkflowRun>;
  } | null;
  now?: () => Date;
  runner?: (schedule: StoredSchedule, runId: string) => Promise<ScheduleExecutionResult>;
  notificationSender?: ScheduleNotificationSender;
  taskLockCoordinator?: TaskLockCoordinator;
  /** Defer ticks until post-restart setup (such as the model aggregator upgrade) finishes. */
  waitForReady?: () => Promise<void>;
}

export class ScheduleService {
  private readonly modelRouting: LarkModelRouting | undefined;
  private readonly paseoHome: string;
  private readonly store: ScheduleStore;
  private readonly logger: Logger;
  private readonly agentManager: ScheduleAgentManager;
  private readonly agentStorage: AgentStorage;
  private readonly createAgent: BoundCreateAgentCommand;
  private readonly createDirectoryWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<PersistedWorkspaceRecord>;
  private readonly createPaseoWorktreeWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<CreatePaseoWorktreeWorkflowResult>;
  private readonly archiveWorkspace: (workspaceId: string) => Promise<void>;
  private readonly ensureBackgroundTaskProject:
    | ((input: { projectId: string; displayName?: string }) => Promise<unknown>)
    | undefined;
  private readonly assistantStore: Pick<AssistantStore, "get"> | null;
  private readonly workflowService: ScheduleServiceOptions["workflowService"];
  private readonly now: () => Date;
  private readonly runner: (
    schedule: StoredSchedule,
    runId: string,
  ) => Promise<ScheduleExecutionResult>;
  private readonly notificationSender: ScheduleNotificationSender | undefined;
  private readonly taskLockCoordinator: TaskLockCoordinator | undefined;
  private readonly waitForReady: () => Promise<void>;
  private readonly runningScheduleIds = new Set<string>();
  private readonly heartbeatStops = new Map<string, () => Promise<void>>();
  private recovering = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: ScheduleServiceOptions) {
    this.paseoHome = options.paseoHome;
    this.logger = options.logger.child({ module: "schedule-service" });
    this.modelRouting = options.modelRouting;
    this.agentManager = options.modelRouting?.manager ?? options.agentManager;
    this.store = new ScheduleStore(
      join(options.paseoHome, "schedules"),
      this.logger,
      (schedule, change) => this.syncHeartbeat(schedule, change),
    );
    this.agentStorage = options.agentStorage;
    this.createAgent = options.modelRouting?.wrapCreate(options.createAgent) ?? options.createAgent;
    this.createDirectoryWorkspace = options.createDirectoryWorkspace;
    this.createPaseoWorktreeWorkspace = options.createPaseoWorktreeWorkspace;
    this.archiveWorkspace = options.archiveWorkspace;
    this.ensureBackgroundTaskProject = options.ensureBackgroundTaskProject;
    this.assistantStore = options.assistantStore ?? null;
    this.workflowService = options.workflowService ?? null;
    this.now = options.now ?? (() => new Date());
    this.runner = options.runner ?? ((schedule, runId) => this.executeSchedule(schedule, runId));
    this.notificationSender = options.notificationSender;
    this.taskLockCoordinator = options.taskLockCoordinator;
    this.waitForReady = options.waitForReady ?? (() => Promise.resolve());
  }

  async start(): Promise<void> {
    if (this.tickTimer) {
      return;
    }
    this.recovering = true;
    try {
      await this.recoverInterruptedRuns();
      await recoverScheduleResultNotifications(this.store, this.now);
      await this.sweepOrphanedSchedules();
    } finally {
      this.recovering = false;
    }
    for (const schedule of await this.store.list()) {
      this.syncHeartbeat(schedule, "write");
    }
    let ready = false;
    void this.waitForReady()
      .catch(() => undefined)
      .then(() => {
        ready = true;
        return undefined;
      });
    const timer = setInterval(() => {
      if (!ready) return;
      void this.tick().catch((error) => {
        this.logger.error({ err: error }, "Failed to process schedule tick");
      });
    }, SCHEDULE_TICK_INTERVAL_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.tickTimer = timer;
  }

  async stop(): Promise<void> {
    this.modelRouting?.stop();
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  async create(input: CreateScheduleInput): Promise<StoredSchedule> {
    const prompt = normalizePrompt(input.prompt);
    validateScheduleCadence(input.cadence);
    return this.createScheduleRecord(input, {
      name: trimOptionalName(input.name),
      prompt,
      target: input.target,
    });
  }

  async getModelScenarioReferences() {
    const schedules = (await this.store.list()).map(({ id, name, status, target }) => ({
      id,
      name,
      status,
      target:
        target.type === "new-agent"
          ? {
              type: target.type,
              config: {
                modelScenarioId: target.config.modelScenarioId,
                models: target.config.models,
              },
            }
          : { type: target.type },
    }));
    return collectModelScenarioReferences({
      bots: [],
      commands: [],
      modes: [],
      processors: [],
      schedules,
    });
  }

  private async createScheduleRecord(
    input: CreateScheduleInput,
    fields: { name: string | null; prompt: string; target: ScheduleTarget },
  ): Promise<StoredSchedule> {
    return this.store.create(this.buildScheduleRecord(input, fields));
  }

  private buildScheduleRecord(
    input: CreateScheduleInput,
    fields: { name: string | null; prompt: string; target: ScheduleTarget },
  ): Omit<StoredSchedule, "id"> {
    if (input.resultNotification) validateScheduleNotification(input.resultNotification);
    assertScheduleTargetSingleProvider(fields.target);
    const now = this.now();
    const runOnCreate = input.runOnCreate ?? input.cadence.type === "every";
    const nextRunAt = runOnCreate ? now : computeNextRunAt(input.cadence, now);
    return {
      name: fields.name,
      prompt: fields.prompt,
      cadence: input.cadence,
      target: fields.target,
      status: "active",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      nextRunAt: nextRunAt.toISOString(),
      lastRunAt: null,
      pausedAt: null,
      expiresAt: input.expiresAt ?? null,
      maxRuns: normalizeMaxRuns(input.maxRuns),
      runs: [],
      resultNotification: input.resultNotification
        ? structuredClone(input.resultNotification)
        : null,
      taskLock: normalizeTaskLockConfig(input.taskLock),
    };
  }

  // Idempotent create for the MCP write path: repeating a create with the same
  // name and target (e.g. babysit-pr re-registering its heartbeat) refreshes the
  // existing non-completed schedule in place instead of minting a duplicate.
  async createOrReplace(input: CreateScheduleInput): Promise<StoredSchedule> {
    if (input.resultNotification) validateScheduleNotification(input.resultNotification);
    const name = trimOptionalName(input.name);
    const prompt = normalizePrompt(input.prompt);
    validateScheduleCadence(input.cadence);
    if (name === null) {
      return this.createScheduleRecord(input, { name, prompt, target: input.target });
    }

    const inputTarget = input.target;
    return this.store.upsertByNameAndTarget(name, inputTarget, {
      create: async () => {
        return this.buildScheduleRecord(input, { name, prompt, target: inputTarget });
      },
      update: async (current) => {
        const now = this.now();
        const cadence = mergeScheduleCadenceTimezone(current.cadence, input.cadence);
        const runOnCreate = input.runOnCreate ?? cadence.type === "every";
        const nextRunAt = runOnCreate ? now : computeNextRunAt(cadence, now);
        const mergedTarget = mergeRunVisibility(current.target, inputTarget);
        assertScheduleTargetSingleProvider(mergedTarget, current.target);
        return {
          ...current,
          name,
          prompt,
          cadence,
          target: mergedTarget,
          ...(input.resultNotification !== undefined
            ? { resultNotification: structuredClone(input.resultNotification) }
            : {}),
          ...(input.taskLock !== undefined
            ? { taskLock: normalizeTaskLockConfig(input.taskLock) }
            : {}),
          status: "active",
          pausedAt: null,
          nextRunAt: nextRunAt.toISOString(),
          expiresAt: input.expiresAt ?? null,
          maxRuns: normalizeMaxRuns(input.maxRuns),
          updatedAt: now.toISOString(),
        };
      },
    });
  }

  async list(): Promise<StoredSchedule[]> {
    return this.store.list();
  }

  async listActiveAgentTargetIds(): Promise<Set<string>> {
    const schedules = await this.store.list();
    const agentIds = new Set<string>();
    for (const schedule of schedules) {
      if (schedule.status === "active" && schedule.target.type === "agent") {
        agentIds.add(schedule.target.agentId);
      }
    }
    return agentIds;
  }

  async inspect(id: string): Promise<StoredSchedule> {
    const schedule = await this.store.get(id);
    if (!schedule) {
      throw new ScheduleNotFoundError(id);
    }
    return schedule;
  }

  async logs(id: string): Promise<ScheduleRun[]> {
    const schedule = await this.inspect(id);
    return [...schedule.runs].sort((left, right) => left.startedAt.localeCompare(right.startedAt));
  }

  async pause(id: string): Promise<StoredSchedule> {
    const paused = await this.store.update(id, (schedule) => {
      if (schedule.status === "completed") {
        throw new ScheduleStateConflictError(`Schedule ${id} is already completed`);
      }
      if (schedule.status === "paused") {
        return schedule;
      }
      const now = this.now();
      return {
        ...schedule,
        status: "paused" as const,
        nextRunAt: null,
        pausedAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
    });
    return requireSchedule(paused, id);
  }

  async resume(id: string): Promise<StoredSchedule> {
    const resumed = await this.store.update(id, (schedule) => {
      const now = this.now();
      if (schedule.status === "active" && !needsScheduleRevival(schedule, now)) {
        return schedule;
      }
      const constraints = reviveEndedScheduleConstraints(schedule, now);
      return {
        ...schedule,
        ...constraints,
        status: "active" as const,
        pausedAt: null,
        nextRunAt: computeNextRunAt(schedule.cadence, now).toISOString(),
        updatedAt: now.toISOString(),
      };
    });
    return requireSchedule(resumed, id);
  }

  async update(input: UpdateScheduleInput): Promise<StoredSchedule> {
    if (input.resultNotification) validateScheduleNotification(input.resultNotification);
    const next = await this.store.update(input.id, async (schedule) => {
      const now = this.now();
      let updated: StoredSchedule = schedule;
      if (input.resultNotification !== undefined)
        updated = { ...updated, resultNotification: structuredClone(input.resultNotification) };

      if (input.taskLock !== undefined) {
        updated = { ...updated, taskLock: normalizeTaskLockConfig(input.taskLock) };
      }

      if (input.prompt !== undefined) {
        updated = { ...updated, prompt: normalizePrompt(input.prompt) };
      }

      if (input.name !== undefined) {
        updated = { ...updated, name: trimOptionalName(input.name) };
      }

      if (input.cadence !== undefined) {
        const cadence = mergeScheduleCadenceTimezone(updated.cadence, input.cadence);
        validateScheduleCadence(cadence);
        const nextRunAt =
          updated.status === "active" ? computeNextRunAt(cadence, now).toISOString() : null;
        updated = { ...updated, cadence, nextRunAt };
      }

      if (input.newAgentConfig !== undefined) {
        if (updated.target.type !== "new-agent") {
          throw new Error("new-agent config updates are only valid for new-agent target schedules");
        }
        const patchedTarget = applyNewAgentConfig(updated.target, input.newAgentConfig);
        assertScheduleTargetSingleProvider(patchedTarget, updated.target);
        updated = {
          ...updated,
          target: patchedTarget,
        };
      }

      if (input.bashConfig !== undefined) {
        if (updated.target.type !== "bash") {
          throw new Error("bash config updates are only valid for bash target schedules");
        }
        const patchedTarget = applyBashConfig(updated.target, input.bashConfig);
        updated = {
          ...updated,
          target: patchedTarget,
        };
      }

      if (input.maxRuns !== undefined) {
        updated = { ...updated, maxRuns: normalizeMaxRuns(input.maxRuns) };
      }

      if (input.expiresAt !== undefined) {
        updated = { ...updated, expiresAt: input.expiresAt };
      }

      return { ...updated, updatedAt: now.toISOString() };
    });
    return requireSchedule(next, input.id);
  }

  async delete(id: string): Promise<void> {
    await this.store.delete(id);
  }

  private syncHeartbeat(schedule: StoredSchedule, change: "write" | "delete"): void {
    if (schedule.target.type !== "agent") {
      return;
    }
    const { agentId } = schedule.target;
    const { id, name, createdAt } = schedule;
    if (change === "delete" || schedule.status !== "active") {
      this.heartbeatStops.delete(id);
      this.agentManager.removeDaemonBackgroundWork({ agentId, namespace: "heartbeat", id });
      return;
    }
    if (this.recovering) {
      return;
    }
    let stop = this.heartbeatStops.get(id);
    if (!stop) {
      const stopHeartbeat = () =>
        this.store.delete(id, (current) => {
          // A queued Stop must not delete the row registered by a later resume.
          if (
            current?.status !== "active" ||
            current.target.type !== "agent" ||
            current.target.agentId !== agentId ||
            this.heartbeatStops.get(id) !== stopHeartbeat
          ) {
            throw new ScheduleStateConflictError("Background work is no longer available to stop");
          }
        });
      this.heartbeatStops.set(id, stopHeartbeat);
      stop = stopHeartbeat;
    }
    this.agentManager.setDaemonBackgroundWork({
      agentId,
      namespace: "heartbeat",
      id,
      kind: "heartbeat",
      countsAsRunning: false,
      description: name,
      startedAt: createdAt,
      stop,
    });
  }

  async completeForAgent(agentId: string): Promise<number> {
    const now = this.now();
    const schedules = await this.store.list();
    const matches = schedules.filter(
      (schedule) =>
        schedule.target.type === "agent" &&
        schedule.target.agentId === agentId &&
        schedule.status !== "completed",
    );
    const results = await Promise.allSettled(
      matches.map((schedule) => this.completeScheduleForAgent(schedule.id, agentId, now)),
    );
    let completed = 0;
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled" && result.value) {
        completed += 1;
      } else if (result.status === "rejected") {
        this.logger.warn(
          {
            err: result.reason,
            scheduleId: matches[index].id,
            agentId,
          },
          "Failed to complete schedule for archived agent; continuing",
        );
      }
    }
    return completed;
  }

  private async completeScheduleForAgent(
    scheduleId: string,
    agentId: string,
    now: Date,
  ): Promise<boolean> {
    let completed = false;
    const updated = await this.store.update(scheduleId, (schedule) => {
      if (
        schedule.target.type !== "agent" ||
        schedule.target.agentId !== agentId ||
        schedule.status === "completed"
      ) {
        return schedule;
      }
      completed = true;
      return completeSchedule(schedule, now);
    });
    requireSchedule(updated, scheduleId);
    return completed;
  }

  async runOnce(id: string): Promise<StoredSchedule> {
    const schedule = await this.inspect(id);
    if (schedule.status === "completed") {
      throw new ScheduleStateConflictError(`Schedule ${id} is already completed`);
    }
    if (this.runningScheduleIds.has(id)) {
      throw new ScheduleStateConflictError(`Schedule ${id} is already running`);
    }
    await this.runSchedule(schedule, this.now(), { manual: true });
    return this.inspect(id);
  }

  async tick(): Promise<void> {
    const now = this.now();
    const schedules = await this.store.list();
    for (const schedule of schedules) {
      if (schedule.status !== "active" || !schedule.nextRunAt) {
        continue;
      }
      if (this.runningScheduleIds.has(schedule.id)) {
        continue;
      }
      if (shouldCompleteSchedule(schedule, now)) {
        await this.completeScheduleIfDue(schedule.id, now);
        continue;
      }
      if (new Date(schedule.nextRunAt).getTime() > now.getTime()) {
        continue;
      }
      await this.runSchedule(schedule, now);
    }
  }

  private async completeScheduleIfDue(scheduleId: string, now: Date): Promise<void> {
    await this.store.update(scheduleId, (schedule) => {
      if (
        schedule.status !== "active" ||
        !schedule.nextRunAt ||
        !shouldCompleteSchedule(schedule, now)
      ) {
        return schedule;
      }
      return completeSchedule(schedule, now);
    });
  }

  private async recoverInterruptedRuns(): Promise<void> {
    const schedules = await this.store.list();
    const now = this.now();
    await Promise.all(
      schedules.map((schedule) => this.recoverInterruptedSchedule(schedule.id, now)),
    );
  }

  private async recoverInterruptedSchedule(scheduleId: string, now: Date): Promise<void> {
    const interruptedWorkspaces: Array<{
      workspaceId: string;
      agentId: string | null;
      runId: string;
    }> = [];
    await this.store.update(scheduleId, (current) => {
      let updated = { ...current };
      let dirty = false;

      const runningIndex = updated.runs.findIndex((run) => run.status === "running");
      if (runningIndex !== -1) {
        const runs = [...updated.runs];
        const runningRun = runs[runningIndex];
        if (
          updated.target.type === "new-agent" &&
          runningRun.workspaceId &&
          shouldArchiveScheduleRunWorkspace({
            agentId: runningRun.agentId,
            archiveOnFinish: updated.target.config.archiveOnFinish,
          })
        ) {
          interruptedWorkspaces.push({
            workspaceId: runningRun.workspaceId,
            agentId: runningRun.agentId,
            runId: runningRun.id,
          });
        }
        runs[runningIndex] = {
          ...runningRun,
          status: "failed",
          endedAt: now.toISOString(),
          error: "Daemon restarted before the scheduled run completed",
        };
        updated = { ...updated, runs };
        dirty = true;
      }

      if (
        (updated.status === "active" || runningIndex !== -1) &&
        shouldCompleteSchedule(updated, now)
      ) {
        return completeSchedule(updated, now);
      }

      if (
        updated.status === "active" &&
        updated.nextRunAt &&
        new Date(updated.nextRunAt).getTime() <= now.getTime()
      ) {
        let nextRunAt = computeNextRunAt(updated.cadence, new Date(updated.nextRunAt));
        while (nextRunAt.getTime() <= now.getTime()) {
          nextRunAt = computeNextRunAt(updated.cadence, nextRunAt);
        }
        updated = { ...updated, nextRunAt: nextRunAt.toISOString() };
        dirty = true;
      }

      if (dirty) {
        return { ...updated, updatedAt: now.toISOString() };
      }
      return current;
    });
    const interruptedWorkspace = interruptedWorkspaces[0];
    if (!interruptedWorkspace) {
      return;
    }
    try {
      await this.archiveWorkspace(interruptedWorkspace.workspaceId);
    } catch (error) {
      this.logger.warn(
        {
          err: error,
          agentId: interruptedWorkspace.agentId,
          workspaceId: interruptedWorkspace.workspaceId,
          scheduleId,
          runId: interruptedWorkspace.runId,
        },
        "Failed to archive interrupted scheduled workspace after daemon restart",
      );
    }
  }

  // Orphaned agent-target schedules (agent deleted while the daemon was down, or
  // archived before completeForAgent existed) can never fire successfully. Complete
  // them on startup so they stop ticking and surface as ended in the UI.
  private async sweepOrphanedSchedules(): Promise<void> {
    const now = this.now();
    const schedules = await this.store.list();
    await Promise.all(schedules.map((schedule) => this.sweepOrphanedSchedule(schedule.id, now)));
  }

  private async sweepOrphanedSchedule(scheduleId: string, now: Date): Promise<void> {
    await this.store.update(scheduleId, async (schedule) => {
      if (schedule.target.type !== "agent" || schedule.status === "completed") {
        return schedule;
      }
      const record = await this.agentStorage.get(schedule.target.agentId);
      if (record && !record.archivedAt) {
        return schedule;
      }
      return completeSchedule(schedule, now);
    });
  }

  private async runSchedule(
    schedule: StoredSchedule,
    now: Date,
    options?: { manual?: boolean },
  ): Promise<void> {
    const manual = options?.manual === true;
    this.runningScheduleIds.add(schedule.id);
    try {
      let runId: string;
      let scheduleWithRun: StoredSchedule;
      if (manual) {
        runId = randomUUID();
        const runningRun: ScheduleRun = {
          id: runId,
          scheduledFor: now.toISOString(),
          startedAt: now.toISOString(),
          endedAt: null,
          status: "running",
          agentId: null,
          output: null,
          error: null,
          configSnapshot: buildScheduleRunConfigSnapshot(schedule),
        };
        scheduleWithRun = await this.appendRunningRun(schedule.id, runningRun);
      } else {
        const claimed = await this.claimDueRun(schedule.id, now);
        if (!claimed) {
          return;
        }
        ({ schedule: scheduleWithRun, runId } = claimed);
      }

      try {
        const result = await this.runner(scheduleWithRun, runId);
        await this.finishRun({
          scheduleId: schedule.id,
          runId,
          status: "succeeded",
          agentId: result.agentId,
          output: result.output,
          finalOutput: result.finalOutput !== undefined ? result.finalOutput : result.output,
          error: null,
          targetGone: false,
          manual,
        });
      } catch (error) {
        const executionError = error instanceof ScheduleExecutionError ? error : null;
        await this.finishRun({
          scheduleId: schedule.id,
          runId,
          status: "failed",
          agentId: null,
          output: executionError?.output ?? null,
          finalOutput: executionError?.finalOutput ?? null,
          error: error instanceof Error ? error.message : String(error),
          targetGone: error instanceof ScheduleTargetGoneError,
          manual,
        });
      }
      try {
        await deliverScheduleResultNotification(
          this.store,
          schedule.id,
          runId,
          this.notificationSender,
          this.now,
        );
      } catch (error) {
        this.logger.error(
          { err: error, scheduleId: schedule.id, runId },
          "Failed to record schedule notification",
        );
      }
    } finally {
      this.runningScheduleIds.delete(schedule.id);
    }
  }

  private async claimDueRun(
    scheduleId: string,
    now: Date,
  ): Promise<{ schedule: StoredSchedule; runId: string } | null> {
    let claimed: { schedule: StoredSchedule; runId: string } | null = null;
    await this.store.update(scheduleId, (schedule) => {
      if (
        schedule.status !== "active" ||
        !schedule.nextRunAt ||
        shouldCompleteSchedule(schedule, now) ||
        new Date(schedule.nextRunAt).getTime() > now.getTime()
      ) {
        return schedule;
      }
      const scheduledFor = schedule.nextRunAt;
      const isFinalRun =
        schedule.maxRuns !== null && countCompletedRuns(schedule) + 1 >= schedule.maxRuns;
      const nextRunAt = isFinalRun
        ? null
        : advanceNextRunAtPast(
            schedule.cadence,
            computeNextRunAt(schedule.cadence, new Date(scheduledFor)),
            now,
          ).toISOString();
      const runId = randomUUID();
      const runningRun: ScheduleRun = {
        id: runId,
        scheduledFor,
        startedAt: now.toISOString(),
        endedAt: null,
        status: "running",
        agentId: null,
        output: null,
        error: null,
        configSnapshot: buildScheduleRunConfigSnapshot(schedule),
      };
      // A stale tick must recheck the cursor inside the serialized store update.
      const updated: StoredSchedule = {
        ...schedule,
        nextRunAt,
        updatedAt: now.toISOString(),
        runs: [...schedule.runs, runningRun],
      };
      claimed = { schedule: updated, runId };
      return updated;
    });
    return claimed;
  }

  private async appendRunningRun(
    scheduleId: string,
    runningRun: ScheduleRun,
  ): Promise<StoredSchedule> {
    const updated = await this.store.update(scheduleId, (schedule) => ({
      ...schedule,
      updatedAt: runningRun.startedAt,
      runs: [...schedule.runs, runningRun],
    }));
    return requireSchedule(updated, scheduleId);
  }

  private async finishRun(params: {
    scheduleId: string;
    runId: string;
    status: "succeeded" | "failed";
    agentId: string | null;
    output: string | null;
    error: string | null;
    finalOutput?: string | null;
    targetGone: boolean;
    manual: boolean;
  }): Promise<void> {
    // Stop may delete the schedule while an already launched turn finishes.
    await this.store.update(params.scheduleId, (schedule) => {
      const now = this.now();
      const completedRuns = schedule.runs.map((run) =>
        run.id === params.runId
          ? {
              ...run,
              status: params.status,
              endedAt: now.toISOString(),
              agentId: params.agentId ?? run.agentId,
              output: params.output,
              finalOutput: params.finalOutput ?? null,
              error: params.error,
            }
          : run,
      );
      let updated: StoredSchedule = {
        ...schedule,
        runs: completedRuns,
        lastRunAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };

      if (params.targetGone) {
        // The target is permanently gone; retrying only burns the schedule down to
        // its expiry, so complete it now regardless of manual/scheduled origin.
        updated = completeSchedule(updated, now);
      } else if (updated.status === "completed") {
        // Completed concurrently (e.g. the target agent was archived mid-run);
        // record the run outcome but leave the schedule terminal — don't advance.
      } else if (params.manual) {
        // Manual one-shot runs do not advance the cadence or recompute completion.
      } else if (shouldCompleteSchedule(updated, now)) {
        updated = completeSchedule(updated, now);
      } else if (updated.status === "paused") {
        updated = {
          ...updated,
          nextRunAt: null,
        };
      } else {
        const finishedRun = completedRuns.find((run) => run.id === params.runId)!;
        const nextRunAt = updated.nextRunAt
          ? new Date(updated.nextRunAt)
          : computeNextRunAt(updated.cadence, new Date(finishedRun.scheduledFor));
        updated = {
          ...updated,
          nextRunAt: advanceNextRunAtPast(updated.cadence, nextRunAt, now).toISOString(),
        };
      }

      return updated;
    });
  }

  private async recordRunWorkspace(params: {
    scheduleId: string;
    runId: string;
    workspaceId: string;
    agentId: string | null;
  }): Promise<void> {
    const updatedSchedule = await this.store.update(params.scheduleId, (schedule) => ({
      ...schedule,
      updatedAt: this.now().toISOString(),
      runs: schedule.runs.map((run) =>
        run.id === params.runId && run.status === "running"
          ? {
              ...run,
              workspaceId: params.workspaceId,
              agentId: params.agentId,
            }
          : run,
      ),
    }));
    requireSchedule(updatedSchedule, params.scheduleId);
  }

  private async executeSchedule(
    schedule: StoredSchedule,
    runId: string,
  ): Promise<ScheduleExecutionResult> {
    if (schedule.target.type === "bash" || !schedule.taskLock?.enabled) {
      return this.executeScheduleTarget(schedule, runId);
    }
    if (!this.taskLockCoordinator) {
      this.logger.warn(
        { scheduleId: schedule.id, lockKey: schedule.taskLock.key },
        "Schedule task lock is configured but no lock coordinator is available; running without lock",
      );
      return this.executeScheduleTarget(schedule, runId);
    }
    const lease = await this.taskLockCoordinator.acquire(schedule.taskLock, {
      owner: `schedule:${schedule.id}:${runId}`,
    });
    try {
      return await this.executeScheduleTarget(schedule, runId);
    } finally {
      await lease?.release();
    }
  }

  // oxlint-disable-next-line complexity -- Schedule execution keeps target dispatch and workspace cleanup in one lifecycle boundary.
  private async executeScheduleTarget(
    schedule: StoredSchedule,
    runId: string,
  ): Promise<ScheduleExecutionResult> {
    if (schedule.target.type === "agent") {
      const wrappedPrompt = formatSystemNotificationPrompt(buildScheduleFireBody(schedule, runId));
      const record = await this.agentStorage.get(schedule.target.agentId);
      if (!record) {
        throw new ScheduleTargetGoneError(`Agent ${schedule.target.agentId} no longer exists`);
      }
      if (record.archivedAt) {
        throw new ScheduleTargetGoneError(`Agent ${schedule.target.agentId} is archived`);
      }

      const agent = await ensureAgentLoaded(schedule.target.agentId, {
        agentManager: this.agentManager,
        agentStorage: this.agentStorage,
        logger: this.logger,
      });
      if (this.agentManager.hasInFlightRun(agent.id)) {
        throw new Error(`Agent ${agent.id} already has an active run`);
      }
      await startAgentRun(this.agentManager, agent.id, wrappedPrompt, this.logger, {
        replaceRunning: true,
        activeTurnBehavior: "steer",
      });
      const waitResult = await this.agentManager.waitForAgentEvent(agent.id, {
        waitForActive: true,
      });
      if (waitResult.permission) {
        throw new Error(`Scheduled agent ${agent.id} is waiting for permission`);
      }
      if (waitResult.status === "error") {
        throw new Error(waitResult.lastMessage ?? `Scheduled agent ${agent.id} failed`);
      }
      return {
        agentId: agent.id,
        finalOutput: waitResult.lastMessage ?? null,
        output: buildRunOutput({
          output: null,
          timelineText: "",
          finalText: waitResult.lastMessage ?? "",
        }),
      };
    }

    if (schedule.target.type === "bash") {
      return this.executeBashSchedule(schedule, schedule.target);
    }

    const config = schedule.target.type === "new-agent" ? schedule.target.config : null;
    if (!config) {
      throw new Error(`Schedule ${schedule.id} target changed during execution`);
    }
    if (config.background === true) {
      const managedProjectId = getManagedProjectIdForSourceDirectory(this.paseoHome, config.cwd);
      if (managedProjectId) {
        await this.ensureBackgroundTaskProject?.({
          projectId: managedProjectId,
          displayName: schedule.name?.trim() || undefined,
        });
      }
    }
    await this.assertScheduleCwdDirectory(config.cwd, "Working directory");
    const assistantContext = this.resolveNewAgentAssistantContext(config, schedule.prompt);
    let workspace: PersistedWorkspaceRecord | null = null;
    let agentId: string | null = null;
    try {
      workspace = await this.createScheduleRunWorkspace(config, schedule.prompt);
      await this.recordRunWorkspace({
        scheduleId: schedule.id,
        runId,
        workspaceId: workspace.workspaceId,
        agentId: null,
      });
      const runConfig = { ...config, cwd: workspace.cwd };
      const usesModelRouting = Boolean(
        config.modelScenarioId || config.models?.length || config.review,
      );
      const created = await this.createAgent({
        kind: "mcp",
        provider: formatScheduleProviderModel(runConfig),
        config: buildScheduleAgentConfig(runConfig),
        cwd: workspace.cwd,
        workspaceId: workspace.workspaceId,
        title: resolveScheduleAgentTitle(config, schedule.prompt),
        labels: {
          "paseo.schedule-id": schedule.id,
          "paseo.schedule-run": runId,
          ...this.modelRouting?.routeLabels(runConfig),
          ...assistantContext.labels,
        },
        mode: usesModelRouting ? undefined : config.modeId,
        thinking: usesModelRouting ? undefined : config.thinkingOptionId,
        features: config.featureValues,
        unattended: true,
        promptFailure: "return-error",
        background: config.background === true,
        notifyOnFinish: false,
      });
      const agent = created.snapshot;
      agentId = agent.id;
      await this.recordRunWorkspace({
        scheduleId: schedule.id,
        runId,
        workspaceId: workspace.workspaceId,
        agentId,
      });
      if (created.initialPromptError) {
        throw created.initialPromptError;
      }
      const result = await this.agentManager.runAgent(agent.id, assistantContext.prompt);
      const waitResult = await this.agentManager.waitForAgentEvent(agent.id, {
        waitForActive: true,
      });
      if (result.canceled) {
        throw new Error(`Scheduled agent ${agent.id} was canceled`);
      }
      if (waitResult.permission) {
        throw new Error(`Scheduled agent ${agent.id} is waiting for permission`);
      }
      if (waitResult.status === "error") {
        throw new Error(waitResult.lastMessage ?? `Scheduled agent ${agent.id} failed`);
      }
      const timelineText = curateAgentActivity(result.timeline);
      return {
        agentId: agent.id,
        finalOutput: result.finalText || waitResult.lastMessage || null,
        output: buildRunOutput({
          output: waitResult.lastMessage ?? null,
          timelineText,
          finalText: result.finalText,
        }),
      };
    } finally {
      if (
        workspace &&
        shouldArchiveScheduleRunWorkspace({ agentId, archiveOnFinish: config.archiveOnFinish })
      ) {
        try {
          await this.archiveWorkspace(workspace.workspaceId);
        } catch (error) {
          this.logger.warn(
            {
              err: error,
              agentId,
              workspaceId: workspace.workspaceId,
              scheduleId: schedule.id,
              runId,
            },
            "Failed to archive scheduled workspace after run",
          );
        }
      }
    }
  }

  private async executeBashSchedule(
    schedule: StoredSchedule,
    target: Extract<ScheduleTarget, { type: "bash" }>,
  ): Promise<ScheduleExecutionResult> {
    const workflowCommand = parseScheduledWorkflowCommand(schedule.prompt);
    if (workflowCommand && this.workflowService) {
      const run =
        workflowCommand.background && !schedule.resultNotification
          ? await this.workflowService.runScript(workflowCommand)
          : await this.workflowService.runScriptAndWait(workflowCommand);
      const output = JSON.stringify(run, null, 2);
      if (run.status === "failed" || run.status === "cancelled" || run.status === "timed_out") {
        throw new ScheduleExecutionError(
          run.error ?? `Workflow run ${run.id} ended with status ${run.status}`,
          output,
          output,
        );
      }
      return { agentId: null, output, finalOutput: output };
    }
    await this.assertScheduleCwdDirectory(target.config.cwd, "Working directory");
    return executeBashCommand({
      command: schedule.prompt,
      cwd: target.config.cwd,
      shell: target.config.shell ?? DEFAULT_BASH_SCHEDULE_SHELL,
      timeoutMs: target.config.timeoutMs ?? DEFAULT_BASH_SCHEDULE_TIMEOUT_MS,
    });
  }

  private resolveNewAgentAssistantContext(
    config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
    prompt: string,
  ): { prompt: string; labels: Record<string, string> } {
    const assistantId = config.assistantId?.trim();
    if (!assistantId) {
      return { prompt, labels: {} };
    }
    const assistant = this.assistantStore?.get(assistantId) ?? null;
    if (!assistant) {
      throw new ScheduleTargetGoneError(`Assistant ${assistantId} no longer exists`);
    }
    return {
      prompt: buildAssistantInitialPrompt(assistant, prompt, { paseoHome: this.paseoHome }),
      labels: {
        assistantId: assistant.id,
        assistantName: assistant.name,
      },
    };
  }

  private async createScheduleRunWorkspace(
    config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
    prompt: string,
  ): Promise<PersistedWorkspaceRecord> {
    const firstAgentContext = { prompt };
    switch (config.isolation ?? "local") {
      case "local":
        return this.createDirectoryWorkspace({ cwd: config.cwd, firstAgentContext });
      case "worktree":
        return (await this.createPaseoWorktreeWorkspace({ cwd: config.cwd, firstAgentContext }))
          .workspace;
    }
  }

  private async assertScheduleCwdDirectory(cwd: string, label: string): Promise<void> {
    try {
      const stats = await stat(cwd);
      if (!stats.isDirectory()) {
        throw new ScheduleTargetGoneError(`${label} ${cwd} is not a directory`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ScheduleTargetGoneError(`${label} ${cwd} no longer exists`);
      }
      throw error;
    }
  }
}

function trimOutput(value: string): string {
  if (value.length <= MAX_BASH_SCHEDULE_OUTPUT_CHARS) {
    return value;
  }
  return value.slice(value.length - MAX_BASH_SCHEDULE_OUTPUT_CHARS);
}

function formatBashOutput(stdout: string, stderr: string): string | null {
  const sections: string[] = [];
  if (stdout.trim().length > 0) {
    sections.push(`stdout:\n${trimOutput(stdout).trimEnd()}`);
  }
  if (stderr.trim().length > 0) {
    sections.push(`stderr:\n${trimOutput(stderr).trimEnd()}`);
  }
  return sections.length > 0 ? sections.join("\n\n") : null;
}

function formatBashFailureMessage(input: {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  timedOut: boolean;
}): string {
  if (input.timedOut) {
    return "Bash schedule command timed out";
  }
  const reason =
    input.exitCode === null ? `signal ${input.signal ?? "unknown"}` : `exit code ${input.exitCode}`;
  const stderr = input.stderr.trim();
  if (!stderr) {
    return `Bash schedule command failed with ${reason}`;
  }
  return `Bash schedule command failed with ${reason}: ${trimOutput(stderr)}`;
}

function executeBashCommand(input: {
  command: string;
  cwd: string;
  shell: string;
  timeoutMs: number;
}): Promise<ScheduleExecutionResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(input.shell, ["-c", input.command], {
      cwd: input.cwd,
      env: buildBashScheduleEnvironment(process.env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, input.timeoutMs);
    (timer as unknown as { unref?: () => void }).unref?.();

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout = trimOutput(stdout + String(chunk));
    });
    child.stderr.on("data", (chunk) => {
      stderr = trimOutput(stderr + String(chunk));
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (exitCode, signal) => {
      clearTimeout(timer);
      const output = formatBashOutput(stdout, stderr);
      if (timedOut || exitCode !== 0) {
        reject(
          new ScheduleExecutionError(
            formatBashFailureMessage({ exitCode, signal, stderr, timedOut }),
            output,
            stdout.trim() ? stdout : null,
          ),
        );
        return;
      }
      resolve({
        agentId: null,
        output,
        finalOutput: stdout,
      });
    });
  });
}

function buildScheduleAgentConfig(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
): AgentSessionConfig {
  return {
    provider: config.provider,
    cwd: config.cwd,
    modeId: config.modeId,
    model: config.model,
    thinkingOptionId: config.thinkingOptionId,
    title: config.title,
    providerOptions: {
      ...foldFeatureValues(config).providerOptions,
      ...modelScenarioProviderOptions(config),
    },
    featureValues: config.featureValues,
    systemPrompt: config.systemPrompt,
    mcpServers: config.mcpServers as AgentSessionConfig["mcpServers"],
    review: config.review,
  };
}

function resolveScheduleAgentTitle(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
  prompt: string,
): string {
  return (
    resolveCreateAgentTitles({
      configTitle: config.title,
      initialPrompt: prompt,
    }).provisionalTitle ?? ""
  );
}

function formatScheduleProviderModel(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
): string {
  return formatProviderModel(config.provider, config.model);
}
