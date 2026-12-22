import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AlertTroubleshooterConfigSchema,
  type AlertTroubleshooterConfig,
  type PluginAppState,
} from "@getpaseo/protocol/messages";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  ProjectAlertTroubleshooterManager,
  type AlertTroubleshooterDefinition,
} from "./alert-troubleshooter-manager.js";
import type {
  AlertTroubleshooterRecord,
  AlertTroubleshooterRecordStore,
} from "./alert-troubleshooter-record-store.js";
import { AlertTroubleshooterQueueStore } from "./alert-troubleshooter-queue-store.js";
import { originalTaskResources } from "./alert-task-auth-diagnostics.js";
import * as projectConfigStorage from "../project/project-config-storage.js";

const temporaryHomes: string[] = [];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createAgentLifecycleHarness(input?: {
  initialPromptError?: Error | null;
  archiveAgent?: (agentId: string) => Promise<void>;
}) {
  const createAgent = vi.fn(async () => ({
    snapshot: { id: `agent-${createAgent.mock.calls.length}` },
    liveSnapshot: { id: `agent-${createAgent.mock.calls.length}` },
    background: true,
    initialPromptStarted: true,
    initialPromptError: input?.initialPromptError ?? null,
  }));
  const archiveAgent = vi.fn(input?.archiveAgent ?? (async () => undefined));
  return { createAgent, archiveAgent };
}

function autoArchiveDefinitionOptions(input?: {
  executeRecord?: AlertTroubleshooterDefinition["executeRecord"];
  supportsAgentAutoArchive?: boolean;
}): Partial<Pick<AlertTroubleshooterDefinition, "supportsAgentAutoArchive" | "executeRecord">> {
  return {
    supportsAgentAutoArchive: input?.supportsAgentAutoArchive ?? false,
    ...(input?.executeRecord ? { executeRecord: input.executeRecord } : {}),
  };
}

function config(patch: Partial<AlertTroubleshooterConfig> = {}): AlertTroubleshooterConfig {
  return AlertTroubleshooterConfigSchema.parse({
    botId: "bot-1",
    chats: [{ chatId: "oc_alerts", name: "报警群" }],
    target: { kind: "default" },
    troubleshootingSopDoc: "https://example.com/wiki/sop",
    attributionRecordRoot: "https://example.feishu.cn/wiki/wiki_records",
    recordTableUrl: "https://example.com/base/alerts?table=tbl_alerts",
    schedule: {
      enabled: false,
      intervalMinutes: 30,
      lookbackMinutes: 120,
      excludeRecentMinutes: 0,
    },
    ...patch,
  });
}

function createHarness(input?: {
  config?: AlertTroubleshooterConfig;
  runtime?: Record<string, unknown>;
  records?: AlertTroubleshooterRecord[];
  recordStoreOverrides?: Partial<AlertTroubleshooterRecordStore>;
  waitForAgentCompletion?: (agentId: string) => Promise<{ lastMessage: string | null } | void>;
  continueAgent?: ConstructorParameters<
    typeof ProjectAlertTroubleshooterManager
  >[0]["continueAgent"];
  parseCompletion?: AlertTroubleshooterDefinition["parseCompletion"];
  buildPromptAppendix?: AlertTroubleshooterDefinition["buildPromptAppendix"];
  validateRecord?: AlertTroubleshooterDefinition["validateRecord"];
  classifyFailure?: AlertTroubleshooterDefinition["classifyFailure"];
  executeRecord?: AlertTroubleshooterDefinition["executeRecord"];
  maxAutomaticRetries?: number;
  supportsAgentAutoArchive?: boolean;
  serializeScansWithExecution?: boolean;
  resumeExistingTasks?: boolean;
  initialPromptError?: Error | null;
  archiveAgent?: (agentId: string) => Promise<void>;
  matchesAlert?: AlertTroubleshooterDefinition["matchesAlert"];
  scanMessages?: AlertTroubleshooterDefinition["scanMessages"];
  recoverScannedMessage?: AlertTroubleshooterDefinition["recoverScannedMessage"];
}) {
  const options = input ?? {};
  const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-alert-manager-"));
  temporaryHomes.push(paseoHome);
  const activeConfig = options.config ?? config();
  let state: PluginAppState = {
    pluginId: "test-alert-plugin",
    appId: "test-alert-app",
    projectId: "prj_1",
    defaultAgent: { provider: "codex", model: "gpt-5.6" },
    knowledge: "",
    data: {
      alertConfig: activeConfig,
      ...(options.runtime ? { alertRuntime: options.runtime } : {}),
    },
    document: null,
    conversation: [],
    createdAt: "2026-09-06T00:00:00.000Z",
    updatedAt: "2026-09-06T00:00:00.000Z",
  };
  const storedRecords = new Map(
    (options.records ?? []).map((record) => [record.recordId, record] as const),
  );
  const recordStore: AlertTroubleshooterRecordStore = {
    upsertMessage: vi.fn(async ({ event, trigger }) => {
      const record: AlertTroubleshooterRecord = {
        recordId: `rec_${event.messageId}`,
        uniqueId: `message_id:${event.messageId}`,
        resultId: null,
        tableDate: "20260906",
        messageId: event.messageId,
        chatId: event.chatId,
        chatName: "报警群",
        messageText: event.text,
        messageTime: event.createTime ? new Date(event.createTime).toISOString() : null,
        trigger,
      };
      storedRecords.set(record.recordId, record);
      return record;
    }),
    listUnclaimed: vi.fn(async () => [...storedRecords.values()]),
    getRecord: vi.fn(async ({ recordId }) => storedRecords.get(recordId) ?? null),
    getRecordByUniqueId: vi.fn(
      async ({ uniqueId }) =>
        [...storedRecords.values()].find((record) => record.uniqueId === uniqueId) ?? null,
    ),
    upsertManualResult: vi.fn(async ({ resultId }) => {
      const record: AlertTroubleshooterRecord = {
        recordId: `rec_result_${resultId}`,
        uniqueId: `result_id:${resultId}`,
        resultId,
        tableDate: "20260906",
        messageId: null,
        chatId: null,
        chatName: null,
        messageText: `手动指定 Bamboo result_id 进行调试：${resultId}`,
        messageTime: "2026-09-06T08:00:00.000Z",
        trigger: "manual",
      };
      storedRecords.set(record.recordId, record);
      return record;
    }),
    markRunning: vi.fn(async () => undefined),
    markSucceeded: vi.fn(async () => undefined),
    markPaused: vi.fn(async () => undefined),
    markFailed: vi.fn(async () => undefined),
    markRetryScheduled: vi.fn(async () => undefined),
    markPending: vi.fn(async () => undefined),
    markOutcome: vi.fn(async () => undefined),
  };
  Object.assign(recordStore, options.recordStoreOverrides);
  const scanMessages = vi.fn(options.scanMessages ?? (async () => []));
  const definition: AlertTroubleshooterDefinition = {
    pluginId: "test-alert-plugin",
    appId: "test-alert-app",
    configDataKey: "alertConfig",
    runtimeDataKey: "alertRuntime",
    logModule: "test-alert-manager",
    agentTitle: "测试报警排查",
    labelKey: "testAlert",
    serializeScansWithExecution: options.serializeScansWithExecution,
    resumeExistingTasks: options.resumeExistingTasks,
    ...(options.maxAutomaticRetries === undefined
      ? {}
      : { maxAutomaticRetries: options.maxAutomaticRetries }),
    parseConfig: (value) => {
      const parsed = AlertTroubleshooterConfigSchema.safeParse(value);
      return parsed.success ? parsed.data : null;
    },
    ...(options.validateRecord ? { validateRecord: options.validateRecord } : {}),
    ...(options.classifyFailure ? { classifyFailure: options.classifyFailure } : {}),
    matchesAlert: options.matchesAlert ?? (() => true),
    scanMessages,
    ...(options.recoverScannedMessage
      ? { recoverScannedMessage: options.recoverScannedMessage }
      : {}),
    buildDefaultPrompt: ({ record }) => `处理 ${record.recordId}`,
    ...(options.buildPromptAppendix ? { buildPromptAppendix: options.buildPromptAppendix } : {}),
    ...(options.parseCompletion ? { parseCompletion: options.parseCompletion } : {}),
    ...autoArchiveDefinitionOptions(options),
  };
  const { createAgent, archiveAgent } = createAgentLifecycleHarness(options);
  const manager = new ProjectAlertTroubleshooterManager({
    paseoHome,
    definition,
    pluginService: {
      listAppProjects: () => [state],
      configureApp: (_pluginId, _appId, _projectId, _defaultAgent, data) => {
        state = { ...state, data: { ...state.data, ...data } };
        return state;
      },
    },
    projectRegistry: {
      get: async () => ({
        projectId: "prj_1",
        rootPath: "/tmp/project",
        kind: "non_git",
        displayName: "报警项目",
        projectKey: null,
        customName: null,
        customIconRevision: null,
        parentProjectId: null,
        createdAt: "2026-09-06T00:00:00.000Z",
        updatedAt: "2026-09-06T00:00:00.000Z",
        archivedAt: null,
      }),
    },
    assistantStore: { get: () => null },
    teamStore: { get: () => null },
    recordStore,
    createAgent: createAgent as never,
    waitForAgentCompletion: options.waitForAgentCompletion ?? (async () => undefined),
    continueAgent: options.continueAgent,
    archiveAgent,
    createProjectWorkspace: async () => ({ workspaceId: "ws-1", cwd: "/tmp/project" }),
    logger: createTestLogger(),
    now: () => new Date("2026-09-06T08:00:00.000Z"),
  });
  return {
    paseoHome,
    manager,
    recordStore,
    scanMessages,
    createAgent,
    archiveAgent,
    getState: () => state,
  };
}

