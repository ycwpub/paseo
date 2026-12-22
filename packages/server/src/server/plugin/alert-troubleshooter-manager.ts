import type pino from "pino";
import { isDeepStrictEqual } from "node:util";
import {
  alertTroubleshooterPromptVariableName,
  type AlertTroubleshooterConfig,
  type AlertTroubleshooterRuntime,
  type AlertTroubleshooterTask,
  type AlertTaskAuthBinding,
  type PluginAppState,
} from "@getpaseo/protocol/messages";
import type { BoundCreateAgentCommand } from "../agent/create-agent/create.js";
import { formatProviderModel } from "../agent/create-agent/create.js";
import { buildAssistantInitialPrompt } from "../assistants/assistant-prompt.js";
import type { AssistantStore } from "../assistants/assistant-store.js";
import type { NormalizedLarkMessageEvent } from "../channels/lark/lark-message-format.js";
import { readProjectConfigForProject } from "../project/project-config-storage.js";
import { resolveProjectSourceDirectory } from "../project/project-source-directory.js";
import { resolveTeamLeaderCreateContext } from "../team/team-agent-context.js";
import type { TeamStore } from "../team/team-store.js";
import type { PersistedProjectRecord, ProjectRegistry } from "../workspace-registry.js";
import type { PluginService } from "./plugin-service.js";
import type {
  AlertTroubleshooterAgentStageInput,
  AlertTroubleshooterAgentStageResult,
  AlertTroubleshooterAgentContinuationInput,
  AlertTroubleshooterCompletion,
  AlertTroubleshooterCompletionContext,
  AlertTroubleshooterRecordExecutionInput,
  AlertTroubleshooterRecordExecutionResult,
} from "./alert-troubleshooter-agent-execution.js";
import {
  AlertTroubleshooterPendingError,
  defaultAlertTroubleshooterFailureDecision,
  type AlertTroubleshooterFailureContext,
  type AlertTroubleshooterFailureDecision,
} from "./alert-troubleshooter-failure-policy.js";
import { archiveAlertTroubleshooterAgents } from "./alert-troubleshooter-agent-archive.js";
import {
  AlertTroubleshooterQueueStore,
  type AlertTroubleshooterQueueItem,
  type AlertTroubleshooterQueueTrigger,
} from "./alert-troubleshooter-queue-store.js";
import type {
  AlertTroubleshooterRecord,
  AlertTroubleshooterRecordStore,
} from "./alert-troubleshooter-record-store.js";
import { isAlertTroubleshooterActionDue } from "./alert-troubleshooter-schedule.js";
import {
  alertTroubleshooterLocalStage,
  isMissingAlertTroubleshooterRecordError,
  localAlertTroubleshooterRecordId,
  type AlertTroubleshooterLocalStage,
} from "./alert-troubleshooter-task-reference.js";
import {
  AlertTaskAuthDiagnostics,
  hasKnownTaskIdentity,
  originalTaskResources,
  taskAuthMismatches,
  unknownTaskAuth,
  type AlertTaskDiagnosticsPorts,
} from "./alert-task-auth-diagnostics.js";
import { originalArgosTaskContext } from "./argos-agent-resume.js";
import type { AlertTaskAuthProof } from "./bamboo-bot-credential-resolver.js";

const SCHEDULER_TICK_MS = 30_000;
const EVENT_DEDUPE_TTL_MS = 24 * 60 * 60_000;
const TABLE_POLL_BATCH_SIZE = 20;
const TEMPLATE_PATTERN = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/gu;

export type AlertTroubleshooterTrigger = AlertTroubleshooterQueueTrigger;

export interface AlertScanWindow {
  start: Date;
  end: Date;
}

export interface AlertScanFailure {
  chatId: string;
  chatName?: string;
  error: string;
}

export interface AlertScanResult {
  events: NormalizedLarkMessageEvent[];
  failures: AlertScanFailure[];
  auditFile?: string;
  records?: AlertTroubleshooterRecord[];
  matchedCount?: number;
  skipTablePoll?: boolean;
  failuresHandled?: boolean;
}

interface AlertScanExecutionOptions {
  fromQueue?: boolean;
  persistStageFailures?: boolean;
  throwOnPartialFailure?: boolean;
  allowTablePollWhenDisabled?: boolean;
  trigger?: Extract<AlertTroubleshooterTrigger, "schedule" | "manual_scan">;
  window?: AlertScanWindow;
}

export interface AlertManualScanSummary {
  matchedCount: number;
  failureCount: number;
  auditFile: string | null;
}

export type {
  AlertTroubleshooterCompletion,
  AlertTroubleshooterCompletionContext,
} from "./alert-troubleshooter-agent-execution.js";

interface AlertTroubleshooterOutcomePersistenceInput {
  config: AlertTroubleshooterConfig;
  item: AlertTroubleshooterQueueItem;
  agentId: string;
  completion: AlertTroubleshooterCompletion;
}

export interface AlertTroubleshooterDefinition {
  pluginId: string;
  appId: string;
  configDataKey: string;
  runtimeDataKey: string;
  logModule: string;
  agentTitle: string;
  labelKey: string;
  maxAutomaticRetries?: number;
  supportsAgentAutoArchive?: boolean;
  internalAgents?: boolean;
  serializeScansWithExecution?: boolean;
  resumeExistingTasks?: boolean;
  resumeOriginalArtifacts?: boolean;
  manualScansRespectTroubleshootingEnabled?: boolean;
  classifyFailure?(context: AlertTroubleshooterFailureContext): AlertTroubleshooterFailureDecision;
  outputSchema?: Record<string, unknown>;
  parseConfig(value: unknown): AlertTroubleshooterConfig | null;
  validateRecord?(record: AlertTroubleshooterRecord): void;
  resolveWorkspace?(
    record: AlertTroubleshooterRecord,
  ): { workspaceId: string; cwd: string } | undefined;
  matchesAlert(event: NormalizedLarkMessageEvent): boolean;
  scanMessages(input: {
    projectId: string;
    config: AlertTroubleshooterConfig;
    window: AlertScanWindow;
    cwd: string;
    trigger: Extract<AlertTroubleshooterTrigger, "schedule" | "manual_scan">;
    enqueueRecord?(record: AlertTroubleshooterRecord): void;
  }): Promise<NormalizedLarkMessageEvent[] | AlertScanResult>;
  recoverScannedMessage?(input: {
    config: AlertTroubleshooterConfig;
    cwd: string;
    messageId: string;
  }): Promise<NormalizedLarkMessageEvent | null>;
  buildDefaultPrompt(input: {
    config: AlertTroubleshooterConfig;
    trigger: AlertTroubleshooterTrigger;
    record: AlertTroubleshooterRecord;
    wikiTarget?: { spaceId: string; parentNodeToken: string };
  }): string;
  buildPromptAppendix?(input: {
    config: AlertTroubleshooterConfig;
    trigger: AlertTroubleshooterTrigger;
    record: AlertTroubleshooterRecord;
    wikiTarget?: { spaceId: string; parentNodeToken: string };
  }): string;
  parseCompletion?(message: string | null | undefined): AlertTroubleshooterCompletion;
  resolveCompletion?(
    input: AlertTroubleshooterCompletionContext,
  ): Promise<AlertTroubleshooterCompletion>;
  executeRecord?(
    input: AlertTroubleshooterRecordExecutionInput,
  ): Promise<AlertTroubleshooterRecordExecutionResult>;
}

export function buildScheduledAlertScanWindow(
  now: Date,
  config: AlertTroubleshooterConfig,
): AlertScanWindow {
  return {
    start: new Date(now.getTime() - config.schedule.lookbackMinutes * 60_000),
    end: new Date(now.getTime() - config.schedule.excludeRecentMinutes * 60_000),
  };
}

