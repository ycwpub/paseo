import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  BAMBOO_TROUBLESHOOTER_APP_ID,
  BAMBOO_TROUBLESHOOTER_CONFIG_DATA_KEY,
  BAMBOO_TROUBLESHOOTER_PLUGIN_ID,
  BAMBOO_TROUBLESHOOTER_RUNTIME_DATA_KEY,
  BambooTroubleshooterConfigSchema,
  type AlertTroubleshooterConfig,
} from "@getpaseo/protocol/messages";
import type { NormalizedLarkMessageEvent } from "../channels/lark/lark-message-format.js";
import {
  ProjectAlertTroubleshooterManager,
  buildRealtimeAlertScanWindow,
  buildScheduledAlertScanWindow,
  type AlertScanFailure,
  type AlertManualScanSummary,
  type AlertScanResult,
  type AlertScanWindow,
  type AlertTroubleshooterTrigger,
} from "./alert-troubleshooter-manager.js";
import type {
  AlertTroubleshooterRecord,
  AlertTroubleshooterRecordStore,
} from "./alert-troubleshooter-record-store.js";
import { isBambooAlertMessage } from "./bamboo-alert-message.js";
import { type BambooTroubleshooterDocumentPublication } from "./bamboo-troubleshooter-document-publisher.js";
import { BAMBOO_MAX_AUTOMATIC_RETRIES } from "./alert-troubleshooter-retry-policy.js";
import type {
  BambooAgentOrchestrator,
  BambooAgentOrchestratorDependencies,
} from "./bamboo-agent-orchestrator.js";
import {
  executeBambooPublicClosedLoop,
  runPublicBambooCommand,
  buildOriginalBambooGroupScanArgs,
  originalBambooBatchConfig,
  type BambooPublicWorkflow,
} from "./bamboo-public-closed-loop.js";
import { BambooWorkflowRecordStore } from "./bamboo-workflow-record-store.js";
import type { ProjectNetworkEnforcer } from "../project-call-permissions/project-network-enforcer.js";
import { classifyBambooExecutionFailure } from "./bamboo-execution-failure-policy.js";
import { BambooDedicatedBotListener } from "./bamboo-dedicated-bot-listener.js";
import type { BambooBotCredentialResolver } from "./bamboo-bot-credential-resolver.js";
import type { LarkChannelClientAdapter } from "../channels/lark/lark-client-adapter.js";
import {
  buildBambooGroupScanAudit,
  recoverBambooMessageFromScanAudit,
  writeBambooScanAudit,
  type BambooGroupScanAudit,
} from "./bamboo-scan-audit.js";

export { isBambooAlertMessage } from "./bamboo-alert-message.js";

export type BambooScanWindow = AlertScanWindow;
export const buildScheduledBambooScanWindow = buildScheduledAlertScanWindow;
export const buildRealtimeBambooScanWindow = buildRealtimeAlertScanWindow;

type ManagerOptions = ConstructorParameters<typeof ProjectAlertTroubleshooterManager>[0];

export class BambooTroubleshooterManager {
  private readonly manager: ProjectAlertTroubleshooterManager;
  private readonly dedicatedBotListener: BambooDedicatedBotListener | null;