function message() {
  return {
    eventId: "evt-1",
    messageId: "om-1",
    chatId: "oc_alerts",
    chatType: "group" as const,
    messageType: "interactive",
    threadId: null,
    rootMessageId: null,
    openId: null,
    unionId: null,
    displayName: "报警机器人",
    topicName: "报警",
    text: "测试报警",
    createTime: Date.parse("2026-09-06T07:59:00.000Z"),
  };
}

function findTask(
  tasks: ReturnType<ProjectAlertTroubleshooterManager["listTasks"]>,
  uniqueId: string,
  options: {
    excludedId?: string;
    status?: ReturnType<ProjectAlertTroubleshooterManager["listTasks"]>[number]["status"];
  } = {},
) {
  return tasks.find(
    (task) =>
      task.uniqueId === uniqueId &&
      task.id !== options.excludedId &&
      (options.status === undefined || task.status === options.status),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const home of temporaryHomes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

describe("ProjectAlertTroubleshooterManager", () => {
  it.each(["success", "failure"] as const)(
    "executes an immediate resumed retry without accepting the old host-verification %s",
    async (outcome) => {
      const verificationStarted = deferred<void>();
      const oldVerification = deferred<void>();
      const retryCompletion = deferred<void>();
      const continueAgent = vi.fn(async () => ({ lastMessage: "Resumed original parent" }));
      const executeRecord = vi.fn<NonNullable<AlertTroubleshooterDefinition["executeRecord"]>>(
        async (execution) => {
          if (execution.item.attempts === 1) {
            const parent = await execution.launchAgent({
              stage: "parent_orchestration",
              title: "Original parent",
              prompt: "Investigate alert",
            });
            verificationStarted.resolve();
            await oldVerification.promise;
            return {
              agentId: parent.agentId,
              completion: { status: "succeeded", summary: "Stale host verification" },
            };
          }
          const parent = await execution.continueAgent(execution.item.agentId!, {
            stage: "parent_orchestration",
            prompt: "Retry host verification",
          });
          await retryCompletion.promise;
          return {
            agentId: parent.agentId,
            completion: { status: "succeeded", summary: "Retry verified" },
          };
        },
      );
      const harness = createHarness({
        config: config({ troubleshootingEnabled: false, autoArchiveAgents: true }),
        resumeExistingTasks: true,
        supportsAgentAutoArchive: true,
        executeRecord,
        continueAgent,
      });
      try {
        await harness.manager.enqueueResultId("prj_1", "3000");
        await verificationStarted.promise;
        const original = (await harness.manager.listTasks("prj_1"))[0]!;
        expect(original).toMatchObject({ status: "running", attempts: 1, agentId: "agent-1" });

        await harness.manager.pauseTasks("prj_1", [original.id]);
        await harness.manager.enqueueRecord("prj_1", original.uniqueId);
        const queued = (await harness.manager.listTasks("prj_1"))[0]!;
        expect(await harness.manager.listTasks("prj_1")).toHaveLength(1);
        expect(queued).toMatchObject({
          id: original.id,
          status: "queued",
          attempts: 1,
          agentId: original.agentId,
          error: null,
          nextRetryAt: null,
        });
        expect(executeRecord).toHaveBeenCalledTimes(1);

        if (outcome === "success") oldVerification.resolve();
        else oldVerification.reject(new Error("Stale verification failed"));
        await vi.waitFor(() => expect(continueAgent).toHaveBeenCalledOnce());
        expect(await harness.manager.listTasks("prj_1")).toEqual([
          expect.objectContaining({
            id: original.id,
            status: "running",
            attempts: 2,
            agentId: original.agentId,
            error: null,
            nextRetryAt: null,
          }),
        ]);
        expect(executeRecord).toHaveBeenCalledTimes(2);
        expect(harness.createAgent).toHaveBeenCalledOnce();
        expect(harness.archiveAgent).not.toHaveBeenCalled();
        expect(harness.recordStore.markOutcome).not.toHaveBeenCalled();
        expect(harness.recordStore.markSucceeded).not.toHaveBeenCalled();
        expect(harness.recordStore.markFailed).not.toHaveBeenCalled();
        expect(harness.recordStore.markPending).not.toHaveBeenCalled();
        expect(harness.recordStore.markRetryScheduled).not.toHaveBeenCalled();
        expect(harness.getState().data.alertRuntime).toMatchObject({
          status: "troubleshooting",
          activeAgentId: original.agentId,
          lastError: null,
        });

        retryCompletion.resolve();
        await harness.manager.stop();
        expect(await harness.manager.listTasks("prj_1")).toEqual([
          expect.objectContaining({
            id: original.id,
            status: "succeeded",
            attempts: 2,
            agentId: original.agentId,
            error: null,
          }),
        ]);
        expect(harness.recordStore.markOutcome).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ status: "succeeded", summary: "Retry verified" }),
        );
        expect(harness.archiveAgent).toHaveBeenCalledExactlyOnceWith(original.agentId);
        expect(executeRecord).toHaveBeenCalledTimes(2);
      } finally {
        oldVerification.resolve();
        retryCompletion.resolve();
        await harness.manager.stop();
      }
    },
  );

  it.each(["launch", "continue"] as const)(
    "rejects stale %s stage callbacks before and after the resumed attempt is claimed",
    async (stageKind) => {
      const stageStarted = deferred<void>();
      const oldStage = deferred<{ lastMessage: string | null }>();
      const retryCompletion = deferred<void>();
      const deliveredOldStage = vi.fn();
      const continueAgent = vi.fn(async (_agentId: string, prompt: string) => {
        if (prompt === "Original stage") {
          stageStarted.resolve();
          return oldStage.promise;
        }
        return { lastMessage: "Retry stage" };
      });
      const executeRecord = vi.fn<NonNullable<AlertTroubleshooterDefinition["executeRecord"]>>(
        async (execution) => {
          if (execution.item.attempts === 1) {
            const parent =
              stageKind === "launch"
                ? await execution.launchAgent({
                    stage: "parent_orchestration",
                    title: "Original parent",
                    prompt: "Original stage",
                  })
                : await execution.continueAgent("original-parent", {
                    stage: "parent_orchestration",
                    prompt: "Original stage",
                  });
            deliveredOldStage();
            return {
              agentId: parent.agentId,
              completion: { status: "succeeded", summary: "Stale stage result" },
            };
          }
          await execution.continueAgent(execution.item.agentId!, {
            stage: "parent_orchestration",
            prompt: "Retry stage",
          });
          await retryCompletion.promise;
          return {
            agentId: execution.item.agentId!,
            completion: { status: "succeeded", summary: "Retry completed" },
          };
        },
      );
      const harness = createHarness({
        config: config({ troubleshootingEnabled: false }),
        resumeExistingTasks: true,
        executeRecord,
        continueAgent,
        waitForAgentCompletion: async (agentId) => {
          if (stageKind === "launch" && agentId === "agent-1") {
            stageStarted.resolve();
            return oldStage.promise;
          }
          return { lastMessage: "Unexpected stale Agent" };
        },
      });
      try {
        await harness.manager.enqueueResultId("prj_1", "3000");
        await stageStarted.promise;
        const original = (await harness.manager.listTasks("prj_1"))[0]!;
        const obsoleteExecution = executeRecord.mock.calls[0]![0];
        await harness.manager.pauseTasks("prj_1", [original.id]);
        await harness.manager.enqueueRecord("prj_1", original.uniqueId);
        const queued = (await harness.manager.listTasks("prj_1"))[0]!;

        await expect(
          obsoleteExecution.launchAgent({ stage: "review", title: "Stale", prompt: "Stale" }),
        ).rejects.toThrow("自动排查任务已停止");
        await expect(
          obsoleteExecution.continueAgent("stale-agent", { stage: "review", prompt: "Stale" }),
        ).rejects.toThrow("自动排查任务已停止");
        expect(await harness.manager.listTasks("prj_1")).toEqual([queued]);

        oldStage.resolve({ lastMessage: "Stale stage completed" });
        await vi.waitFor(() =>
          expect(continueAgent).toHaveBeenCalledWith(original.agentId, "Retry stage", undefined),
        );
        expect(deliveredOldStage).not.toHaveBeenCalled();
        const runningRetry = (await harness.manager.listTasks("prj_1"))[0]!;
        expect(runningRetry).toMatchObject({
          id: original.id,
          status: "running",
          agentId: original.agentId,
          attempts: 2,
        });
        await expect(
          obsoleteExecution.launchAgent({ stage: "review", title: "Stale", prompt: "Stale" }),
        ).rejects.toThrow("自动排查任务已停止");
        await expect(
          obsoleteExecution.continueAgent("stale-agent", { stage: "review", prompt: "Stale" }),
        ).rejects.toThrow("自动排查任务已停止");
        expect(await harness.manager.listTasks("prj_1")).toEqual([runningRetry]);
        expect(harness.createAgent).toHaveBeenCalledTimes(stageKind === "launch" ? 1 : 0);
        expect(continueAgent).toHaveBeenCalledTimes(stageKind === "launch" ? 1 : 2);

        retryCompletion.resolve();
        await harness.manager.stop();
        expect(executeRecord).toHaveBeenCalledTimes(2);
        expect(harness.recordStore.markOutcome).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ summary: "Retry completed" }),
        );
      } finally {
        oldStage.resolve({ lastMessage: "Cleanup" });
        retryCompletion.resolve();
        await harness.manager.stop();
      }
    },
  );

  it("drains a manual resumed retry when automatic troubleshooting was disabled during the old attempt", async () => {
    const verificationStarted = deferred<void>();
    const oldVerification = deferred<void>();
    const continueAgent = vi.fn(async () => ({ lastMessage: "Retry verified" }));
    const executeRecord = vi.fn<NonNullable<AlertTroubleshooterDefinition["executeRecord"]>>(
      async (execution) => {
        if (execution.item.attempts === 1) {
          const parent = await execution.launchAgent({
            stage: "parent_orchestration",
            title: "Original parent",
            prompt: "Investigate alert",
          });
          verificationStarted.resolve();
          await oldVerification.promise;
          return {
            agentId: parent.agentId,
            completion: { status: "succeeded", summary: "Stale verification" },
          };
        }
        const parent = await execution.continueAgent(execution.item.agentId!, {
          stage: "parent_orchestration",
          prompt: "Manual retry",
        });
        return {
          agentId: parent.agentId,
          completion: { status: "succeeded", summary: parent.lastMessage! },
        };
      },
    );
    const harness = createHarness({ resumeExistingTasks: true, executeRecord, continueAgent });
    try {
      await harness.manager.observeIncomingMessage("bot-1", message());
      await verificationStarted.promise;
      const original = (await harness.manager.listTasks("prj_1"))[0]!;
      harness.getState().data.alertConfig = config({ troubleshootingEnabled: false });
      await harness.manager.pauseTasks("prj_1", [original.id]);
      await harness.manager.enqueueRecord("prj_1", original.uniqueId);
      oldVerification.resolve();
      await harness.manager.stop();

      expect(await harness.manager.listTasks("prj_1")).toEqual([
        expect.objectContaining({
          id: original.id,
          status: "succeeded",
          attempts: 2,
          agentId: original.agentId,
        }),
      ]);
      expect(executeRecord).toHaveBeenCalledTimes(2);
      expect(harness.createAgent).toHaveBeenCalledOnce();
      expect(continueAgent).toHaveBeenCalledExactlyOnceWith(
        original.agentId,
        "Manual retry",
        undefined,
      );
      expect(harness.recordStore.markOutcome).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ summary: "Retry verified" }),
      );
    } finally {
      oldVerification.resolve();
      await harness.manager.stop();
    }
  });

  it("rechecks the attempt after completion persistence settles without consuming the queued resume", async () => {
    const persistenceStarted = deferred<void>();
    const oldPersistence = deferred<void>();
    const markOutcome = vi.fn<NonNullable<AlertTroubleshooterRecordStore["markOutcome"]>>(
      async ({ summary }) => {
        if (summary === "Original completion") {
          persistenceStarted.resolve();
          await oldPersistence.promise;
        }
      },
    );
    const continueAgent = vi.fn(async () => ({ lastMessage: "Completed" }));
    const executeRecord = vi.fn<NonNullable<AlertTroubleshooterDefinition["executeRecord"]>>(
      async (execution) => {
        const parent = await execution.continueAgent(execution.item.agentId ?? "original-parent", {
          stage: "parent_orchestration",
          prompt: "Verify result",
        });
        return {
          agentId: parent.agentId,
          completion: {
            status: "succeeded",
            summary: execution.item.attempts === 1 ? "Original completion" : "Retry completion",
          },
          completionWarning: execution.item.attempts === 1 ? "Stale warning" : undefined,
        };
      },
    );
    const harness = createHarness({
      config: config({ troubleshootingEnabled: false }),
      resumeExistingTasks: true,
      executeRecord,
      continueAgent,
      recordStoreOverrides: { markOutcome },
    });
    try {
      await harness.manager.enqueueResultId("prj_1", "3000");
      await persistenceStarted.promise;
      const original = (await harness.manager.listTasks("prj_1"))[0]!;
      await harness.manager.pauseTasks("prj_1", [original.id]);
      await harness.manager.enqueueRecord("prj_1", original.uniqueId);
      oldPersistence.resolve();
      await harness.manager.stop();

      expect(executeRecord).toHaveBeenCalledTimes(2);
      expect(await harness.manager.listTasks("prj_1")).toEqual([
        expect.objectContaining({
          id: original.id,
          status: "succeeded",
          attempts: 2,
          agentId: original.agentId,
          error: null,
        }),
      ]);
      expect(markOutcome).toHaveBeenCalledTimes(2);
      expect(markOutcome).toHaveBeenLastCalledWith(
        expect.objectContaining({ summary: "Retry completion" }),
      );
    } finally {
      oldPersistence.resolve();
      await harness.manager.stop();
    }
  });

  it("keeps the three-argument continuation callback when runtime env is absent", async () => {
    const continueAgent = vi.fn(async () => ({ lastMessage: "Completed" }));
    const harness = createHarness({
      continueAgent,
      executeRecord: async (execution) => {
        const resumed = await execution.continueAgent("original-parent", {
          stage: "review",
          prompt: "Continue review",
        });
        return {
          agentId: resumed.agentId,
          completion: { status: "succeeded", summary: resumed.lastMessage! },
        };
      },
    });
    try {
      await harness.manager.observeIncomingMessage("bot-1", message());
      await harness.manager.stop();
      expect(continueAgent).toHaveBeenCalledExactlyOnceWith(
        "original-parent",
        "Continue review",
        undefined,
      );
    } finally {
      await harness.manager.stop();
    }
  });

  it("forwards continuation env as runtime callback options without storing credentials in the task", async () => {
    const env = { FEISHU_BOT_APP_ID: "selected-bot", FEISHU_BOT_APP_SECRET: "runtime-only-secret" };
    const outputSchema = { type: "object", properties: { ok: { type: "boolean" } } };
    const continueAgent = vi.fn(async () => ({ lastMessage: "Original parent completed" }));
    const harness = createHarness({
      continueAgent,
      executeRecord: async (execution) => {
        const resumed = await execution.continueAgent("original-parent", {
          stage: "parent_orchestration",
          prompt: "Resume original artifacts",
          outputSchema,
          env,
        });
        return {
          agentId: resumed.agentId,
          completion: { status: "succeeded", summary: resumed.lastMessage! },
        };
      },
    });
    try {
      await harness.manager.observeIncomingMessage("bot-1", message());
      await harness.manager.stop();
      expect(continueAgent).toHaveBeenCalledExactlyOnceWith(
        "original-parent",
        "Resume original artifacts",
        outputSchema,
        env,
      );
      expect(harness.createAgent).not.toHaveBeenCalled();
      expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
        status: "succeeded",
        agentId: "original-parent",
      });
      expect(JSON.stringify(await harness.manager.listTasks("prj_1"))).not.toContain(
        env.FEISHU_BOT_APP_SECRET,
      );
    } finally {
      await harness.manager.stop();
    }
  });

  it("defers a claim-producing scan until the active parent finishes", async () => {
    let release!: () => void;
    const completion = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = createHarness({
      serializeScansWithExecution: true,
      waitForAgentCompletion: () => completion,
    });
    try {
      await harness.manager.observeIncomingMessage("bot-1", message());
      await vi.waitFor(() => expect(harness.createAgent).toHaveBeenCalledOnce());
      const scan = harness.manager.scanNow("prj_1", {
        lookbackMinutes: 60,
        excludeRecentMinutes: 0,
      });
      await Promise.resolve();
      expect(harness.scanMessages).not.toHaveBeenCalled();
      release();
      await scan;
      expect(harness.scanMessages).toHaveBeenCalledOnce();
    } finally {
      release();
      await harness.manager.stop();
    }
  });

  it("keeps realtime requests queued while a claim-producing scan is in flight", async () => {
    let release!: () => void;
    let started!: () => void;
    const scanStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const completion = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = createHarness({
      serializeScansWithExecution: true,
      scanMessages: async () => {
        started();
        await completion;
        return { events: [], failures: [], skipTablePoll: true };
      },
    });
    try {
      const scan = harness.manager.scanNow("prj_1", {
        lookbackMinutes: 60,
        excludeRecentMinutes: 0,
      });
      await scanStarted;
      await harness.manager.observeIncomingMessage("bot-1", message());
      expect(harness.createAgent).not.toHaveBeenCalled();
      release();
      await scan;
      await vi.waitFor(() => expect(harness.createAgent).toHaveBeenCalledOnce());
    } finally {
      release();
      await harness.manager.stop();
    }
  });
  it("silently ignores realtime messages that do not match the alert definition", async () => {
    const harness = createHarness({
      matchesAlert: () => false,
    });

    await expect(harness.manager.observeIncomingMessage("bot-1", message())).resolves.toBe(
      undefined,
    );

    expect(harness.recordStore.upsertMessage).not.toHaveBeenCalled();
    expect(await harness.manager.listTasks("prj_1")).toEqual([]);
    expect(harness.getState().data.alertRuntime).toMatchObject({
      lastListenerEventAt: "2026-09-06T08:00:00.000Z",
      lastListenerBotId: "bot-1",
      lastListenerChatId: "oc_alerts",
      lastListenerMessageId: "om-1",
      lastListenerMatchedAt: null,
    });
  });

  it("silently ignores scanned messages that do not match the alert definition", async () => {
    const harness = createHarness({
      config: config({
        schedule: {
          enabled: true,
          intervalMinutes: 30,
          lookbackMinutes: 120,
          excludeRecentMinutes: 0,
        },
      }),
      matchesAlert: () => false,
      scanMessages: async () => ({
        events: [message()],
        failures: [],
        auditFile: "/tmp/project/.tmp/bamboo-scan-audits/scan.json",
      }),
    });

    harness.manager.start();
    await vi.waitFor(() =>
      expect(harness.getState().data.alertRuntime).toMatchObject({
        status: "idle",
        lastScanFinishedAt: "2026-09-06T08:00:00.000Z",
        lastScanAuditFile: "/tmp/project/.tmp/bamboo-scan-audits/scan.json",
      }),
    );

    expect(harness.recordStore.upsertMessage).not.toHaveBeenCalled();
    expect(await harness.manager.listTasks("prj_1")).toEqual([]);
    await harness.manager.stop();
  });

  it("runs a one-off scan with the requested time range even when scheduled scanning is disabled", async () => {
    const auditFile = "/tmp/project/.tmp/bamboo-scan-audits/manual-scan.json";
    const harness = createHarness({
      config: config({
        troubleshootingEnabled: false,
        schedule: {
          enabled: false,
          intervalMinutes: 30,
          lookbackMinutes: 30,
          excludeRecentMinutes: 0,
        },
      }),
      scanMessages: async () => ({
        events: [message()],
        failures: [{ chatId: "oc_failed", chatName: "失败群", error: "读取失败" }],
        auditFile,
      }),
    });

    await expect(
      harness.manager.scanNow("prj_1", {
        lookbackMinutes: 120,
        excludeRecentMinutes: 1,
      }),
    ).resolves.toEqual({
      matchedCount: 1,
      failureCount: 1,
      auditFile,
    });

    expect(harness.scanMessages).toHaveBeenCalledWith({
      projectId: "prj_1",
      enqueueRecord: expect.any(Function),
      config: expect.any(Object),
      cwd: expect.any(String),
      trigger: "manual_scan",
      window: {
        start: new Date("2026-09-06T06:00:00.000Z"),
        end: new Date("2026-09-06T07:59:00.000Z"),
      },
    });
    expect(harness.recordStore.upsertMessage).toHaveBeenCalledWith(
      expect.objectContaining({ trigger: "manual_scan" }),
    );
    await vi.waitFor(async () =>
      expect(await harness.manager.listTasks("prj_1")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            uniqueId: "message_id:om-1",
            trigger: "manual_scan",
            status: "succeeded",
          }),
          expect.objectContaining({
            uniqueId: expect.stringContaining("scan:oc_failed:"),
            trigger: "manual_scan",
            status: "failed",
          }),
        ]),
      ),
    );
    expect(harness.getState().data.alertRuntime).toMatchObject({
      lastTrigger: "manual_scan",
      lastScanAuditFile: auditFile,
    });
    await harness.manager.stop();
  });

  it("keeps listening, scheduled scanning, and troubleshooting independently switchable", async () => {
    const harness = createHarness({
      config: config({
        listenEnabled: false,
        troubleshootingEnabled: false,
        schedule: {
          enabled: false,
          intervalMinutes: 30,
          lookbackMinutes: 120,
          excludeRecentMinutes: 0,
        },
      }),
    });

    await harness.manager.observeIncomingMessage("bot-1", message());
    harness.manager.start();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(harness.recordStore.upsertMessage).not.toHaveBeenCalled();
    expect(harness.scanMessages).not.toHaveBeenCalled();
    expect(harness.recordStore.listUnclaimed).not.toHaveBeenCalled();
    expect(harness.createAgent).not.toHaveBeenCalled();
    await harness.manager.stop();
  });

  it("polls unclaimed Base rows when the local queue is empty", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_table",
      uniqueId: "message_id:om_table",
      resultId: null,
      tableDate: "20260906",
      messageId: "om_table",
      chatId: "oc_alerts",
      chatName: "报警群",
      messageText: "来自多维表格的报警",
      messageTime: "2026-09-06T07:30:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({ records: [record] });

    harness.manager.start();
    await vi.waitFor(() => expect(harness.createAgent).toHaveBeenCalledTimes(1));

    expect(harness.recordStore.listUnclaimed).toHaveBeenCalledTimes(1);
    expect(harness.recordStore.markRunning).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: "rec_table" }),
    );
    expect(harness.recordStore.markSucceeded).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: "rec_table" }),
    );
    await harness.manager.stop();
  });

  it("records a table poll performed by scheduled scanning", async () => {
    const harness = createHarness({
      config: config({
        schedule: {
          enabled: true,
          intervalMinutes: 30,
          lookbackMinutes: 120,
          excludeRecentMinutes: 0,
        },
      }),
    });

    harness.manager.start();
    await vi.waitFor(() => expect(harness.recordStore.listUnclaimed).toHaveBeenCalledTimes(1));

    expect(harness.getState().data.alertRuntime).toMatchObject({
      lastQueuePollAt: "2026-09-06T08:00:00.000Z",
    });
    await harness.manager.stop();
  });

  it("honors the persisted table poll timestamp after restart", async () => {
    const harness = createHarness({
      config: config({ queuePollIntervalMinutes: 30 }),
      runtime: {
        status: "idle",
        lastQueuePollAt: "2026-09-06T07:45:00.000Z",
      },
    });

    harness.manager.start();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(harness.recordStore.listUnclaimed).not.toHaveBeenCalled();
    await harness.manager.stop();
  });

  it("records daily table permission failures in the task list with the actionable reason", async () => {
    const permissionError =
      "飞书机器人应用身份权限不足，请更新机器人权限（缺少 wiki:node:create；错误码 99991672）。请开通后重新执行任务。";
    const harness = createHarness({
      recordStoreOverrides: {
        listUnclaimed: vi.fn(async () => {
          throw new Error(permissionError);
        }),
      },
    });

    harness.manager.start();
    await vi.waitFor(async () => expect(await harness.manager.listTasks("prj_1")).toHaveLength(1));

    expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
      trigger: "table",
      status: "failed",
      error: `读取或创建日报多维表格失败：${permissionError}`,
    });
    await harness.manager.stop();
  });

  it("records realtime message ingestion permission failures in the task list", async () => {
    const permissionError =
      "飞书机器人应用身份权限不足，请更新机器人权限（缺少 base:record:create；错误码 99991672）。请开通后重新执行任务。";
    const harness = createHarness({
      recordStoreOverrides: {
        upsertMessage: vi.fn(async () => {
          throw new Error(permissionError);
        }),
      },
    });

    await expect(harness.manager.observeIncomingMessage("bot-1", message())).rejects.toThrow(
      `写入日报多维表格失败：${permissionError}`,
    );

    expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
      uniqueId: "message_id:om-1",
      messageId: "om-1",
      trigger: "message",
      status: "failed",
      error: `写入日报多维表格失败：${permissionError}`,
    });
  });

  it("does not complete a failed message-ingestion retry when the target record is still absent", async () => {
    const harness = createHarness({
      scanMessages: async () => [],
    });

    await expect(harness.manager.enqueueRecord("prj_1", "message_id:om-missing")).resolves.toBe(
      true,
    );
    await vi.waitFor(async () =>
      expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
        uniqueId: "message_id:om-missing",
        status: "failed",
        error:
          "重试写入日报多维表格后仍无法按 unique_id message_id:om-missing 读回记录，任务未完成",
      }),
    );

    expect(harness.createAgent).not.toHaveBeenCalled();
    await harness.manager.stop();
  });

  it("replays the exact audited message and promotes the local retry to the verified Base record", async () => {
    const recoverScannedMessage = vi.fn(async () => message());
    const harness = createHarness({
      recoverScannedMessage,
    });

    await expect(harness.manager.enqueueRecord("prj_1", "message_id:om-1")).resolves.toBe(true);
    await vi.waitFor(async () =>
      expect(await harness.manager.listTasks("prj_1")).toEqual([
        expect.objectContaining({
          recordId: "rec_om-1",
          uniqueId: "message_id:om-1",
          status: "succeeded",
        }),
      ]),
    );

    expect(recoverScannedMessage).toHaveBeenCalledWith({
      config: expect.any(Object),
      cwd: expect.any(String),
      messageId: "om-1",
    });
    expect(harness.scanMessages).not.toHaveBeenCalled();
    expect(harness.recordStore.upsertMessage).toHaveBeenCalledTimes(1);
    expect(harness.createAgent).toHaveBeenCalledTimes(1);
    await harness.manager.stop();
  });

  it("promotes a message-id retry to the Bamboo result-id returned by replay ingestion", async () => {
    const recoveredRecord: AlertTroubleshooterRecord = {
      recordId: "rec_result_19630485",
      uniqueId: "19630485",
      resultId: "19630485",
      tableDate: "20260909",
      messageId: "om-1",
      chatId: "oc_alerts",
      chatName: "报警群",
      messageText: "Bamboo 报警",
      messageTime: "2026-09-06T08:00:00.000Z",
      trigger: "manual",
    };
    const harness = createHarness({
      recoverScannedMessage: async () => message(),
      recordStoreOverrides: {
        upsertMessage: vi.fn(async () => recoveredRecord),
        getRecord: vi.fn(async ({ recordId }) =>
          recordId === recoveredRecord.recordId ? recoveredRecord : null,
        ),
      },
    });

    await expect(harness.manager.enqueueRecord("prj_1", "message_id:om-1")).resolves.toBe(true);
    await vi.waitFor(async () =>
      expect(await harness.manager.listTasks("prj_1")).toEqual([
        expect.objectContaining({
          recordId: "rec_result_19630485",
          uniqueId: "19630485",
          resultId: "19630485",
          messageId: "om-1",
          status: "succeeded",
        }),
      ]),
    );

    expect(harness.recordStore.getRecordByUniqueId).toHaveBeenCalledTimes(1);
    expect(harness.createAgent).toHaveBeenCalledTimes(1);
    await harness.manager.stop();
  });

  it("keeps a message-ingestion retry failed when its audited source message is unavailable", async () => {
    const harness = createHarness({
      recoverScannedMessage: async () => null,
    });

    await expect(harness.manager.enqueueRecord("prj_1", "message_id:om-missing")).resolves.toBe(
      true,
    );
    await vi.waitFor(async () =>
      expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
        uniqueId: "message_id:om-missing",
        status: "failed",
        error: "未能从扫描审计恢复目标消息 om-missing，无法重试写入归因记录表，任务未完成",
      }),
    );

    expect(harness.scanMessages).not.toHaveBeenCalled();
    expect(harness.recordStore.upsertMessage).not.toHaveBeenCalled();
    expect(harness.createAgent).not.toHaveBeenCalled();
    await harness.manager.stop();
  });

  it("retries a local table-poll failure without treating its synthetic id as a Base record", async () => {
    const listUnclaimed = vi
      .fn<AlertTroubleshooterRecordStore["listUnclaimed"]>()
      .mockRejectedValueOnce(new Error("日报服务暂时不可用"))
      .mockResolvedValue([]);
    const harness = createHarness({
      recordStoreOverrides: { listUnclaimed },
    });

    harness.manager.start();
    await vi.waitFor(async () =>
      expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
        status: "failed",
        error: "读取或创建日报多维表格失败：日报服务暂时不可用",
      }),
    );
    const failedTask = (await harness.manager.listTasks("prj_1"))[0]!;

    await expect(harness.manager.enqueueRecord("prj_1", failedTask.uniqueId)).resolves.toBe(true);
    await vi.waitFor(async () =>
      expect(
        findTask(await harness.manager.listTasks("prj_1"), failedTask.uniqueId, {
          status: "succeeded",
        }),
      ).toBeDefined(),
    );

    expect(listUnclaimed).toHaveBeenCalledTimes(2);
    expect(harness.recordStore.getRecord).not.toHaveBeenCalled();
    expect(harness.recordStore.markRetryScheduled).not.toHaveBeenCalled();
    expect(harness.recordStore.markFailed).not.toHaveBeenCalled();
    await harness.manager.stop();
  });

  it("automatically retries a persisted legacy stage task without calling the Base record API", async () => {
    const listUnclaimed = vi.fn<AlertTroubleshooterRecordStore["listUnclaimed"]>(async () => []);
    const harness = createHarness({
      config: config({ queuePollIntervalMinutes: 30 }),
      recordStoreOverrides: { listUnclaimed },
      maxAutomaticRetries: 3,
    });
    const queueDirectory = path.join(
      harness.paseoHome,
      "projects",
      "prj_1",
      "plugin-data",
      "test-alert-plugin",
    );
    mkdirSync(queueDirectory, { recursive: true });
    writeFileSync(
      path.join(queueDirectory, "alert-queue.json"),
      `${JSON.stringify(
        {
          version: 2,
          items: [
            {
              id: "legacy-table-poll",
              recordId: "failed:legacy-table-poll",
              uniqueId: "table_poll:2026-09-06T07:00:00.000Z",
              resultId: null,
              tableDate: "20260906",
              messageId: null,
              trigger: "table",
              status: "failed",
              matchedCount: 1,
              attempts: 0,
              queuedAt: "2026-09-06T07:00:00.000Z",
              updatedAt: "2026-09-06T07:00:00.000Z",
              nextRetryAt: "2026-09-06T07:30:00.000Z",
              agentId: null,
              error: "读取或创建日报多维表格失败：旧错误",
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    harness.manager.start();
    await vi.waitFor(async () =>
      expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
        id: "legacy-table-poll",
        status: "succeeded",
        attempts: 1,
      }),
    );

    expect(listUnclaimed).toHaveBeenCalledTimes(1);
    expect(harness.recordStore.getRecord).not.toHaveBeenCalled();
    expect(harness.recordStore.markRetryScheduled).not.toHaveBeenCalled();
    expect(harness.recordStore.markFailed).not.toHaveBeenCalled();
    await harness.manager.stop();
  });

  it("preserves the original stage error when a local table-poll retry also fails", async () => {
    const listUnclaimed = vi.fn<AlertTroubleshooterRecordStore["listUnclaimed"]>(async () => {
      throw new Error("飞书日报读取仍然失败");
    });
    const harness = createHarness({
      recordStoreOverrides: { listUnclaimed },
    });

    harness.manager.start();
    await vi.waitFor(async () => expect(await harness.manager.listTasks("prj_1")).toHaveLength(1));
    const failedTask = (await harness.manager.listTasks("prj_1"))[0]!;
    await harness.manager.enqueueRecord("prj_1", failedTask.uniqueId);

    await vi.waitFor(async () =>
      expect(
        findTask(await harness.manager.listTasks("prj_1"), failedTask.uniqueId, {
          excludedId: failedTask.id,
        }),
      ).toMatchObject({
        status: "failed",
        error: "读取或创建日报多维表格失败：飞书日报读取仍然失败",
      }),
    );
    expect(harness.recordStore.getRecord).not.toHaveBeenCalled();
    expect(harness.recordStore.markFailed).not.toHaveBeenCalled();
    await harness.manager.stop();
  });

  it("relocates a stale Base record by unique_id and persists the new record reference", async () => {
    const staleRecord: AlertTroubleshooterRecord = {
      recordId: "rec_stale",
      uniqueId: "19626626",
      resultId: "19626626",
      tableDate: "20260906",
      messageId: null,
      chatId: null,
      chatName: null,
      messageText: "Bamboo 对账报警",
      messageTime: "2026-09-06T07:30:00.000Z",
      trigger: "table",
    };
    const relocatedRecord = {
      ...staleRecord,
      recordId: "rec_current",
      tableDate: "20260907",
    };
    const harness = createHarness({
      records: [staleRecord],
      recordStoreOverrides: {
        getRecord: vi.fn(async () => {
          throw new Error("Lark API error: RecordIdNotFound (code: 1254043)");
        }),
        relocateRecord: vi.fn(async () => relocatedRecord),
        resolveExecutionContext: vi.fn(async () => ({
          wikiTarget: { spaceId: "space_current", parentNodeToken: "wiki_current" },
          closeContext: {
            baseToken: "base_current",
            tableId: "tbl_current",
            parentWikiToken: "wiki_current",
            targetSpaceId: "space_current",
          },
        })),
      },
    });

    harness.manager.start();
    await vi.waitFor(() =>
      expect(harness.recordStore.markRunning).toHaveBeenCalledWith(
        expect.objectContaining({
          recordId: "rec_current",
          tableDate: "20260907",
        }),
      ),
    );

    expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
      recordId: "rec_current",
      uniqueId: "19626626",
      tableDate: "20260907",
      status: "succeeded",
    });
    expect(harness.recordStore.resolveExecutionContext).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "prj_1",
        recordId: "rec_current",
        tableDate: "20260907",
      }),
    );
    await harness.manager.stop();
  });

  it("stops retrying when a stale Base record cannot be relocated", async () => {
    const staleRecord: AlertTroubleshooterRecord = {
      recordId: "rec_deleted",
      uniqueId: "19626626",
      resultId: "19626626",
      tableDate: "20260906",
      messageId: null,
      chatId: null,
      chatName: null,
      messageText: "Bamboo 对账报警",
      messageTime: "2026-09-06T07:30:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({
      records: [staleRecord],
      maxAutomaticRetries: 3,
      recordStoreOverrides: {
        getRecord: vi.fn(async () => {
          throw new Error("Lark API error: RecordIdNotFound (code: 1254043)");
        }),
        relocateRecord: vi.fn(async () => null),
      },
    });

    harness.manager.start();
    await vi.waitFor(async () =>
      expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
        status: "pending",
        nextRetryAt: null,
        error: "日报记录已迁移或删除，无法按 unique_id 19626626 重新定位；请刷新日报后重新创建任务",
      }),
    );

    expect(harness.recordStore.markRetryScheduled).not.toHaveBeenCalled();
    expect(harness.recordStore.markPending).not.toHaveBeenCalled();
    expect(harness.recordStore.markFailed).not.toHaveBeenCalled();
    await harness.manager.stop();
  });

  it.each(["pauseTasks", "deleteTasks"] as const)(
    "does not execute a task after %s during an asynchronous Project config read",
    async (operation) => {
      const configRead = deferred<projectConfigStorage.ProjectConfigReadResult>();
      const readConfig = vi
        .spyOn(projectConfigStorage, "readProjectConfigForProject")
        .mockReturnValueOnce(configRead.promise);
      const executeRecord = vi.fn(async () => {
        throw new Error("Obsolete task must not enter the execution callback");
      });
      const harness = createHarness({
        config: config({ promptTemplate: "owner={{owner_name}}" }),
        executeRecord,
      });

      try {
        await harness.manager.enqueueResultId("prj_1", "3000");
        await vi.waitFor(() => expect(readConfig).toHaveBeenCalledTimes(1));
        expect(executeRecord).not.toHaveBeenCalled();
        const task = (await harness.manager.listTasks("prj_1"))[0]!;
        expect(task.status).toBe("running");
        await harness.manager[operation]("prj_1", [task.id]);
        configRead.resolve({
          ok: true,
          config: { project: { variables: { ownerName: "settlement" } } },
          revision: null,
          configPath: projectConfigStorage.resolveGlobalProjectConfigPath(
            harness.paseoHome,
            "prj_1",
          ),
          mode: "single",
        });
        await harness.manager.stop();

        expect(executeRecord).not.toHaveBeenCalled();
        expect(harness.createAgent).not.toHaveBeenCalled();
        expect(harness.recordStore.markSucceeded).not.toHaveBeenCalled();
        expect(harness.recordStore.markFailed).not.toHaveBeenCalled();
      } finally {
        configRead.resolve({
          ok: false,
          error: { code: "invalid_project_config" },
        });
        await harness.manager.stop();
      }
    },
  );

  it("renders Project variables in a custom processing prompt", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_prompt",
      uniqueId: "message_id:om_prompt",
      resultId: null,
      tableDate: "20260906",
      messageId: "om_prompt",
      chatId: "oc_alerts",
      chatName: "报警群",
      messageText: "余额不一致",
      messageTime: "2026-09-06T07:30:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({
      config: config({
        promptTemplate:
          "owner={{owner_name}} project={{project_id}} record={{record_id}} message={{message_text}}",
      }),
      records: [record],
    });
    const configDirectory = path.join(harness.paseoHome, "projects", "prj_1");
    mkdirSync(configDirectory, { recursive: true });
    writeFileSync(
      path.join(configDirectory, "paseo.json"),
      `${JSON.stringify({ project: { variables: { ownerName: "settlement" } } }, null, 2)}\n`,
      "utf8",
    );

    harness.manager.start();
    await vi.waitFor(() => expect(harness.createAgent).toHaveBeenCalledTimes(1));

    expect(harness.createAgent.mock.calls[0]?.[0].initialPrompt).toBe(
      "owner=settlement project=prj_1 record=rec_prompt message=余额不一致",
    );
    await harness.manager.stop();
  });

  it("appends managed execution requirements to a custom processing prompt", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_prompt_appendix",
      uniqueId: "result_id:19562663",
      resultId: "19562663",
      tableDate: "20260908",
      messageId: null,
      chatId: null,
      chatName: null,
      messageText: "手动排查",
      messageTime: "2026-09-08T10:00:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({
      config: config({ promptTemplate: "自定义提示词：{{result_id}}" }),
      records: [record],
      recordStoreOverrides: {
        resolveWikiTarget: vi.fn(async () => ({
          spaceId: "space_daily",
          parentNodeToken: "wiki_daily",
        })),
      },
      buildPromptAppendix: ({ wikiTarget }) =>
        [
          `target_space_id：${wikiTarget?.spaceId ?? ""}`,
          `parent_wiki_token：${wikiTarget?.parentNodeToken ?? ""}`,
        ].join("\n"),
    });

    harness.manager.start();
    await vi.waitFor(() => expect(harness.createAgent).toHaveBeenCalledTimes(1));

    expect(harness.createAgent.mock.calls[0]?.[0].initialPrompt).toBe(
      [
        "自定义提示词：19562663",
        "",
        "target_space_id：space_daily",
        "parent_wiki_token：wiki_daily",
      ].join("\n"),
    );
    await harness.manager.stop();
  });

  it("waits for each task to finish before processing the next queued row", async () => {
    const records: AlertTroubleshooterRecord[] = [
      {
        recordId: "rec_first",
        uniqueId: "message_id:om_first",
        resultId: null,
        tableDate: "20260906",
        messageId: "om_first",
        chatId: "oc_alerts",
        chatName: "报警群",
        messageText: "第一条报警",
        messageTime: "2026-09-06T07:20:00.000Z",
        trigger: "table",
      },
      {
        recordId: "rec_second",
        uniqueId: "message_id:om_second",
        resultId: null,
        tableDate: "20260906",
        messageId: "om_second",
        chatId: "oc_alerts",
        chatName: "报警群",
        messageText: "第二条报警",
        messageTime: "2026-09-06T07:30:00.000Z",
        trigger: "table",
      },
    ];
    let releaseFirst!: () => void;
    const firstCompletion = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const harness = createHarness({
      records,
      waitForAgentCompletion: (agentId) =>
        agentId === "agent-1" ? firstCompletion : Promise.resolve(),
    });

    harness.manager.start();
    await vi.waitFor(() => expect(harness.createAgent).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(harness.createAgent).toHaveBeenCalledTimes(1);

    releaseFirst();
    await vi.waitFor(() => expect(harness.createAgent).toHaveBeenCalledTimes(2));
    await harness.manager.stop();
  });

  it("runs a manually selected Base row even when automatic troubleshooting is disabled", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_manual",
      uniqueId: "message_id:om_manual",
      resultId: null,
      tableDate: "20260906",
      messageId: "om_manual",
      chatId: "oc_alerts",
      chatName: "报警群",
      messageText: "手动调试",
      messageTime: "2026-09-06T07:30:00.000Z",
      trigger: "manual",
    };
    const harness = createHarness({
      config: config({ troubleshootingEnabled: false }),
      records: [record],
    });

    await expect(harness.manager.enqueueRecord("prj_1", "message_id:om_manual")).resolves.toBe(
      true,
    );
    await vi.waitFor(() => expect(harness.createAgent).toHaveBeenCalledTimes(1));

    expect(harness.recordStore.markRunning).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: "rec_manual" }),
    );
    await harness.manager.stop();
  });

  it("creates a manual Base record from Bamboo result_id and starts troubleshooting", async () => {
    const harness = createHarness({
      config: config({ troubleshootingEnabled: false }),
    });

    await expect(harness.manager.enqueueResultId("prj_1", "result_id:123456")).resolves.toBe(true);
    await vi.waitFor(() => expect(harness.createAgent).toHaveBeenCalledTimes(1));

    expect(harness.recordStore.upsertManualResult).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "prj_1",
        resultId: "123456",
      }),
    );
    expect(harness.recordStore.markRunning).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: "rec_result_123456" }),
    );
    await harness.manager.stop();
  });

  it("does not mark a record succeeded when the completion contract rejects the agent output", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_invalid_completion",
      uniqueId: "123456",
      resultId: "123456",
      tableDate: "20260906",
      messageId: "om_invalid_completion",
      chatId: "oc_alerts",
      chatName: "报警群",
      messageText: "Bamboo 对账报警 result_id=123456",
      messageTime: "2026-09-06T07:30:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({
      config: config({ queuePollIntervalMinutes: 30 }),
      records: [record],
      maxAutomaticRetries: 3,
      waitForAgentCompletion: async () => ({ lastMessage: "任务已完成" }),
      parseCompletion: () => {
        throw new Error("缺少结构化终态");
      },
    });

    harness.manager.start();
    await vi.waitFor(async () =>
      expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
        status: "failed",
        error: "缺少结构化终态",
        attempts: 1,
        nextRetryAt: "2026-09-06T08:30:00.000Z",
      }),
    );

    expect(harness.recordStore.markSucceeded).not.toHaveBeenCalled();
    expect(harness.recordStore.markRetryScheduled).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: "rec_invalid_completion" }),
    );
    expect(harness.recordStore.markFailed).not.toHaveBeenCalled();
    await harness.manager.stop();
  });

  it("persists not_support without treating the orchestrator result as already written", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_not_support",
      uniqueId: "19630485",
      resultId: "19630485",
      tableDate: "20260906",
      messageId: "om_not_support",
      chatId: "oc_alerts",
      chatName: "报警群",
      messageText: "Bamboo 多源规则报警",
      messageTime: "2026-09-06T07:30:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({
      records: [record],
      executeRecord: async () => ({
        agentId: "",
        completion: {
          status: "not_support",
          summary:
            "当前自动排障只支持离线 Hive Bamboo 规则，rule_type=multi_sources 暂不支持自动排查。",
        },
      }),
    });

    harness.manager.start();
    await vi.waitFor(async () =>
      expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
        status: "not_support",
        nextRetryAt: null,
      }),
    );

    expect(harness.recordStore.markOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        recordId: "rec_not_support",
        status: "not_support",
        summary:
          "当前自动排障只支持离线 Hive Bamboo 规则，rule_type=multi_sources 暂不支持自动排查。",
      }),
    );
    expect(harness.recordStore.markFailed).not.toHaveBeenCalled();
    await harness.manager.stop();
  });

  it("keeps an authorization blocker pending without scheduling another automatic retry", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_permission",
      uniqueId: "123456",
      resultId: "123456",
      tableDate: "20260906",
      messageId: "om_permission",
      chatId: "oc_alerts",
      chatName: "报警群",
      messageText: "Bamboo 对账报警 result_id=123456",
      messageTime: "2026-09-06T07:30:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({
      records: [record],
      maxAutomaticRetries: 3,
      waitForAgentCompletion: async () => {
        throw new Error("缺少 base:record:read 权限");
      },
      classifyFailure: ({ message: failureMessage }) => ({
        disposition: "pending",
        reason: failureMessage,
      }),
    });

    harness.manager.start();
    await vi.waitFor(async () =>
      expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
        status: "pending",
        error: "缺少 base:record:read 权限",
        attempts: 1,
        nextRetryAt: null,
      }),
    );

    expect(harness.recordStore.markPending).toHaveBeenCalledWith(
      expect.objectContaining({
        recordId: "rec_permission",
        error: "缺少 base:record:read 权限",
      }),
    );
    expect(harness.recordStore.markRetryScheduled).not.toHaveBeenCalled();
    expect(harness.recordStore.markFailed).not.toHaveBeenCalled();
    await harness.manager.stop();
  });

  it("rejects an invalid record before creating an agent", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_missing_result",
      uniqueId: "record_id:rec_missing_result",
      resultId: null,
      tableDate: "20260906",
      messageId: null,
      chatId: null,
      chatName: null,
      messageText: "缺少 result_id 的旧记录",
      messageTime: "2026-09-06T07:30:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({
      records: [record],
      validateRecord: (candidate) => {
        if (!candidate.resultId) throw new Error("缺少 result_id，已跳过 Agent 执行");
      },
    });

    harness.manager.start();
    await vi.waitFor(async () =>
      expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
        status: "failed",
        error: "缺少 result_id，已跳过 Agent 执行",
      }),
    );

    expect(harness.createAgent).not.toHaveBeenCalled();
    expect(harness.recordStore.markRunning).not.toHaveBeenCalled();
    expect(harness.recordStore.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: "rec_missing_result" }),
    );
    await harness.manager.stop();
  });

  it("preserves an exhausted resumable parent for manual retry and archives it only after success", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_exhausted_parent",
      uniqueId: "result_id:3000",
      resultId: "3000",
      tableDate: "20260906",
      messageId: null,
      chatId: "oc_alerts",
      chatName: "Test alerts",
      messageText: "Exhausted resumable task",
      messageTime: "2026-09-06T08:00:00.000Z",
      trigger: "table",
    };
    let failExecution = true;
    const harness = createHarness({
      config: config({ autoArchiveAgents: true }),
      records: [record],
      supportsAgentAutoArchive: true,
      resumeExistingTasks: true,
      maxAutomaticRetries: 3,
      executeRecord: async (execution) => {
        if (failExecution) throw new Error("fourth attempt failed");
        return {
          agentId: execution.item.agentId!,
          completion: { status: "succeeded", summary: "Manual retry completed" },
        };
      },
    });
    const store = new AlertTroubleshooterQueueStore(
      harness.paseoHome,
      "test-alert-plugin",
      () => new Date("2026-09-06T08:00:00.000Z"),
    );
    const originalResources = originalTaskResources(
      config({ autoArchiveAgents: true }).attributionRecordRoot,
    );
    const task = await store.enqueue("prj_1", {
      ...record,
      trigger: "manual",
      originalResources,
    });
    const retry = { intervalMinutes: 30, maxAutomaticRetries: 3 };
    for (let attempts = 1; attempts <= 3; attempts += 1) {
      expect((await store.claimNext("prj_1", retry))?.attempts).toBe(attempts);
      await store.attachAgent("prj_1", task.id, "original-parent");
      await store.fail("prj_1", task.id, `attempt ${attempts} failed`, retry);
      await store.enqueue("prj_1", {
        ...record,
        trigger: "manual",
        force: true,
        resumeExisting: true,
        originalResources,
      });
    }

    await harness.manager.enqueueRecord("prj_1", record.uniqueId);
    await harness.manager.stop();
    expect(await harness.manager.listTasks("prj_1")).toEqual([
      expect.objectContaining({
        id: task.id,
        status: "failed",
        attempts: 4,
        nextRetryAt: null,
        agentId: "original-parent",
      }),
    ]);
    expect(harness.archiveAgent).not.toHaveBeenCalled();

    failExecution = false;
    await harness.manager.enqueueRecord("prj_1", record.uniqueId);
    await harness.manager.stop();
    expect(await harness.manager.listTasks("prj_1")).toEqual([
      expect.objectContaining({
        id: task.id,
        status: "succeeded",
        attempts: 5,
        agentId: "original-parent",
      }),
    ]);
    expect(harness.createAgent).not.toHaveBeenCalled();
    expect(harness.archiveAgent).toHaveBeenCalledExactlyOnceWith("original-parent");
  });

  it("auto-archives the task agent after a successful terminal result", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_auto_archive",
      uniqueId: "result_id:3001",
      resultId: "3001",
      tableDate: "20260909",
      messageId: null,
      chatId: "oc_alerts",
      chatName: "报警群",
      messageText: "需要自动归档的报警",
      messageTime: "2026-09-09T08:00:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({
      config: config({ autoArchiveAgents: true }),
      records: [record],
      supportsAgentAutoArchive: true,
    });

    harness.manager.start();
    await vi.waitFor(() => expect(harness.archiveAgent).toHaveBeenCalledWith("agent-1"));

    expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
      status: "succeeded",
      agentId: "agent-1",
    });
    expect(harness.recordStore.markSucceeded.mock.invocationCallOrder[0]).toBeLessThan(
      harness.archiveAgent.mock.invocationCallOrder[0]!,
    );
    await harness.manager.stop();
  });

  it("keeps task agents active when automatic archiving is disabled", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_keep_agent",
      uniqueId: "result_id:3002",
      resultId: "3002",
      tableDate: "20260909",
      messageId: null,
      chatId: "oc_alerts",
      chatName: "报警群",
      messageText: "保留 Agent 的报警",
      messageTime: "2026-09-09T08:00:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({
      config: config({ autoArchiveAgents: false }),
      records: [record],
      supportsAgentAutoArchive: true,
    });

    harness.manager.start();
    await vi.waitFor(async () =>
      expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({ status: "succeeded" }),
    );

    expect(harness.archiveAgent).not.toHaveBeenCalled();
    await harness.manager.stop();
  });

  it("auto-archives every agent created by a multi-stage task attempt", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_multi_stage",
      uniqueId: "result_id:3003",
      resultId: "3003",
      tableDate: "20260909",
      messageId: null,
      chatId: "oc_alerts",
      chatName: "报警群",
      messageText: "多阶段排查报警",
      messageTime: "2026-09-09T08:00:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({
      config: config({ autoArchiveAgents: true }),
      records: [record],
      supportsAgentAutoArchive: true,
      executeRecord: async (execution) => {
        const investigation = await execution.launchAgent({
          stage: "investigation",
          title: "排查",
          prompt: "排查",
        });
        await execution.launchAgent({
          stage: "sop_summary",
          title: "SOP 汇总",
          prompt: "汇总",
        });
        const review = await execution.launchAgent({
          stage: "review",
          title: "审核",
          prompt: "审核",
        });
        return {
          agentId: investigation.agentId,
          completion: { status: "succeeded", summary: review.lastMessage ?? "审核通过" },
        };
      },
    });

    harness.manager.start();
    await vi.waitFor(() => expect(harness.archiveAgent).toHaveBeenCalledTimes(3));

    expect(harness.archiveAgent.mock.calls.map(([agentId]) => agentId)).toEqual([
      "agent-1",
      "agent-2",
      "agent-3",
    ]);
    await harness.manager.stop();
  });

  it("auto-archives an agent whose initial prompt fails", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_prompt_failure",
      uniqueId: "result_id:3004",
      resultId: "3004",
      tableDate: "20260909",
      messageId: null,
      chatId: "oc_alerts",
      chatName: "报警群",
      messageText: "首轮提示失败",
      messageTime: "2026-09-09T08:00:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({
      config: config({ autoArchiveAgents: true }),
      records: [record],
      supportsAgentAutoArchive: true,
      initialPromptError: new Error("模型启动失败"),
    });

    harness.manager.start();
    await vi.waitFor(() => expect(harness.archiveAgent).toHaveBeenCalledWith("agent-1"));

    expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
      status: "failed",
      error: "模型启动失败",
    });
    await harness.manager.stop();
  });

  it("does not change the task result when automatic archiving fails", async () => {
    const record: AlertTroubleshooterRecord = {
      recordId: "rec_archive_failure",
      uniqueId: "result_id:3005",
      resultId: "3005",
      tableDate: "20260909",
      messageId: null,
      chatId: "oc_alerts",
      chatName: "报警群",
      messageText: "归档接口失败",
      messageTime: "2026-09-09T08:00:00.000Z",
      trigger: "table",
    };
    const harness = createHarness({
      config: config({ autoArchiveAgents: true }),
      records: [record],
      supportsAgentAutoArchive: true,
      archiveAgent: async () => {
        throw new Error("归档服务不可用");
      },
    });

    harness.manager.start();
    await vi.waitFor(() => expect(harness.archiveAgent).toHaveBeenCalledTimes(1));
    await harness.manager.stop();

    expect((await harness.manager.listTasks("prj_1"))[0]).toMatchObject({
      status: "succeeded",
      error: null,
    });
    expect(harness.createAgent).toHaveBeenCalledTimes(1);
  });
});