export function buildRealtimeAlertScanWindow(now: Date, eventTime: number | null): AlertScanWindow {
  const rawTimestamp = eventTime ?? now.getTime();
  const timestamp = rawTimestamp < 10_000_000_000 ? rawTimestamp * 1000 : rawTimestamp;
  const center = Math.min(timestamp, now.getTime());
  return {
    start: new Date(center - 10 * 60_000),
    end: new Date(Math.min(now.getTime(), center + 2 * 60_000)),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message : String(error);
}

function operationError(operation: string, error: unknown): Error {
  return new Error(`${operation}失败：${errorMessage(error)}`);
}

function nextRuntime(
  current: unknown,
  patch: Partial<AlertTroubleshooterRuntime>,
): AlertTroubleshooterRuntime {
  const base =
    typeof current === "object" && current !== null
      ? (current as Partial<AlertTroubleshooterRuntime>)
      : {};
  return {
    status: base.status ?? "idle",
    lastScanStartedAt: base.lastScanStartedAt ?? null,
    lastScanFinishedAt: base.lastScanFinishedAt ?? null,
    lastScanAuditFile: base.lastScanAuditFile ?? null,
    nextScanAt: base.nextScanAt ?? null,
    lastQueuePollAt: base.lastQueuePollAt ?? null,
    queuedCount: base.queuedCount ?? 0,
    activeRecordId: base.activeRecordId ?? null,
    lastError: base.lastError ?? null,
    activeAgentId: base.activeAgentId ?? null,
    lastTrigger: base.lastTrigger ?? null,
    lastListenerEventAt: base.lastListenerEventAt ?? null,
    lastListenerMatchedAt: base.lastListenerMatchedAt ?? null,
    lastListenerBotId: base.lastListenerBotId ?? null,
    lastListenerChatId: base.lastListenerChatId ?? null,
    lastListenerMessageId: base.lastListenerMessageId ?? null,
    ...patch,
  };
}

function renderPromptTemplate(template: string, variables: Record<string, string>): string {
  const missing = new Set<string>();
  const rendered = template.replace(TEMPLATE_PATTERN, (_match, name: string) => {
    const value = variables[name];
    if (value === undefined) {
      missing.add(name);
      return "";
    }
    return value;
  });
  if (missing.size > 0) {
    throw new Error(`处理提示词包含未知变量：${[...missing].join("、")}`);
  }
  return rendered;
}

async function projectVariables(input: {
  paseoHome: string;
  project: PersistedProjectRecord;
}): Promise<Record<string, string>> {
  const result = await readProjectConfigForProject(input);
  if (!result.ok) return {};
  return Object.fromEntries(
    Object.entries(result.config?.project?.variables ?? {}).map(([name, value]) => [
      alertTroubleshooterPromptVariableName(name),
      value,
    ]),
  );
}

export class ProjectAlertTroubleshooterManager {
  private readonly logger: pino.Logger;
  private readonly queueStore: AlertTroubleshooterQueueStore;
  private readonly activeRuns = new Map<string, Promise<void>>();
  private readonly activeScans = new Map<string, Promise<AlertManualScanSummary>>();
  private readonly lastScheduledRun = new Map<string, number>();
  private readonly lastTablePoll = new Map<string, number>();
  private readonly observedMessageIds = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private tickInFlight: Promise<void> | null = null;

  constructor(
    private readonly options: {
      paseoHome: string;
      definition: AlertTroubleshooterDefinition;
      pluginService: Pick<PluginService, "listAppProjects" | "configureApp"> &
        Partial<Pick<PluginService, "withAppConfiguration">>;
      projectRegistry: Pick<ProjectRegistry, "get">;
      assistantStore: Pick<AssistantStore, "get">;
      teamStore: Pick<TeamStore, "get">;
      recordStore: AlertTroubleshooterRecordStore;
      createAgent: BoundCreateAgentCommand;
      waitForAgentCompletion?: (agentId: string) => Promise<{ lastMessage: string | null } | void>;
      continueAgent?: (
        agentId: string,
        prompt: string,
        outputSchema?: Record<string, unknown>,
        env?: Record<string, string>,
      ) => Promise<{ lastMessage: string | null } | void>;
      cancelAgent?: (agentId: string) => Promise<void>;
      archiveAgent?: (agentId: string) => Promise<void>;
      createProjectWorkspace: (
        project: PersistedProjectRecord,
        title: string,
      ) => Promise<{ workspaceId: string; cwd: string }>;
      logger: pino.Logger;
      now?: () => Date;
      resolveTaskAuthBinding?: (config: AlertTroubleshooterConfig) => Promise<AlertTaskAuthBinding>;
      resolveTaskAuthProof?: (config: AlertTroubleshooterConfig) => Promise<AlertTaskAuthProof>;
      resolveTaskCommandEnvironment?: (
        config: AlertTroubleshooterConfig,
      ) => Promise<NodeJS.ProcessEnv>;
      originalTaskAuthBinding?: (
        task: AlertTroubleshooterTask,
      ) => Promise<AlertTaskAuthBinding | null>;
      taskDiagnostics?: Omit<AlertTaskDiagnosticsPorts, "peek" | "currentConfig">;
    },
  ) {
    this.logger = options.logger.child({ module: options.definition.logModule });
    this.queueStore = new AlertTroubleshooterQueueStore(
      options.paseoHome,
      options.definition.pluginId,
      () => this.now(),
    );
  }

  async start(): Promise<void> {
    if (this.timer) return;
    await this.requestTick();
    this.timer = setInterval(async () => await this.requestTick(), SCHEDULER_TICK_MS);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.tickInFlight) await this.tickInFlight;
    await Promise.allSettled(this.activeRuns.values());
    await Promise.allSettled(this.activeScans.values());
  }

  async observeIncomingMessage(botId: string, event: NormalizedLarkMessageEvent): Promise<void> {
    const matched = this.options.definition.matchesAlert(event);
    for (const state of await this.listConfiguredProjects()) {
      const config = this.readConfig(state);
      if (
        !config?.enabled ||
        !config.listenEnabled ||
        config.botId !== botId ||
        !config.chats.some((chat) => chat.chatId === event.chatId)
      ) {
        continue;
      }
      await this.updateRuntime(state, {
        lastListenerEventAt: this.now().toISOString(),
        lastListenerBotId: botId,
        lastListenerChatId: event.chatId,
        lastListenerMessageId: event.messageId,
      });
      if (!matched) continue;
      this.pruneObservedMessages();
      const dedupeKey = `${botId}:${event.messageId}`;
      if (this.observedMessageIds.has(dedupeKey)) continue;
      this.observedMessageIds.set(dedupeKey, this.now().getTime());
      await this.updateRuntime(state, {
        lastListenerMatchedAt: this.now().toISOString(),
      });
      await this.ingestMessage(state, config, "message", event);
      await this.queueProjectProcessing(state, config);
    }
  }

  async enqueueRecord(projectId: string, uniqueId: string): Promise<boolean> {
    const state = (await this.listConfiguredProjects()).find(
      (candidate) => candidate.projectId === projectId,
    );
    if (!state) throw new Error(`Project ${projectId} 未配置该自动排查插件`);
    const config = this.readConfig(state);
    if (!config?.enabled) throw new Error("自动排查未启用");
    const normalizedUniqueId = uniqueId.trim();
    if (!normalizedUniqueId) throw new Error("请输入多维表格 unique_id");
    if (await this.resumeTaskReference(state, config, { uniqueId: normalizedUniqueId }))
      return true;
    const explicitLocalStage = alertTroubleshooterLocalStage({
      recordId: localAlertTroubleshooterRecordId(normalizedUniqueId),
      uniqueId: normalizedUniqueId,
    });
    if (explicitLocalStage && explicitLocalStage !== "message_ingest") {
      await this.enqueueLocalStageRetry(projectId, normalizedUniqueId, config);
      await this.updateRuntime(state, {
        queuedCount: await this.queueStore.countQueued(projectId),
        lastError: null,
      });
      await this.queueProjectProcessing(state, config, true);
      return true;
    }
    const record = this.options.recordStore.getRecordByUniqueId
      ? await this.options.recordStore.getRecordByUniqueId({
          projectId,
          config,
          pluginId: this.options.definition.pluginId,
          uniqueId: normalizedUniqueId,
        })
      : await this.options.recordStore.getRecord({
          projectId,
          config,
          pluginId: this.options.definition.pluginId,
          recordId: normalizedUniqueId,
          tableDate: this.now().toISOString().slice(0, 10).replaceAll("-", ""),
        });
    if (!record && normalizedUniqueId.startsWith("message_id:")) {
      await this.enqueueLocalStageRetry(projectId, normalizedUniqueId, config);
      await this.updateRuntime(state, {
        queuedCount: await this.queueStore.countQueued(projectId),
        lastError: null,
      });
      await this.queueProjectProcessing(state, config, true);
      return true;
    }
    if (!record) throw new Error(`今天和昨天的归因记录中未找到 unique_id：${normalizedUniqueId}`);
    await this.enqueueTask(projectId, config, {
      recordId: record.recordId,
      uniqueId: record.uniqueId ?? `record_id:${record.recordId}`,
      resultId: record.resultId,
      tableDate: record.tableDate ?? this.now().toISOString().slice(0, 10).replaceAll("-", ""),
      messageId: record.messageId,
      trigger: "manual",
      force: true,
      resumeExisting: this.options.definition.resumeExistingTasks,
    });
    await this.updateRuntime(state, {
      queuedCount: await this.queueStore.countQueued(projectId),
      lastError: null,
    });
    await this.queueProjectProcessing(state, config, true);
    return true;
  }

  async scanNow(
    projectId: string,
    range: { lookbackMinutes: number; excludeRecentMinutes: number },
  ): Promise<AlertManualScanSummary> {
    if (
      !Number.isInteger(range.lookbackMinutes) ||
      range.lookbackMinutes < 1 ||
      range.lookbackMinutes > 10_080
    ) {
      throw new Error("扫描范围必须是 1 到 10080 之间的整数分钟");
    }
    if (
      !Number.isInteger(range.excludeRecentMinutes) ||
      range.excludeRecentMinutes < 0 ||
      range.excludeRecentMinutes >= range.lookbackMinutes
    ) {
      throw new Error("排除最近必须是非负整数，并且小于扫描范围");
    }
    const state = (await this.listConfiguredProjects()).find(
      (candidate) => candidate.projectId === projectId,
    );
    if (!state) throw new Error(`Project ${projectId} 未配置该自动排查插件`);
    const config = this.readConfig(state);
    if (!config?.enabled) throw new Error("自动排查未启用");
    const now = this.now();
    const allowWhenDisabled = !this.options.definition.manualScansRespectTroubleshootingEnabled;
    const summary = await this.scanProject(state, config, now, {
      trigger: "manual_scan",
      window: {
        start: new Date(now.getTime() - range.lookbackMinutes * 60_000),
        end: new Date(now.getTime() - range.excludeRecentMinutes * 60_000),
      },
      allowTablePollWhenDisabled: allowWhenDisabled,
    });
    await this.queueProjectProcessing(state, config, allowWhenDisabled);
    return summary;
  }

  async enqueueResultId(projectId: string, resultId: string): Promise<boolean> {
    const state = (await this.listConfiguredProjects()).find(
      (candidate) => candidate.projectId === projectId,
    );
    if (!state) throw new Error(`Project ${projectId} 未配置该自动排查插件`);
    const config = this.readConfig(state);
    if (!config?.enabled) throw new Error("自动排查未启用");
    const normalizedResultId = resultId.trim().replace(/^result_id\s*[:=：]\s*/iu, "");
    if (!normalizedResultId) throw new Error("请输入 Bamboo result_id");
    if (await this.resumeTaskReference(state, config, { resultId: normalizedResultId }))
      return true;
    if (!this.options.recordStore.upsertManualResult) {
      throw new Error("当前自动排查插件不支持按 result_id 调试");
    }
    const record = await this.options.recordStore.upsertManualResult({
      config,
      projectId,
      pluginId: this.options.definition.pluginId,
      resultId: normalizedResultId,
    });
    await this.enqueueTask(projectId, config, {
      recordId: record.recordId,
      uniqueId: record.uniqueId,
      resultId: normalizedResultId,
      tableDate: record.tableDate,
      messageId: record.messageId,
      trigger: "manual",
      force: true,
      resumeExisting: this.options.definition.resumeExistingTasks,
    });
    await this.updateRuntime(state, {
      queuedCount: await this.queueStore.countQueued(projectId),
      lastError: null,
    });
    await this.queueProjectProcessing(state, config, true);
    return true;
  }

  async listTasks(projectId: string): Promise<AlertTroubleshooterTask[]> {
    return await this.queueStore.list(projectId);
  }

  async inspectTask(projectId: string, taskId: string, validateResource = false) {
    if (!this.options.taskDiagnostics) throw new Error("任务授权诊断运行时尚未就绪");
    let progressPlugin: "bamboo" | "argos" | undefined;
    if (this.options.definition.pluginId === "bamboo-reconciliation-troubleshooter")
      progressPlugin = "bamboo";
    if (this.options.definition.pluginId === "argos-alert-troubleshooter") progressPlugin = "argos";
    const diagnostics = new AlertTaskAuthDiagnostics({
      ...this.options.taskDiagnostics,
      progressPlugin,
      originalBinding: this.options.originalTaskAuthBinding,
      peek: (project, task) => this.queueStore.peek(project, task),
      currentConfig: async (project) => {
        const state = (await this.listConfiguredProjects()).find(
          (item) => item.projectId === project,
        );
        return state ? this.readConfig(state) : null;
      },
    });
    return diagnostics.inspect(projectId, taskId, validateResource);
  }

  private async captureTaskMetadata(config: AlertTroubleshooterConfig) {
    let originalAuth = unknownTaskAuth();
    try {
      const binding = await this.options.resolveTaskAuthBinding?.(config);
      if (binding) originalAuth = { ...binding, source: "task_creation" };
    } catch {
      // Configuration failure is itself a task; its unknown original identity stays unknown.
    }
    return { originalAuth, originalResources: originalTaskResources(config.attributionRecordRoot) };
  }

  private async resumeTaskReference(
    state: PluginAppState,
    config: AlertTroubleshooterConfig,
    reference: { uniqueId?: string; resultId?: string },
  ): Promise<boolean> {
    if (!state.projectId || !this.options.definition.resumeExistingTasks) return false;
    const task = await this.queueStore.peekByReference(state.projectId, reference);
    if (!task) return false;
    await this.configForOriginalTask(state.projectId, config, task);
    await this.queueStore.enqueue(state.projectId, {
      ...task,
      trigger: "manual",
      force: true,
      resumeExisting: true,
    });
    await this.updateRuntime(state, {
      queuedCount: await this.queueStore.countQueued(state.projectId),
      lastError: null,
    });
    await this.queueProjectProcessing(state, config, true);
    return true;
  }

  private async enqueueTask(
    projectId: string,
    config: AlertTroubleshooterConfig,
    input: Parameters<AlertTroubleshooterQueueStore["enqueue"]>[1],
  ) {
    return this.queueStore.enqueue(projectId, {
      ...input,
      ...(await this.captureTaskMetadata(config)),
    });
  }

  private async recordTaskFailure(
    projectId: string,
    config: AlertTroubleshooterConfig,
    input: Parameters<AlertTroubleshooterQueueStore["recordFailure"]>[1],
  ) {
    return this.queueStore.recordFailure(projectId, {
      ...input,
      ...(await this.captureTaskMetadata(config)),
    });
  }

  private async assertTaskAuthBinding(
    config: AlertTroubleshooterConfig,
    task: AlertTroubleshooterTask,
    preparedBinding?: AlertTaskAuthBinding,
  ) {
    if (!this.options.resolveTaskAuthBinding) return null;
    const original = task.originalAuth ?? (await this.options.originalTaskAuthBinding?.(task));
    if (!original || !hasKnownTaskIdentity(original))
      throw new AlertTroubleshooterPendingError(
        "[authorization] 原任务身份未知，不能借用当前 Project 接入",
        "task_original_identity_unknown",
      );
    let current: AlertTaskAuthBinding;
    try {
      current = preparedBinding ?? (await this.options.resolveTaskAuthBinding(config));
    } catch {
      throw new AlertTroubleshooterPendingError(
        "[authorization] 原任务接入当前不可用",
        "task_current_identity_unavailable",
      );
    }
    if (taskAuthMismatches(original, current).length)
      throw new AlertTroubleshooterPendingError(
        "[authorization] 当前接入与原任务身份不一致，已阻止业务写入",
        "task_identity_mismatch",
      );
    return current;
  }

  async pauseTasks(projectId: string, taskIds: readonly string[]): Promise<string[]> {
    const paused = await this.queueStore.pause(projectId, taskIds);
    await Promise.allSettled(
      paused.flatMap((task) =>
        task.agentId && this.options.cancelAgent ? [this.options.cancelAgent(task.agentId)] : [],
      ),
    );
    for (const task of paused) {
      try {
        await this.persistTaskPause(projectId, task);
      } catch {
        // Local pause is settled even when its optional business write is unavailable.
      }
    }
    return paused.map((task) => task.id);
  }

  private async persistTaskPause(
    projectId: string,
    item: AlertTroubleshooterQueueItem,
  ): Promise<void> {
    if (
      !this.options.resolveTaskAuthBinding ||
      !this.options.resolveTaskAuthProof ||
      !this.options.pluginService.withAppConfiguration ||
      alertTroubleshooterLocalStage(item)
    )
      return;
    await this.options.pluginService.withAppConfiguration(
      this.options.definition.pluginId,
      this.options.definition.appId,
      projectId,
      async (state) => {
        const config = this.readConfig(state);
        if (!config) return null;
        const proof = await this.options.resolveTaskAuthProof!(config);
        await this.assertTaskAuthBinding(config, item, proof.binding);
        return { config: this.configWithOriginalResource(config, item), proof };
      },
      async (state, prepared) => {
        const current = this.readConfig(state);
        if (
          !prepared ||
          !current ||
          !isDeepStrictEqual(this.configWithOriginalResource(current, item), prepared.config)
        )
          return null;
        return this.queueStore.withPausedAttempt(projectId, item, (task) => ({
          // Credential owners can change during either final read. Check without an await.
          completion: prepared.proof.isCurrent()
            ? this.options.recordStore.markPaused({
                config: prepared.config,
                pluginId: this.options.definition.pluginId,
                recordId: task.recordId,
                tableDate: task.tableDate,
              })
            : Promise.resolve(),
        }));
      },
    );
  }

  async deleteTasks(projectId: string, taskIds: readonly string[]): Promise<string[]> {
    const tasks = (await this.queueStore.list(projectId)).filter(
      (task) => taskIds.includes(task.id) && task.status === "running",
    );
    await Promise.allSettled(
      tasks.flatMap((task) =>
        task.agentId && this.options.cancelAgent ? [this.options.cancelAgent(task.agentId)] : [],
      ),
    );
    return (await this.queueStore.deleteMany(projectId, taskIds)).map((task) => task.id);
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private readConfig(state: PluginAppState): AlertTroubleshooterConfig | null {
    return this.options.definition.parseConfig(state.data[this.options.definition.configDataKey]);
  }

  private async listConfiguredProjects(): Promise<PluginAppState[]> {
    try {
      return await this.options.pluginService.listAppProjects(
        this.options.definition.pluginId,
        this.options.definition.appId,
      );
    } catch {
      return [];
    }
  }

  private async requestTick(): Promise<void> {
    if (this.tickInFlight) return;
    const tick = this.tick().finally(() => {
      if (this.tickInFlight === tick) this.tickInFlight = null;
    });
    this.tickInFlight = tick;
  }

  private async tick(): Promise<void> {
    const now = this.now();
    for (const state of await this.listConfiguredProjects()) {
      const config = this.readConfig(state);
      if (!config?.enabled || !state.projectId) continue;
      try {
        await this.queueStore.promoteDueRetries(state.projectId, {
          intervalMinutes: config.queuePollIntervalMinutes,
          maxAutomaticRetries: this.options.definition.maxAutomaticRetries ?? 0,
        });
        if (config.schedule.enabled && this.isScanDue(state, config, now)) {
          this.lastScheduledRun.set(state.projectId, now.getTime());
          await this.scanProject(state, config, now);
        }
        if (
          config.troubleshootingEnabled &&
          (await this.queueStore.countQueued(state.projectId)) === 0 &&
          this.isTablePollDue(state, config, now)
        ) {
          await this.pollUnclaimedRecords(state, config);
        }
        await this.queueProjectProcessing(state, config);
      } catch (error) {
        this.logger.warn(
          { err: error, projectId: state.projectId },
          "Alert troubleshooting scheduler tick failed",
        );
        await this.updateRuntime(state, { status: "error", lastError: errorMessage(error) });
      }
    }
  }

  private isScanDue(state: PluginAppState, config: AlertTroubleshooterConfig, now: Date): boolean {
    const runtime = state.data[this.options.definition.runtimeDataKey] as
      | Partial<AlertTroubleshooterRuntime>
      | undefined;
    return isAlertTroubleshooterActionDue({
      now,
      intervalMinutes: config.schedule.intervalMinutes,
      inMemoryTimestamp: this.lastScheduledRun.get(state.projectId ?? ""),
      persistedTimestamp: runtime?.lastScanStartedAt,
    });
  }

  private isTablePollDue(
    state: PluginAppState,
    config: AlertTroubleshooterConfig,
    now: Date,
  ): boolean {
    const runtime = state.data[this.options.definition.runtimeDataKey] as
      | Partial<AlertTroubleshooterRuntime>
      | undefined;
    return isAlertTroubleshooterActionDue({
      now,
      intervalMinutes: config.queuePollIntervalMinutes,
      inMemoryTimestamp: this.lastTablePoll.get(state.projectId ?? ""),
      persistedTimestamp: runtime?.lastQueuePollAt,
    });
  }

  private async scanProject(
    state: PluginAppState,
    config: AlertTroubleshooterConfig,
    now: Date,
    options: AlertScanExecutionOptions = {},
  ): Promise<AlertManualScanSummary> {
    if (!this.options.definition.serializeScansWithExecution || !state.projectId) {
      return await this.scanProjectUnlocked(state, config, now, options);
    }
    const projectId = state.projectId;
    if (this.activeScans.has(projectId))
      throw new Error("当前 Project 已有群扫描任务，请等待该任务完成");
    const run = options.fromQueue ? undefined : this.activeRuns.get(projectId);
    // Install the scan guard before yielding; realtime ingestion may still enqueue
    // requests but cannot start a competing claim while this scan prepares.
    const scan = Promise.resolve().then(async () => {
      await run;
      return await this.scanProjectUnlocked(state, config, now, options);
    });
    this.activeScans.set(projectId, scan);
    try {
      return await scan;
    } finally {
      this.activeScans.delete(projectId);
    }
  }

  private async scanProjectUnlocked(
    state: PluginAppState,
    config: AlertTroubleshooterConfig,
    now: Date,
    options: AlertScanExecutionOptions = {},
  ): Promise<AlertManualScanSummary> {
    if (!state.projectId) throw new Error("自动排查项目缺少 Project ID");
    const project = await this.options.projectRegistry.get(state.projectId);
    if (!project || project.archivedAt) throw new Error(`Project ${state.projectId} 不存在`);
    const source = resolveProjectSourceDirectory({ paseoHome: this.options.paseoHome, project });
    const trigger = options.trigger ?? "schedule";
    const window = options.window ?? buildScheduledAlertScanWindow(now, config);
    await this.updateRuntime(state, {
      status: "scanning",
      lastScanStartedAt: now.toISOString(),
      lastError: null,
      lastTrigger: trigger,
    });
    let scanResult: AlertScanResult;
    try {
      const result = await this.options.definition.scanMessages({
        projectId: state.projectId,
        config,
        window,
        cwd: source.path,
        trigger,
        enqueueRecord: async (record) => {
          await this.enqueueTask(state.projectId!, config, {
            recordId: record.recordId,
            uniqueId: record.uniqueId,
            resultId: record.resultId,
            tableDate: record.tableDate,
            messageId: record.messageId,
            trigger,
            matchedCount: 1,
          });
        },
      });
      scanResult = Array.isArray(result) ? { events: result, failures: [] } : result;
    } catch (error) {
      const failure = operationError("扫描飞书群消息", error);
      if (options.persistStageFailures !== false) {
        await this.recordTaskFailure(state.projectId, config, {
          uniqueId: `scan:${now.toISOString()}`,
          trigger,
          error: failure.message,
        });
      }
      throw failure;
    }
    const partialFailures = await this.recordScanFailures(
      state,
      config,
      scanResult,
      trigger,
      now,
      options,
    );
    const matchedEvents = scanResult.events.filter((event) =>
      this.options.definition.matchesAlert(event),
    );
    for (const event of matchedEvents) {
      try {
        await this.ingestMessage(
          state,
          config,
          trigger,
          event,
          matchedEvents.length || 1,
          options.persistStageFailures !== false,
        );
      } catch (error) {
        partialFailures.push(errorMessage(error));
        this.logger.warn(
          { err: error, projectId: state.projectId, messageId: event.messageId },
          "Alert scan message ingestion failed; continuing with remaining messages",
        );
      }
    }
    await this.enqueueScanRecords(state, config, scanResult, trigger);
    if (!scanResult.skipTablePoll) {
      await this.pollUnclaimedRecords(state, config, {
        persistStageFailures: options.persistStageFailures,
        allowWhenDisabled: options.allowTablePollWhenDisabled,
      });
    }
    await this.updateRuntime(state, {
      status: "idle",
      lastScanFinishedAt: this.now().toISOString(),
      lastScanAuditFile: scanResult.auditFile ?? null,
      nextScanAt: this.nextScanAt(config),
      queuedCount: await this.queueStore.countQueued(state.projectId),
      lastError: null,
    });
    if (options.throwOnPartialFailure && partialFailures.length > 0) {
      throw new Error(partialFailures.join("\n"));
    }
    return {
      matchedCount: scanResult.matchedCount ?? matchedEvents.length,
      failureCount: partialFailures.length,
      auditFile: scanResult.auditFile ?? null,
    };
  }

  private async recordScanFailures(
    state: PluginAppState,
    config: AlertTroubleshooterConfig,
    scanResult: AlertScanResult,
    trigger: AlertTroubleshooterQueueTrigger,
    now: Date,
    options: AlertScanExecutionOptions,
  ): Promise<string[]> {
    const partialFailures: string[] = [];
    for (const failure of scanResult.failures) {
      const message = `扫描飞书群 ${failure.chatName ?? failure.chatId} 失败：${failure.error}`;
      partialFailures.push(message);
      if (options.persistStageFailures !== false && !scanResult.failuresHandled) {
        await this.recordTaskFailure(state.projectId!, config, {
          uniqueId: `scan:${failure.chatId}:${now.toISOString()}`,
          trigger,
          error: message,
        });
      }
    }
    return partialFailures;
  }

  private async enqueueScanRecords(
    state: PluginAppState,
    config: AlertTroubleshooterConfig,
    scanResult: AlertScanResult,
    trigger: AlertTroubleshooterQueueTrigger,
  ): Promise<void> {
    for (const record of scanResult.records ?? []) {
      await this.enqueueTask(state.projectId!, config, {
        recordId: record.recordId,
        uniqueId: record.uniqueId,
        resultId: record.resultId,
        tableDate: record.tableDate,
        messageId: record.messageId,
        trigger,
        matchedCount: Math.max(1, scanResult.matchedCount ?? 1),
      });
    }
  }

  private async ingestMessage(
    state: PluginAppState,
    config: AlertTroubleshooterConfig,
    trigger: AlertTroubleshooterQueueTrigger,
    event: NormalizedLarkMessageEvent,
    matchedCount = 1,
    persistStageFailure = true,
  ): Promise<AlertTroubleshooterRecord | null> {
    if (!state.projectId) return null;
    await this.updateRuntime(state, { status: "ingesting", lastError: null, lastTrigger: trigger });
    let record: AlertTroubleshooterRecord;
    try {
      record = await this.options.recordStore.upsertMessage({
        config,
        projectId: state.projectId,
        pluginId: this.options.definition.pluginId,
        trigger,
        event,
      });
    } catch (error) {
      const failure = operationError("写入日报多维表格", error);
      if (persistStageFailure) {
        await this.recordTaskFailure(state.projectId, config, {
          uniqueId: `message_id:${event.messageId}`,
          messageId: event.messageId,
          trigger,
          matchedCount,
          error: failure.message,
        });
      }
      throw failure;
    }
    await this.enqueueTask(state.projectId, config, {
      recordId: record.recordId,
      uniqueId: record.uniqueId ?? `record_id:${record.recordId}`,
      resultId: record.resultId,
      tableDate: record.tableDate ?? this.now().toISOString().slice(0, 10).replaceAll("-", ""),
      messageId: record.messageId,
      trigger,
      matchedCount,
    });
    await this.updateRuntime(state, {
      status: "idle",
      queuedCount: await this.queueStore.countQueued(state.projectId),
    });
    return record;
  }

  private async pollUnclaimedRecords(
    state: PluginAppState,
    config: AlertTroubleshooterConfig,
    options: {
      persistStageFailures?: boolean;
      allowWhenDisabled?: boolean;
    } = {},
  ): Promise<void> {
    if (!state.projectId || (!config.troubleshootingEnabled && !options.allowWhenDisabled)) return;
    const pollStartedAt = this.now();
    this.lastTablePoll.set(state.projectId, pollStartedAt.getTime());
    await this.updateRuntime(state, {
      status: "polling",
      lastQueuePollAt: pollStartedAt.toISOString(),
      lastError: null,
    });
    let records: AlertTroubleshooterRecord[];
    try {
      records = await this.options.recordStore.listUnclaimed({
        config,
        projectId: state.projectId,
        pluginId: this.options.definition.pluginId,
        limit: TABLE_POLL_BATCH_SIZE,
      });
    } catch (error) {
      const failedAt = this.now();
      const failure = operationError("读取或创建日报多维表格", error);
      if (options.persistStageFailures !== false) {
        await this.recordTaskFailure(state.projectId, config, {
          uniqueId: `table_poll:${failedAt.toISOString()}`,
          trigger: "table",
          error: failure.message,
        });
      }
      throw failure;
    }
    for (const record of records) {
      await this.enqueueTask(state.projectId, config, {
        recordId: record.recordId,
        uniqueId: record.uniqueId ?? `record_id:${record.recordId}`,
        resultId: record.resultId,
        tableDate: record.tableDate ?? this.now().toISOString().slice(0, 10).replaceAll("-", ""),
        messageId: record.messageId,
        trigger: "table",
      });
    }
    await this.updateRuntime(state, {
      status: "idle",
      lastQueuePollAt: this.now().toISOString(),
      queuedCount: await this.queueStore.countQueued(state.projectId),
    });
  }

  private async queueProjectProcessing(
    state: PluginAppState,
    config: AlertTroubleshooterConfig,
    allowManualWhenDisabled = false,
  ): Promise<void> {
    if (
      !state.projectId ||
      (!config.troubleshootingEnabled && !allowManualWhenDisabled) ||
      this.activeRuns.has(state.projectId) ||
      this.activeScans.has(state.projectId)
    ) {
      return;
    }
    const run = this.consumeQueue(state, config, allowManualWhenDisabled)
      .catch((error) => {
        this.logger.warn(
          { err: error, projectId: state.projectId },
          "Alert troubleshooting queue consumer failed",
        );
      })
      .finally(() => {
        if (state.projectId) this.activeRuns.delete(state.projectId);
      });
    this.activeRuns.set(state.projectId, run);
  }

  private async consumeQueue(
    state: PluginAppState,
    config: AlertTroubleshooterConfig,
    allowManualWhenDisabled = false,
  ): Promise<void> {
    if (!state.projectId) return;
    let manualOnly = !config.troubleshootingEnabled && allowManualWhenDisabled;
    const manualTriggers: AlertTroubleshooterQueueTrigger[] = this.options.definition
      .manualScansRespectTroubleshootingEnabled
      ? ["manual"]
      : ["manual", "manual_scan"];
    const maxAutomaticRetries = this.options.definition.maxAutomaticRetries ?? 0;
    let currentConfig = config;
    let item = await this.queueStore.claimNext(
      state.projectId,
      manualOnly
        ? {
            triggers: manualTriggers,
            maxAutomaticRetries,
          }
        : { maxAutomaticRetries },
    );
    while (
      item &&
      (currentConfig.troubleshootingEnabled ||
        item.trigger === "manual" ||
        item.trigger === "manual_scan")
    ) {
      await this.processQueueItem(state, currentConfig, item);
      const latest = (await this.listConfiguredProjects()).find(
        (candidate) => candidate.projectId === state.projectId,
      );
      const latestConfig = latest ? this.readConfig(latest) : null;
      if (!latestConfig?.enabled) break;
      currentConfig = latestConfig;
      if (!currentConfig.troubleshootingEnabled && !manualOnly) {
        if (!this.options.definition.resumeExistingTasks) break;
        // An explicit resume may have arrived while this consumer was still
        // settling the old attempt. Drain manual work without restarting it.
        manualOnly = true;
      }
      item = await this.queueStore.claimNext(
        state.projectId,
        manualOnly
          ? {
              triggers: manualTriggers,
              maxAutomaticRetries,
            }
          : { maxAutomaticRetries },
      );
    }
    await this.updateRuntime(state, {
      status: "idle",
      queuedCount: await this.queueStore.countQueued(state.projectId),
      activeRecordId: null,
    });
  }

  private async processQueueItem(
    state: PluginAppState,
    config: AlertTroubleshooterConfig,
    item: AlertTroubleshooterQueueItem,
  ): Promise<void> {
    if (!state.projectId) return;
    let activeItem = item;
    const createdAgentIds = new Set<string>();
    if (this.options.definition.resumeExistingTasks && item.agentId)
      createdAgentIds.add(item.agentId);
    try {
      const localStage = alertTroubleshooterLocalStage(activeItem);
      if (localStage) {
        const recoveredItem = await this.processLocalStageQueueItem(
          state,
          config,
          activeItem,
          localStage,
        );
        if (!recoveredItem) return;
        activeItem = recoveredItem;
      }
      config = await this.configForOriginalTask(state.projectId, config, activeItem);
      const originalContext = this.originalTaskExecutionContext(activeItem);
      if (!state.defaultAgent) throw new Error("自动排查项目未配置 Provider 和模型");
      const project = await this.options.projectRegistry.get(state.projectId);
      await this.assertQueueItemRunning(state.projectId, activeItem);
      if (!project || project.archivedAt) throw new Error(`Project ${state.projectId} 不存在`);
      const resolved = await this.resolveQueueRecord(state.projectId, config, activeItem);
      activeItem = resolved.item;
      await this.assertQueueItemRunning(state.projectId, activeItem);
      const record = resolved.record;
      this.options.definition.validateRecord?.(record);
      await this.claimTaskUnlessResuming({
        projectId: state.projectId,
        config,
        item: activeItem,
        originalContext,
      });
      await this.assertQueueItemRunning(state.projectId, activeItem);
      await this.updateRuntime(state, {
        status: "troubleshooting",
        activeRecordId: activeItem.recordId,
        lastTrigger: activeItem.trigger,
        lastError: null,
      });
      await this.assertQueueItemRunning(state.projectId, activeItem);
      const workspace = await this.resolveTaskWorkspace(project, record, activeItem);
      await this.assertQueueItemRunning(state.projectId, activeItem);
      const executionContext =
        originalContext ??
        (await this.options.recordStore.resolveExecutionContext?.({
          projectId: state.projectId,
          recordId: record.recordId,
          config,
          pluginId: this.options.definition.pluginId,
          tableDate: activeItem.tableDate,
        }));
      await this.assertQueueItemRunning(state.projectId, activeItem);
      const wikiTarget =
        executionContext?.wikiTarget ??
        (await this.options.recordStore.resolveWikiTarget?.({
          config,
          pluginId: this.options.definition.pluginId,
          tableDate: activeItem.tableDate,
        }));
      await this.assertQueueItemRunning(state.projectId, activeItem);
      const prompt = await this.buildPrompt(
        config,
        state,
        project,
        record,
        activeItem.trigger,
        wikiTarget,
      );
      await this.assertQueueItemRunning(state.projectId, activeItem);
      await this.queueStore.attachExecutionMetadata(state.projectId, activeItem.id, {
        workspaceId: workspace.workspaceId,
        workspaceCwd: workspace.cwd,
        recordWorkflowRefs: executionContext?.closeContext,
      });
      const launchAgent = async (stage: AlertTroubleshooterAgentStageInput) =>
        await this.launchAgentStage({
          config,
          state,
          item: activeItem,
          workspace,
          stage,
          onAgentCreated: (agentId) => createdAgentIds.add(agentId),
        });
      const continueAgent = async (
        agentId: string,
        continuation: AlertTroubleshooterAgentContinuationInput,
      ) =>
        await this.continueAgentStage({
          config,
          state,
          item: activeItem,
          agentId,
          continuation,
        });
      const execution = await this.executeRecord({
        config,
        state,
        project,
        record,
        item: activeItem,
        workspace,
        wikiTarget,
        closeContext: executionContext?.closeContext,
        prompt,
        launchAgent,
        continueAgent,
        acceptOriginalResources: async (resources) => {
          await this.queueStore.attachExecutionMetadata(state.projectId!, activeItem.id, resources);
        },
        beforeBusinessWrite: () => this.refreshTaskBusinessAccess(state.projectId!, activeItem),
      });
      if (!(await this.isQueueItemRunning(state.projectId, activeItem))) return;
      const { agentId, completion } = execution;
      if (!execution.persistenceHandled) {
        await this.assertQueueItemRunning(state.projectId, activeItem);
        await this.assertTaskAuthBinding(config, activeItem);
        await this.persistCompletion({ config, item: activeItem, agentId, completion });
      }
      await this.assertQueueItemRunning(state.projectId, activeItem);
      await this.queueStore.complete(
        state.projectId,
        activeItem.id,
        agentId,
        completion.status,
        execution.completionWarning,
        execution.report,
      );
      await this.updateRuntime(state, {
        status: "idle",
        lastScanFinishedAt: this.now().toISOString(),
        nextScanAt: this.nextScanAt(config),
        queuedCount: await this.queueStore.countQueued(state.projectId),
        activeRecordId: null,
        activeAgentId: agentId,
        lastError: null,
      });
    } catch (error) {
      await this.handleQueueItemFailure({ state, config, item: activeItem, error });
    } finally {
      await this.archiveTaskAgentsIfConfigured({
        state,
        config,
        item: activeItem,
        agentIds: createdAgentIds,
      });
    }
  }

  private async configForOriginalTask(
    projectId: string,
    config: AlertTroubleshooterConfig,
    item: AlertTroubleshooterQueueItem,
  ): Promise<AlertTroubleshooterConfig> {
    const binding = await this.assertTaskAuthBinding(config, item);
    const originalConfig = this.configWithOriginalResource(config, item);
    if (binding)
      await this.queueStore.attachExecutionMetadata(
        projectId,
        item.id,
        {},
        binding.credentialRevision,
      );
    return originalConfig;
  }

  private originalTaskExecutionContext(item: AlertTroubleshooterQueueItem) {
    return this.options.definition.resumeOriginalArtifacts ? originalArgosTaskContext(item) : null;
  }

  private async claimTaskUnlessResuming(input: {
    projectId: string;
    config: AlertTroubleshooterConfig;
    item: AlertTroubleshooterQueueItem;
    originalContext: ReturnType<typeof originalArgosTaskContext>;
  }): Promise<void> {
    if (input.originalContext) return;
    await this.options.recordStore.markRunning({
      config: input.config,
      pluginId: this.options.definition.pluginId,
      recordId: input.item.recordId,
      tableDate: input.item.tableDate,
      claimId: `${this.options.definition.pluginId}:${input.projectId}`,
    });
  }

  private configWithOriginalResource(
    config: AlertTroubleshooterConfig,
    item: AlertTroubleshooterTask,
  ): AlertTroubleshooterConfig {
    const resource = item.originalResources?.attributionRecordRoot;
    if (
      !resource ||
      originalTaskResources(resource.url).attributionRecordRoot?.nodeToken !== resource.nodeToken
    )
      throw new AlertTroubleshooterPendingError(
        "[authorization] 原任务资源未知，不能借用当前 Project 目录",
        "task_original_resource_unknown",
      );
    return { ...config, attributionRecordRoot: resource.url };
  }

  private async resolveTaskWorkspace(
    project: PersistedProjectRecord,
    record: AlertTroubleshooterRecord,
    item: AlertTroubleshooterQueueItem,
  ): Promise<{ workspaceId: string; cwd: string }> {
    const resources = item.originalResources;
    if (resources?.workspaceId && resources.workspaceCwd) {
      return { workspaceId: resources.workspaceId, cwd: resources.workspaceCwd };
    }
    return (
      this.options.definition.resolveWorkspace?.(record) ??
      this.options.createProjectWorkspace(
        project,
        `${this.options.definition.agentTitle} · ${this.now().toLocaleString("zh-CN")}`,
      )
    );
  }

  private async refreshTaskBusinessAccess(
    projectId: string,
    item: AlertTroubleshooterQueueItem,
  ): Promise<NodeJS.ProcessEnv | undefined> {
    await this.assertQueueItemRunning(projectId, item);
    const config = await this.latestTaskConfig(projectId, item);
    const current = await this.assertTaskAuthBinding(config, item);
    if (current)
      await this.queueStore.attachExecutionMetadata(
        projectId,
        item.id,
        {},
        current.credentialRevision,
      );
    return this.options.resolveTaskCommandEnvironment?.(config);
  }

  private async isQueueItemRunning(
    projectId: string,
    item: AlertTroubleshooterQueueItem,
  ): Promise<boolean> {
    const task = await this.queueStore.get(projectId, item.id);
    // Resume reuses the task ID; queued status invalidates the old attempt before
    // claimNext increments attempts for the retry.
    return task?.status === "running" && task.attempts === item.attempts;
  }

  private async assertQueueItemRunning(
    projectId: string,
    item: AlertTroubleshooterQueueItem,
  ): Promise<void> {
    if (!(await this.isQueueItemRunning(projectId, item))) {
      throw new Error(`自动排查任务已停止：${item.id}`);
    }
    await this.latestTaskConfig(projectId, item);
  }

  private async latestTaskConfig(
    projectId: string,
    item: AlertTroubleshooterQueueItem,
  ): Promise<AlertTroubleshooterConfig> {
    const state = (await this.listConfiguredProjects()).find(
      (candidate) => candidate.projectId === projectId,
    );
    const config = state ? this.readConfig(state) : null;
    if (!config)
      throw new AlertTroubleshooterPendingError(
        "[authorization] 原任务接入当前不可用",
        "task_current_identity_unavailable",
      );
    if (alertTroubleshooterLocalStage(item)) return config;
    await this.assertTaskAuthBinding(config, item);
    return this.configWithOriginalResource(config, item);
  }

  private async archiveTaskAgentsIfConfigured(input: {
    state: PluginAppState;
    config: AlertTroubleshooterConfig;
    item: AlertTroubleshooterQueueItem;
    agentIds: ReadonlySet<string>;
  }): Promise<void> {
    if (!input.state.projectId) return;
    const task = await this.queueStore.get(input.state.projectId, input.item.id);
    if (task?.attempts !== input.item.attempts) return;
    await archiveAlertTroubleshooterAgents({
      enabled:
        this.options.definition.supportsAgentAutoArchive === true &&
        input.config.autoArchiveAgents &&
        !(
          this.options.definition.resumeExistingTasks &&
          (task?.status === "pending" || task?.status === "failed")
        ),
      status: task?.status ?? null,
      agentIds: input.agentIds,
      archiveAgent: this.options.archiveAgent,
      logger: this.logger,
      queueItemId: input.item.id,
    });
  }

  private async processLocalStageQueueItem(
    state: PluginAppState,
    config: AlertTroubleshooterConfig,
    item: AlertTroubleshooterQueueItem,
    stage: AlertTroubleshooterLocalStage,
  ): Promise<AlertTroubleshooterQueueItem | null> {
    if (!state.projectId) return null;
    if (stage === "table_poll") {
      await this.pollUnclaimedRecords(state, config, {
        persistStageFailures: false,
        allowWhenDisabled: true,
      });
    } else if (stage === "scan") {
      await this.scanProject(state, config, this.now(), {
        fromQueue: true,
        persistStageFailures: false,
        throwOnPartialFailure: true,
        allowTablePollWhenDisabled: true,
      });
    } else {
      const project = await this.options.projectRegistry.get(state.projectId);
      await this.assertQueueItemRunning(state.projectId, item);
      if (!project || project.archivedAt) throw new Error(`Project ${state.projectId} 不存在`);
      const source = resolveProjectSourceDirectory({ paseoHome: this.options.paseoHome, project });
      const messageId = item.messageId ?? item.uniqueId.replace(/^message_id:/u, "");
      const recoveredEvent = this.options.definition.recoverScannedMessage
        ? await this.options.definition.recoverScannedMessage({
            config,
            cwd: source.path,
            messageId,
          })
        : null;
      await this.assertQueueItemRunning(state.projectId, item);
      let record: AlertTroubleshooterRecord | null = null;
      if (recoveredEvent) {
        record = await this.ingestMessage(
          state,
          config,
          item.trigger,
          recoveredEvent,
          item.matchedCount,
          false,
        );
      } else if (this.options.definition.recoverScannedMessage) {
        throw new Error(
          `未能从扫描审计恢复目标消息 ${messageId}，无法重试写入归因记录表，任务未完成`,
        );
      } else {
        await this.scanProject(state, config, this.now(), {
          fromQueue: true,
          persistStageFailures: false,
          throwOnPartialFailure: true,
          allowTablePollWhenDisabled: true,
        });
        record = await this.options.recordStore.getRecordByUniqueId({
          config,
          pluginId: this.options.definition.pluginId,
          uniqueId: item.uniqueId,
        });
      }
      await this.assertQueueItemRunning(state.projectId, item);
      if (!record) {
        throw new Error(
          `重试写入日报多维表格后仍无法按 unique_id ${item.uniqueId} 读回记录，任务未完成`,
        );
      }
      return (
        (await this.queueStore.replaceRecordReference(state.projectId, item.id, {
          recordId: record.recordId,
          uniqueId: record.uniqueId,
          resultId: record.resultId,
          tableDate: record.tableDate,
          messageId: record.messageId,
        })) ?? item
      );
    }
    await this.assertQueueItemRunning(state.projectId, item);
    await this.queueStore.complete(state.projectId, item.id, null);
    await this.updateRuntime(state, {
      status: "idle",
      queuedCount: await this.queueStore.countQueued(state.projectId),
      activeRecordId: null,
      activeAgentId: null,
      lastError: null,
    });
    return null;
  }

  private async resolveQueueRecord(
    projectId: string,
    config: AlertTroubleshooterConfig,
    item: AlertTroubleshooterQueueItem,
  ): Promise<{ item: AlertTroubleshooterQueueItem; record: AlertTroubleshooterRecord }> {
    let directRecord: AlertTroubleshooterRecord | null = null;
    try {
      directRecord = await this.options.recordStore.getRecord({
        projectId,
        config,
        pluginId: this.options.definition.pluginId,
        recordId: item.recordId,
        tableDate: item.tableDate,
      });
    } catch (error) {
      if (!isMissingAlertTroubleshooterRecordError(error)) throw error;
    }
    await this.assertQueueItemRunning(projectId, item);
    if (directRecord) return { item, record: directRecord };

    let relocated: AlertTroubleshooterRecord | null = null;
    try {
      relocated = this.options.recordStore.relocateRecord
        ? await this.options.recordStore.relocateRecord({
            projectId,
            config,
            pluginId: this.options.definition.pluginId,
            uniqueId: item.uniqueId,
          })
        : await this.options.recordStore.getRecordByUniqueId({
            projectId,
            config,
            pluginId: this.options.definition.pluginId,
            uniqueId: item.uniqueId,
          });
    } catch (error) {
      if (!isMissingAlertTroubleshooterRecordError(error)) throw error;
    }
    await this.assertQueueItemRunning(projectId, item);
    if (!relocated) {
      throw new AlertTroubleshooterPendingError(
        `日报记录已迁移或删除，无法按 unique_id ${item.uniqueId} 重新定位；请刷新日报后重新创建任务`,
        "record_reference_missing",
      );
    }
    const updatedItem =
      (await this.queueStore.replaceRecordReference(projectId, item.id, {
        recordId: relocated.recordId,
        uniqueId: relocated.uniqueId,
        resultId: relocated.resultId,
        tableDate: relocated.tableDate,
        messageId: relocated.messageId,
      })) ?? item;
    return { item: updatedItem, record: relocated };
  }

  private async handleQueueItemFailure(input: {
    state: PluginAppState;
    config: AlertTroubleshooterConfig;
    item: AlertTroubleshooterQueueItem;
    error: unknown;
  }): Promise<void> {
    const projectId = input.state.projectId;
    if (!projectId) return;
    const message = errorMessage(input.error);
    const stoppedTask = await this.queueStore.get(projectId, input.item.id);
    if (!stoppedTask || stoppedTask.status === "paused") {
      await this.updateRuntime(input.state, {
        status: "idle",
        queuedCount: await this.queueStore.countQueued(projectId),
        activeRecordId: null,
        activeAgentId: null,
        lastError: null,
      });
      return;
    }
    if (!(await this.isQueueItemRunning(projectId, input.item))) return;
    const failedTask = await this.queueStore.fail(projectId, input.item.id, message, {
      intervalMinutes: input.config.queuePollIntervalMinutes,
      maxAutomaticRetries: this.options.definition.maxAutomaticRetries ?? 0,
    });
    if (!failedTask) return;
    const failure = (
      this.options.definition.classifyFailure ?? defaultAlertTroubleshooterFailureDecision
    )({
      error: input.error,
      message,
      task: failedTask,
    });
    await this.persistFailureDisposition({
      projectId,
      config: input.config,
      item: input.item,
      task: failedTask,
      error: input.error,
      disposition: failure.disposition,
      reason: failure.reason,
    });
    const latestTask = await this.queueStore.get(projectId, input.item.id);
    if (
      latestTask?.attempts !== input.item.attempts ||
      (latestTask.status !== "failed" && latestTask.status !== "pending")
    ) {
      return;
    }
    await this.updateRuntime(input.state, {
      status: "error",
      queuedCount: await this.queueStore.countQueued(projectId),
      activeRecordId: null,
      activeAgentId: null,
      lastError: message,
    });
  }

  private async persistFailureDisposition(input: {
    projectId: string;
    config: AlertTroubleshooterConfig;
    item: AlertTroubleshooterQueueItem;
    task: AlertTroubleshooterQueueItem;
    error: unknown;
    disposition: AlertTroubleshooterFailureDecision["disposition"];
    reason: string;
  }): Promise<void> {
    if (
      input.error instanceof AlertTroubleshooterPendingError &&
      [
        "task_original_identity_unknown",
        "task_identity_mismatch",
        "task_current_identity_unavailable",
        "task_original_resource_unknown",
      ].includes(input.error.reasonCode)
    ) {
      await this.queueStore.complete(
        input.projectId,
        input.item.id,
        input.task.agentId,
        "pending",
        input.reason,
      );
      return;
    }
    if (alertTroubleshooterLocalStage(input.item)) {
      if (input.disposition === "pending") {
        await this.queueStore.complete(
          input.projectId,
          input.item.id,
          input.task.agentId,
          "pending",
          input.reason,
        );
      }
      return;
    }
    const recordInput = {
      pluginId: this.options.definition.pluginId,
      recordId: input.item.recordId,
      tableDate: input.item.tableDate,
      error: input.reason,
    };
    if (input.disposition === "retry") {
      const config = await this.failureBusinessConfig(input.projectId, input.item);
      if (config)
        await this.options.recordStore
          .markRetryScheduled?.({ ...recordInput, config })
          .catch(() => undefined);
      return;
    }
    if (input.disposition === "pending") {
      await this.queueStore.complete(
        input.projectId,
        input.item.id,
        input.task.agentId,
        "pending",
        input.reason,
      );
      if (
        input.error instanceof AlertTroubleshooterPendingError &&
        input.error.reasonCode === "record_reference_missing"
      ) {
        return;
      }
      const config = await this.failureBusinessConfig(input.projectId, input.item);
      if (config)
        await this.options.recordStore
          .markPending?.({ ...recordInput, config })
          .catch(() => undefined);
      return;
    }
    await this.queueStore.stopRetry(input.projectId, input.item.id, input.reason);
    const config = await this.failureBusinessConfig(input.projectId, input.item);
    if (config)
      await this.options.recordStore.markFailed({ ...recordInput, config }).catch(() => undefined);
  }

  private async failureBusinessConfig(
    projectId: string,
    item: AlertTroubleshooterQueueItem,
  ): Promise<AlertTroubleshooterConfig | null> {
    // queue.fail has already settled this attempt; running-state checks are invalid here.
    const ownsFailure = async () => {
      const task = await this.queueStore.peek(projectId, item.id);
      return task?.attempts === item.attempts &&
        (task.status === "failed" || task.status === "pending")
        ? task
        : null;
    };
    if (!(await ownsFailure())) return null;
    try {
      const config = await this.latestTaskConfig(projectId, item);
      return (await ownsFailure()) ? config : null;
    } catch (error) {
      const task = await ownsFailure();
      if (task)
        await this.queueStore.complete(
          projectId,
          item.id,
          task.agentId,
          "pending",
          errorMessage(error),
        );
      return null;
    }
  }

  private async enqueueLocalStageRetry(
    projectId: string,
    uniqueId: string,
    config: AlertTroubleshooterConfig,
  ): Promise<void> {
    await this.enqueueTask(projectId, config, {
      recordId: localAlertTroubleshooterRecordId(uniqueId),
      uniqueId,
      trigger: "manual",
      force: true,
    });
  }

  private async executeRecord(
    input: AlertTroubleshooterRecordExecutionInput,
  ): Promise<AlertTroubleshooterRecordExecutionResult> {
    const executeRecord = this.options.definition.executeRecord;
    return executeRecord ? executeRecord(input) : await this.executeSingleAgentRecord(input);
  }

  private async executeSingleAgentRecord(
    input: Omit<AlertTroubleshooterRecordExecutionInput, "launchAgent"> & {
      launchAgent(
        stage: AlertTroubleshooterAgentStageInput,
      ): Promise<AlertTroubleshooterAgentStageResult>;
    },
  ): Promise<AlertTroubleshooterRecordExecutionResult> {
    const result = await input.launchAgent({
      stage: "troubleshooting",
      title: `${this.options.definition.agentTitle} · ${
        input.project.customName ?? input.project.displayName
      }`,
      prompt: input.prompt,
      outputSchema: this.options.definition.outputSchema,
      notifyOnFinish: true,
    });
    return {
      agentId: result.agentId,
      completion: await this.resolveCompletion({
        message: result.lastMessage,
        config: input.config,
        record: input.record,
        workspaceCwd: input.workspace.cwd,
        wikiTarget: input.wikiTarget,
      }),
    };
  }

  private async launchAgentStage(input: {
    config: AlertTroubleshooterConfig;
    state: PluginAppState;
    item: AlertTroubleshooterQueueItem;
    workspace: { workspaceId: string; cwd: string };
    stage: AlertTroubleshooterAgentStageInput;
    onAgentCreated?: (agentId: string) => void;
  }): Promise<AlertTroubleshooterAgentStageResult> {
    if (!input.state.projectId || !input.state.defaultAgent) {
      throw new Error("自动排查项目未配置 Provider 和模型");
    }
    await this.assertQueueItemRunning(input.state.projectId, input.item);
    const identity = this.resolveIdentity(input.config, input.state, input.stage.prompt);
    const created = await this.options.createAgent({
      kind: "mcp",
      provider: formatProviderModel(
        input.state.defaultAgent.provider,
        input.state.defaultAgent.model,
      ),
      cwd: input.stage.cwd ?? input.workspace.cwd,
      env: input.stage.env,
      workspaceId: input.workspace.workspaceId,
      title: input.stage.title,
      initialPrompt: identity.prompt,
      outputSchema: input.stage.outputSchema,
      labels: {
        ...identity.labels,
        ...input.stage.labels,
        alertRecordId: input.item.recordId,
        alertQueueItemId: input.item.id,
        alertAgentStage: input.stage.stage,
      },
      unattended: true,
      promptFailure: "return-error",
      background: true,
      notifyOnFinish: input.stage.notifyOnFinish ?? false,
      internal: this.options.definition.internalAgents ?? true,
    });
    const agentId = created.snapshot.id;
    input.onAgentCreated?.(agentId);
    await this.assertQueueItemRunning(input.state.projectId, input.item);
    if (created.initialPromptError) throw created.initialPromptError;
    await this.queueStore.attachAgent(
      input.state.projectId,
      input.item.id,
      agentId,
      this.options.definition.resumeOriginalArtifacts,
    );
    await input.stage.onAgentAccepted?.(agentId);
    await this.updateRuntime(input.state, { activeAgentId: agentId });
    await this.assertQueueItemRunning(input.state.projectId, input.item);
    const completionResult = await this.options.waitForAgentCompletion?.(agentId);
    await this.assertQueueItemRunning(input.state.projectId, input.item);
    return { agentId, lastMessage: completionResult?.lastMessage ?? null };
  }

  private async continueAgentStage(input: {
    config: AlertTroubleshooterConfig;
    state: PluginAppState;
    item: AlertTroubleshooterQueueItem;
    agentId: string;
    continuation: AlertTroubleshooterAgentContinuationInput;
  }): Promise<AlertTroubleshooterAgentStageResult> {
    if (!input.state.projectId) {
      throw new Error("自动排查项目不存在，不能继续 Agent 返工");
    }
    if (!this.options.continueAgent) {
      throw new Error("当前运行时不支持继续原排查 Agent");
    }
    await this.assertQueueItemRunning(input.state.projectId, input.item);
    const latestState = (await this.listConfiguredProjects()).find(
      (state) => state.projectId === input.state.projectId,
    );
    const config = latestState ? this.readConfig(latestState) : null;
    if (!config)
      throw new AlertTroubleshooterPendingError(
        "[authorization] 原任务接入当前不可用",
        "task_current_identity_unavailable",
      );
    const binding = await this.assertTaskAuthBinding(config, input.item);
    const latestEnv = await this.options.resolveTaskCommandEnvironment?.(config);
    if (binding)
      await this.queueStore.attachExecutionMetadata(
        input.state.projectId,
        input.item.id,
        {},
        binding.credentialRevision,
      );
    await this.queueStore.attachAgent(
      input.state.projectId,
      input.item.id,
      input.agentId,
      this.options.definition.resumeOriginalArtifacts,
    );
    await this.updateRuntime(input.state, { activeAgentId: input.agentId });
    await this.assertQueueItemRunning(input.state.projectId, input.item);
    const args: Parameters<NonNullable<typeof this.options.continueAgent>> = [
      input.agentId,
      input.continuation.prompt,
      input.continuation.outputSchema,
    ];
    const env = latestEnv
      ? Object.fromEntries(
          Object.entries({ ...input.continuation.env, ...latestEnv }).filter(
            (entry): entry is [string, string] => entry[1] !== undefined,
          ),
        )
      : input.continuation.env;
    if (env !== undefined) args.push(env);
    const completion = await this.options.continueAgent(...args);
    await this.assertQueueItemRunning(input.state.projectId, input.item);
    return { agentId: input.agentId, lastMessage: completion?.lastMessage ?? null };
  }

  private async resolveCompletion(
    input: AlertTroubleshooterCompletionContext,
  ): Promise<AlertTroubleshooterCompletion> {
    if (this.options.definition.resolveCompletion) {
      return this.options.definition.resolveCompletion(input);
    }
    if (this.options.definition.parseCompletion) {
      return this.options.definition.parseCompletion(input.message);
    }
    return { status: "succeeded", summary: "Agent 执行完成" };
  }

  private async persistCompletion(
    input: AlertTroubleshooterOutcomePersistenceInput,
  ): Promise<void> {
    const hasCompletionHandler = Boolean(
      this.options.definition.parseCompletion ||
      this.options.definition.resolveCompletion ||
      this.options.definition.executeRecord,
    );
    if (hasCompletionHandler && this.options.recordStore.markOutcome) {
      await this.options.recordStore.markOutcome({
        config: input.config,
        pluginId: this.options.definition.pluginId,
        recordId: input.item.recordId,
        tableDate: input.item.tableDate,
        agentId: input.agentId,
        status: input.completion.status,
        summary: input.completion.summary,
        ...(input.completion.documentUrl ? { documentUrl: input.completion.documentUrl } : {}),
      });
      return;
    }
    if (input.completion.status !== "succeeded") {
      throw new Error(`记录存储不支持写入 ${input.completion.status} 终态`);
    }
    await this.options.recordStore.markSucceeded({
      config: input.config,
      pluginId: this.options.definition.pluginId,
      recordId: input.item.recordId,
      tableDate: input.item.tableDate,
      agentId: input.agentId,
    });
  }

  private async buildPrompt(
    config: AlertTroubleshooterConfig,
    state: PluginAppState,
    project: PersistedProjectRecord,
    record: AlertTroubleshooterRecord,
    trigger: AlertTroubleshooterQueueTrigger,
    wikiTarget?: { spaceId: string; parentNodeToken: string },
  ): Promise<string> {
    if (!config.promptTemplate.trim()) {
      return this.options.definition.buildDefaultPrompt({ config, trigger, record, wikiTarget });
    }
    const variables = {
      ...(await projectVariables({ paseoHome: this.options.paseoHome, project })),
      project_id: state.projectId ?? "",
      project_name: project.customName ?? project.displayName,
      project_directory: resolveProjectSourceDirectory({
        paseoHome: this.options.paseoHome,
        project,
      }).path,
      plugin_id: this.options.definition.pluginId,
      app_id: this.options.definition.appId,
      record_id: record.recordId,
      unique_id: record.uniqueId,
      result_id: record.resultId ?? "",
      message_id: record.messageId ?? "",
      chat_id: record.chatId ?? "",
      chat_name: record.chatName ?? "",
      message_text: record.messageText,
      message_time: record.messageTime ?? "",
      trigger,
      troubleshooting_sop_doc: config.troubleshootingSopDoc,
      attribution_record_root: config.attributionRecordRoot,
      target_space_id: wikiTarget?.spaceId ?? "",
      parent_wiki_token: wikiTarget?.parentNodeToken ?? "",
    };
    const prompt = renderPromptTemplate(config.promptTemplate, variables);
    const appendix = this.options.definition.buildPromptAppendix?.({
      config,
      trigger,
      record,
      wikiTarget,
    });
    return appendix?.trim() ? `${prompt.trim()}\n\n${appendix.trim()}` : prompt;
  }

  private nextScanAt(config: AlertTroubleshooterConfig): string | null {
    return config.schedule.enabled
      ? new Date(this.now().getTime() + config.schedule.intervalMinutes * 60_000).toISOString()
      : null;
  }

  private resolveIdentity(
    config: AlertTroubleshooterConfig,
    state: PluginAppState,
    prompt: string,
  ): { prompt: string; labels: Record<string, string> } {
    const labels = {
      pluginId: this.options.definition.pluginId,
      pluginProjectId: state.projectId ?? "",
      projectId: state.projectId ?? "",
      [this.options.definition.labelKey]: "true",
    };
    if (config.target.kind === "team") {
      const context = resolveTeamLeaderCreateContext(
        {
          assistantStore: this.options.assistantStore,
          teamStore: this.options.teamStore,
        },
        {
          teamId: config.target.teamId,
          userPrompt: prompt,
          labels,
          paseoHome: this.options.paseoHome,
        },
      );
      return { prompt: context.prompt, labels: context.labels };
    }
    if (config.target.kind === "assistant") {
      const assistant = this.options.assistantStore.get(config.target.assistantId);
      if (!assistant) throw new Error(`助手 ${config.target.assistantId} 不存在`);
      return {
        prompt: buildAssistantInitialPrompt(assistant, prompt, {
          paseoHome: this.options.paseoHome,
        }),
        labels: { ...labels, assistantId: assistant.id, assistantName: assistant.name },
      };
    }
    return { prompt, labels };
  }

  private async updateRuntime(
    state: PluginAppState,
    patch: Partial<AlertTroubleshooterRuntime>,
  ): Promise<void> {
    if (!state.projectId || !state.defaultAgent) return;
    const definition = this.options.definition;
    const latest = (
      await this.options.pluginService.listAppProjects(definition.pluginId, definition.appId)
    ).find((candidate) => candidate.projectId === state.projectId);
    const current = latest ?? state;
    await this.options.pluginService.configureApp(
      definition.pluginId,
      definition.appId,
      state.projectId,
      current.defaultAgent ?? state.defaultAgent,
      {
        [definition.runtimeDataKey]: nextRuntime(current.data[definition.runtimeDataKey], patch),
      },
    );
  }

  private pruneObservedMessages(): void {
    const cutoff = this.now().getTime() - EVENT_DEDUPE_TTL_MS;
    for (const [messageId, observedAt] of this.observedMessageIds) {
      if (observedAt < cutoff) this.observedMessageIds.delete(messageId);
    }
  }
}