  constructor(
    options: Omit<ManagerOptions, "definition"> & {
      recordStore: AlertTroubleshooterRecordStore;
      publishDocument?: (input: {
        config: AlertTroubleshooterConfig;
        record: AlertTroubleshooterRecord;
        workspaceCwd: string;
        wikiTarget: { spaceId: string; parentNodeToken: string };
        markdownFile?: string;
        auditFile?: string;
      }) => Promise<BambooTroubleshooterDocumentPublication>;
      agentOrchestratorDependencies?: Partial<BambooAgentOrchestratorDependencies>;
      agentOrchestrator?: BambooAgentOrchestrator;
      listChatMessages: (
        bot: string | AlertTroubleshooterConfig,
        chatId: string,
        window: AlertScanWindow,
      ) => Promise<NormalizedLarkMessageEvent[]>;
      resolveCommandEnvironment?: (config: AlertTroubleshooterConfig) => NodeJS.ProcessEnv;
      projectNetworkEnforcer?: Pick<ProjectNetworkEnforcer, "prepareExecutionEnvironment">;
      credentialResolver?: Pick<BambooBotCredentialResolver, "resolve">;
      startBotEvents?: LarkChannelClientAdapter["startEvents"];
      scanPublicGroups?: (input: {
        config: AlertTroubleshooterConfig;
        window: AlertScanWindow;
        cwd: string;
        resultDirectory: string;
        dateKeys?: string[];
        commandEnvironment?: NodeJS.ProcessEnv;
      }) => Promise<Record<string, unknown>>;
    },
  ) {
    const workflows = new BambooWorkflowRecordStore(
      options.paseoHome,
      options.recordStore,
      options.now,
      (projectId) => this.manager.listTasks(projectId),
    );
    this.manager = new ProjectAlertTroubleshooterManager({
      ...options,
      recordStore: workflows,
      definition: {
        pluginId: BAMBOO_TROUBLESHOOTER_PLUGIN_ID,
        appId: BAMBOO_TROUBLESHOOTER_APP_ID,
        configDataKey: BAMBOO_TROUBLESHOOTER_CONFIG_DATA_KEY,
        runtimeDataKey: BAMBOO_TROUBLESHOOTER_RUNTIME_DATA_KEY,
        logModule: "bamboo-troubleshooter-manager",
        agentTitle: "Bamboo 对账自动排查",
        labelKey: "bambooTroubleshooter",
        maxAutomaticRetries: BAMBOO_MAX_AUTOMATIC_RETRIES,
        supportsAgentAutoArchive: true,
        internalAgents: false,
        serializeScansWithExecution: true,
        resumeExistingTasks: true,
        manualScansRespectTroubleshootingEnabled: true,
        classifyFailure: classifyBambooExecutionFailure,
        parseConfig: (value) => {
          const parsed = BambooTroubleshooterConfigSchema.safeParse(value);
          return parsed.success ? parsed.data : null;
        },
        validateRecord: (record) => {
          if (
            !record.resultId?.trim() &&
            (record.extra?.paseoWorkflow as { mode?: string } | undefined)?.mode !== "batch"
          ) {
            throw new Error(
              `Bamboo 排查记录 ${record.recordId} 缺少 result_id，已跳过 Agent 执行；请修复日报记录后手动重试`,
            );
          }
        },
        resolveWorkspace: (record) => workflows.resolveWorkspace(record),
        matchesAlert: (event) => isBambooAlertMessage(event.text, event.messageType),
        scanMessages: async ({ config, window, cwd, projectId, trigger, enqueueRecord }) => {
          if (!config.troubleshootingEnabled) {
            return collectScheduledBambooAlerts(options.listChatMessages, config, window, cwd);
          }
          const project = await options.projectRegistry.get(projectId);
          if (!project || project.archivedAt) throw new Error(`Project ${projectId} 不存在`);
          let workspace = await options.createProjectWorkspace(project, "Bamboo 群扫描闭环");
          const suffix = createHash("sha256")
            .update(`${window.start.toISOString()}:${window.end.toISOString()}`)
            .digest("hex")
            .slice(0, 16);
          let resultDirectory = path.join(
            workspace.cwd,
            ".tmp",
            "bamboo-public-closed-loop",
            `groups-${suffix}`,
          );
          let scanOutputFile = path.join(resultDirectory, "group-scan.json");
          const record = workflows.createBatchRequest({
            config,
            projectId,
            trigger,
            window,
            ...workspace,
            resultDirectory,
            scanOutputFile,
          });
          const original = record.extra!.paseoWorkflow as unknown as BambooPublicWorkflow;
          workspace = workflows.resolveWorkspace(record) ?? workspace;
          resultDirectory = original.resultDirectory;
          scanOutputFile = original.scanOutputFile!;
          enqueueRecord?.(record);
          await mkdir(resultDirectory, { recursive: true });
          const commandEnvironment = {
            ...options.resolveCommandEnvironment?.(config),
            ...(await options.projectNetworkEnforcer?.prepareExecutionEnvironment(
              workspace.workspaceId,
              "plugin_process",
            )),
          };
          let scan: Record<string, unknown>;
          try {
            scan = JSON.parse(await readFile(scanOutputFile, "utf8")) as Record<string, unknown>;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            try {
              const checkpointFile = path.join(resultDirectory, "auto-orchestrator-state.json");
              const checkpoint = await stat(checkpointFile).catch((checkpointError: unknown) => {
                if ((checkpointError as NodeJS.ErrnoException).code === "ENOENT") return undefined;
                throw checkpointError;
              });
              if (checkpoint) {
                throw new Error(
                  `Original Bamboo checkpoint exists: ${checkpointFile}; consume resume-auto-orchestration instead of scanning again`,
                  { cause: error },
                );
              }
              const args = buildOriginalBambooGroupScanArgs(original, config);
              const scanInput = {
                config: originalBambooBatchConfig(original, config),
                window: {
                  start: new Date(original.scanWindow!.start),
                  end: new Date(original.scanWindow!.end),
                },
                cwd: workspace.cwd,
                resultDirectory,
                dateKeys: original.dateKeys,
                commandEnvironment,
              };
              scan = options.scanPublicGroups
                ? await options.scanPublicGroups(scanInput)
                : (JSON.parse(
                    await runPublicBambooCommand(args, {
                      cwd: workspace.cwd,
                      env: commandEnvironment,
                    }),
                  ) as Record<string, unknown>);
            } catch (scanError) {
              scan = {
                host_error: scanError instanceof Error ? scanError.message : String(scanError),
              };
            }
          }
          await writeFile(scanOutputFile, JSON.stringify(scan, null, 2), { mode: 0o600 });
          const groups =
            (
              scan.scan as
                | {
                    groups?: Array<{
                      scan_status?: string;
                      inserted?: number;
                      skipped?: number;
                      error?: string;
                      group_id?: string;
                    }>;
                  }
                | undefined
            )?.groups ?? [];
          const failures = groups
            .filter((group) => group.scan_status === "failed")
            .map((group) => ({
              chatId: group.group_id ?? "",
              error: group.error ?? "公开群扫描失败",
            }));
          if (scan.host_error) failures.push({ chatId: "", error: String(scan.host_error) });
          return {
            events: [],
            failures,
            records: [record],
            auditFile: scanOutputFile,
            matchedCount: groups.reduce(
              (sum, group) => sum + (group.inserted ?? 0) + (group.skipped ?? 0),
              0,
            ),
            skipTablePoll: true,
            failuresHandled: true,
          };
        },
        recoverScannedMessage: ({ cwd, messageId }) =>
          recoverBambooMessageFromScanAudit({ cwd, messageId }),
        buildDefaultPrompt: ({ config, trigger, record, wikiTarget }) =>
          buildBambooPrompt(config, trigger, record, wikiTarget),
        buildPromptAppendix: ({ wikiTarget }) => buildBambooPromptAppendix(wikiTarget),
        executeRecord: async (input) => {
          const execution = {
            ...input,
            record: workflows.bindExecutionWorkspace(input.record, input.workspace.cwd, {
              config: input.config,
              projectId: input.project.projectId,
              workspaceId: input.workspace.workspaceId,
            }),
            commandEnvironment: {
              ...options.resolveCommandEnvironment?.(input.config),
              ...(await options.projectNetworkEnforcer?.prepareExecutionEnvironment(
                input.workspace.workspaceId,
                "plugin_process",
              )),
            },
          };
          return options.agentOrchestrator
            ? options.agentOrchestrator(
                execution,
                options.agentOrchestratorDependencies as BambooAgentOrchestratorDependencies,
              )
            : executeBambooPublicClosedLoop(execution);
        },
      },
    });
    this.dedicatedBotListener =
      options.credentialResolver && options.startBotEvents
        ? new BambooDedicatedBotListener({
            listProjects: () =>
              options.pluginService.listAppProjects(
                BAMBOO_TROUBLESHOOTER_PLUGIN_ID,
                BAMBOO_TROUBLESHOOTER_APP_ID,
              ),
            credentialResolver: options.credentialResolver,
            startEvents: options.startBotEvents,
            onMessage: (botAppId, event) => this.manager.observeIncomingMessage(botAppId, event),
            logger: options.logger,
          })
        : null;
  }

  start(): void {
    this.manager.start();
    this.dedicatedBotListener?.start();
  }

  async stop(): Promise<void> {
    await Promise.all([this.manager.stop(), this.dedicatedBotListener?.stop()]);
  }

  observeIncomingMessage(botId: string, event: NormalizedLarkMessageEvent): Promise<void> {
    return this.manager.observeIncomingMessage(botId, event);
  }

  enqueueRecord(projectId: string, uniqueId: string): Promise<boolean> {
    return this.manager.enqueueRecord(projectId, uniqueId);
  }

  enqueueResultId(projectId: string, resultId: string): Promise<boolean> {
    return this.manager.enqueueResultId(projectId, resultId);
  }

  scanNow(
    projectId: string,
    range: { lookbackMinutes: number; excludeRecentMinutes: number },
  ): Promise<AlertManualScanSummary> {
    return this.manager.scanNow(projectId, range);
  }

  listTasks(projectId: string) {
    return this.manager.listTasks(projectId);
  }

  pauseTasks(projectId: string, taskIds: readonly string[]): Promise<string[]> {
    return this.manager.pauseTasks(projectId, taskIds);
  }

  deleteTasks(projectId: string, taskIds: readonly string[]): Promise<string[]> {
    return this.manager.deleteTasks(projectId, taskIds);
  }
}

async function collectScheduledBambooAlerts(
  listChatMessages: (
    bot: string | AlertTroubleshooterConfig,
    chatId: string,
    window: AlertScanWindow,
  ) => Promise<NormalizedLarkMessageEvent[]>,
  config: AlertTroubleshooterConfig,
  window: AlertScanWindow,
  cwd: string,
): Promise<AlertScanResult> {
  const startedAt = new Date();
  const alerts = new Map<string, NormalizedLarkMessageEvent>();
  const failures: AlertScanFailure[] = [];
  const groupAudits: BambooGroupScanAudit[] = [];
  for (const chat of config.chats) {
    try {
      const messages = await listChatMessages(
        config.bot.kind === "existing" ? config.bot.botId : config,
        chat.chatId,
        window,
      );
      groupAudits.push(
        buildBambooGroupScanAudit({
          chatId: chat.chatId,
          ...(chat.name ? { chatName: chat.name } : {}),
          window,
          messages,
        }),
      );
      for (const message of messages) {
        if (isBambooAlertMessage(message.text, message.messageType)) {
          alerts.set(message.messageId, message);
        }
      }
    } catch (error) {
      const failure = {
        chatId: chat.chatId,
        ...(chat.name ? { chatName: chat.name } : {}),
        error: error instanceof Error ? error.message : String(error),
      };
      failures.push(failure);
      groupAudits.push(
        buildBambooGroupScanAudit({
          chatId: chat.chatId,
          ...(chat.name ? { chatName: chat.name } : {}),
          window,
          messages: [],
          error: failure.error,
        }),
      );
    }
  }
  const auditFile = await writeBambooScanAudit({
    cwd,
    startedAt,
    finishedAt: new Date(),
    window,
    groups: groupAudits,
    failures,
  });
  return { events: [...alerts.values()], failures, auditFile };
}

function buildBambooPrompt(
  config: AlertTroubleshooterConfig,
  trigger: AlertTroubleshooterTrigger,
  record: AlertTroubleshooterRecord,
  wikiTarget?: { spaceId: string; parentNodeToken: string },
): string {
  const workflow = record.extra?.paseoWorkflow as BambooPublicWorkflow | undefined;
  if (workflow?.mode === "batch") {
    config = workflow.scanInputs
      ? originalBambooBatchConfig(workflow, config)
      : {
          ...config,
          attributionRecordRoot: "仅消费原计划/checkpoint 的目录",
          troubleshootingSopDoc: "仅消费原计划/checkpoint 和 work items 的 SOP",
          chats: [],
        };
  }
  return [
    "执行单条 Bamboo 对账报警自动排查。",
    record.resultId
      ? "父 Agent 先运行 `life-settle-ai-assistant bamboo guide alarm-troubleshoot-closed`，执行指定单条的完整闭环。"
      : "父 Agent 先运行 `life-settle-ai-assistant bamboo guide alarms-troubleshoot-closed`，消费原始群扫描计划并执行目录闭环。",
    `多维表格记录 ID：${record.recordId}`,
    `多维表格 unique_id：${record.uniqueId}`,
    record.resultId ? `Bamboo result_id：${record.resultId}` : "",
    `触发方式：${trigger}`,
    `归因记录根目录：${config.attributionRecordRoot}`,
    wikiTarget ? `target_space_id：${wikiTarget.spaceId}` : "",
    wikiTarget ? `parent_wiki_token：${wikiTarget.parentNodeToken}` : "",
    `排查 SOP：${config.troubleshootingSopDoc}`,
    config.troubleshootingSkills.length > 0
      ? `增强排查 Skills：${config.troubleshootingSkills.join("、")}`
      : "",
    config.referenceFeishuDocs.length > 0
      ? `参考飞书文档：${config.referenceFeishuDocs.join("、")}`
      : "",
    `监听群：${config.chats
      .map((chat) => `${chat.name ?? chat.chatId}(${chat.chatId})`)
      .join("、")}`,
    `触发消息：chat_id=${record.chatId ?? ""}, message_id=${
      record.messageId ?? ""
    }\n${record.messageText}`,
    record.resultId ? "只处理上述指定 result_id，不得群扫描或执行目录 drain。" : "",
    "Runner 负责原始认领与业务写入；父 Agent 按共享阶段发布、回读、审核、关闭和核验。内部调查与 reviewer 严格只读。",
    "复用原结果目录、work items 和已完成阶段；不得通过重新认领或重发绕过恢复门禁。",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function buildBambooPromptAppendix(wikiTarget?: {
  spaceId: string;
  parentNodeToken: string;
}): string {
  return [
    "Paseo 自动执行约束：",
    wikiTarget ? `target_space_id：${wikiTarget.spaceId}` : "",
    wikiTarget ? `parent_wiki_token：${wikiTarget.parentNodeToken}` : "",
    wikiTarget
      ? "日报 Base Wiki 目标由公开 Runner 核验，不得手工拼接或替换归档位置。"
      : "由公开 Runner 解析配置的归因目录，缺失能力时保留 pending 原因。",
    "所有业务步骤均通过公开 CLI/Runner 契约执行，不得直接调用飞书 SDK/API。",
    "不得关闭宿主权限限制、替换受管 CLI 或绕过执行通道；身份/权限不可用时保留 pending 与真实原因。",
    "仅物理 single-summary.json 或 run-report.json 的 ready_to_report_complete=true 才能完成任务。",
  ]
    .filter(Boolean)
    .join("\n");
}
