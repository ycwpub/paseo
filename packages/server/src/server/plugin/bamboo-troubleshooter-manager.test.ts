import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { PluginAppState } from "@getpaseo/protocol/messages";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  BambooTroubleshooterManager,
  buildRealtimeBambooScanWindow,
  buildScheduledBambooScanWindow,
  isBambooAlertMessage,
} from "./bamboo-troubleshooter-manager.js";
import type { AlertTroubleshooterRecordStore } from "./alert-troubleshooter-record-store.js";
import type { BambooAgentOrchestrator } from "./bamboo-agent-orchestrator.js";

const CONFIG = {
  version: 3 as const,
  enabled: true,
  listenEnabled: true,
  troubleshootingEnabled: true,
  botId: "bot-1",
  chats: [{ chatId: "oc_alerts", name: "结算报警群", groupId: "123" }],
  target: { kind: "default" as const },
  troubleshootingSopDoc: "https://example.com/wiki/sop",
  attributionRecordRoot: "https://example.com/wiki/records",
  recordTableUrl: "https://example.com/base/alerts?table=tbl_alerts",
  promptTemplate: "",
  queuePollIntervalMinutes: 5,
  schedule: {
    enabled: true,
    intervalMinutes: 30,
    lookbackMinutes: 120,
    excludeRecentMinutes: 30,
  },
};

function state(): PluginAppState {
  return {
    pluginId: "bamboo-reconciliation-troubleshooter",
    appId: "bamboo-troubleshooter-console",
    projectId: "prj_1",
    defaultAgent: { provider: "codex", model: "gpt-5.6" },
    knowledge: "",
    data: { bambooTroubleshooter: CONFIG },
    document: null,
    conversation: [],
    createdAt: "2026-09-04T00:00:00.000Z",
    updatedAt: "2026-09-04T00:00:00.000Z",
  };
}

function taskStatusAndError(task: ReturnType<BambooTroubleshooterManager["listTasks"]>[number]) {
  return { status: task.status, error: task.error };
}

function createCollectionOnlyHarness(paseoHome: string, troubleshootingEnabled = false) {
  let current = {
    ...state(),
    data: { bambooTroubleshooter: { ...CONFIG, troubleshootingEnabled } },
  };
  const event = {
    eventId: "history:om-collection",
    messageId: "om-collection",
    chatId: "oc_alerts",
    chatType: "group" as const,
    messageType: "interactive",
    threadId: null,
    rootMessageId: null,
    openId: null,
    unionId: null,
    text: "Bamboo 对账报警 result_id=123",
    createTime: Date.parse("2026-09-04T07:00:00.000Z"),
  };
  const record = {
    recordId: "rec_collection",
    uniqueId: "123",
    resultId: "123",
    tableDate: "20260904",
    messageId: event.messageId,
    chatId: event.chatId,
    chatName: "结算报警群",
    messageText: event.text,
    messageTime: "2026-09-04T07:00:00.000Z",
    trigger: "manual_scan" as const,
  };
  const recordStore: AlertTroubleshooterRecordStore = {
    upsertMessage: vi.fn(async () => record),
    listUnclaimed: vi.fn(async () => []),
    getRecord: vi.fn(async () => record),
    markRunning: vi.fn(async () => undefined),
    markSucceeded: vi.fn(async () => undefined),
    markFailed: vi.fn(async () => undefined),
  };
  const createAgent = vi.fn(async () => ({
    snapshot: { id: "manual-parent" },
    liveSnapshot: { id: "manual-parent" },
    background: true,
    initialPromptStarted: true,
    initialPromptError: null,
  }));
  const agentOrchestrator = vi.fn<BambooAgentOrchestrator>(async (input) => {
    const agent = await input.launchAgent({
      stage: "parent_orchestration",
      title: "Bamboo manual parent",
      prompt: input.prompt,
    });
    return {
      agentId: agent.agentId,
      completion: { status: "succeeded" as const, summary: "Done" },
    };
  });
  const listChatMessages = vi.fn(async () => [event]);
  const scanPublicGroups = vi.fn<
    NonNullable<ConstructorParameters<typeof BambooTroubleshooterManager>[0]["scanPublicGroups"]>
  >(async () => ({}));
  const manager = new BambooTroubleshooterManager({
    paseoHome,
    pluginService: {
      listAppProjects: () => [current],
      configureApp: (_pluginId, _appId, _projectId, _defaultAgent, data) => {
        current = { ...current, data: { ...current.data, ...data } };
        return current;
      },
    },
    projectRegistry: {
      get: async () => ({
        projectId: "prj_1",
        rootPath: paseoHome,
        kind: "non_git",
        displayName: "Collection test",
        projectKey: null,
        customName: null,
        customIconRevision: null,
        parentProjectId: null,
        createdAt: "2026-09-04T00:00:00.000Z",
        updatedAt: "2026-09-04T00:00:00.000Z",
        archivedAt: null,
      }),
    },
    assistantStore: { get: () => null },
    teamStore: { get: () => null },
    recordStore,
    createAgent: createAgent as never,
    createProjectWorkspace: async () => ({ workspaceId: "ws-1", cwd: paseoHome }),
    logger: createTestLogger(),
    now: () => new Date("2026-09-04T08:00:00.000Z"),
    agentOrchestrator,
    listChatMessages,
    scanPublicGroups,
  });
  return {
    manager,
    recordStore,
    createAgent,
    agentOrchestrator,
    listChatMessages,
    scanPublicGroups,
    updateConfig: (value: Record<string, unknown>) => {
      current = {
        ...current,
        data: { bambooTroubleshooter: { ...current.data.bambooTroubleshooter, ...value } },
      };
    },
  };
}

describe("BambooTroubleshooterManager", () => {
  it("uses persisted original scope for same-window initial scans after config changes", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-bamboo-original-scan-"));
    const h = createCollectionOnlyHarness(paseoHome, true);
    try {
      const request = { lookbackMinutes: 120, excludeRecentMinutes: 30 };
      await h.manager.scanNow("prj_1", request);
      await h.manager.stop();
      const first = h.scanPublicGroups.mock.calls[0]![0];
      rmSync(path.join(first.resultDirectory, "group-scan.json"));
      h.updateConfig({
        chats: [{ chatId: "oc_changed", name: "Changed group" }],
        troubleshootingSopDoc: "https://example.com/wiki/changed-sop",
        dateLookbackDays: 9,
      });
      await h.manager.scanNow("prj_1", request);
      await h.manager.stop();
      expect(h.scanPublicGroups).toHaveBeenCalledTimes(2);
      const second = h.scanPublicGroups.mock.calls[1]![0];
      expect(second.window).toEqual(first.window);
      expect(second.dateKeys).toEqual(first.dateKeys);
      expect(second.cwd).toBe(first.cwd);
      expect(second.resultDirectory).toBe(first.resultDirectory);
      expect(second.config.chats.map((chat) => chat.chatId)).toEqual(["oc_alerts"]);
      expect(second.config.troubleshootingSopDoc).toBe(CONFIG.troubleshootingSopDoc);
      expect(second.config.attributionRecordRoot).toBe(CONFIG.attributionRecordRoot);
    } finally {
      await h.manager.stop();
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });
  it("hands missing stdout with an original checkpoint to recovery without scanning again", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-bamboo-checkpoint-scan-"));
    const h = createCollectionOnlyHarness(paseoHome, true);
    try {
      const request = { lookbackMinutes: 120, excludeRecentMinutes: 30 };
      await h.manager.scanNow("prj_1", request);
      await h.manager.stop();
      const first = h.scanPublicGroups.mock.calls[0]![0];
      rmSync(path.join(first.resultDirectory, "group-scan.json"));
      writeFileSync(
        path.join(first.resultDirectory, "auto-orchestrator-state.json"),
        JSON.stringify({ next_action: "dispatch_required" }),
      );
      h.updateConfig({
        chats: [{ chatId: "oc_changed" }],
        troubleshootingSopDoc: "https://example.com/wiki/changed-sop",
      });
      await h.manager.scanNow("prj_1", request);
      await h.manager.stop();
      expect(h.scanPublicGroups).toHaveBeenCalledOnce();
      expect(
        JSON.parse(readFileSync(path.join(first.resultDirectory, "group-scan.json"), "utf8")),
      ).toHaveProperty("host_error");
    } finally {
      await h.manager.stop();
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });
  it("never guesses missing original inputs for an old same-window batch", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-bamboo-old-scan-"));
    const h = createCollectionOnlyHarness(paseoHome, true);
    try {
      const request = { lookbackMinutes: 120, excludeRecentMinutes: 30 };
      await h.manager.scanNow("prj_1", request);
      await h.manager.stop();
      const first = h.scanPublicGroups.mock.calls[0]![0];
      rmSync(path.join(first.resultDirectory, "group-scan.json"));
      const file = path.join(
        paseoHome,
        "plugins/bamboo-reconciliation-troubleshooter/workflow-requests.json",
      );
      const stored = JSON.parse(readFileSync(file, "utf8"));
      delete stored.entries[0].record.extra.paseoWorkflow.scanInputs;
      writeFileSync(file, JSON.stringify(stored));
      h.updateConfig({
        chats: [{ chatId: "oc_changed" }],
        troubleshootingSopDoc: "https://example.com/wiki/changed-sop",
      });
      await h.manager.scanNow("prj_1", request);
      await h.manager.stop();
      expect(h.scanPublicGroups).toHaveBeenCalledOnce();
      expect(
        JSON.parse(readFileSync(path.join(first.resultDirectory, "group-scan.json"), "utf8")),
      ).toMatchObject({ host_error: expect.stringContaining("original paseoWorkflow.scanInputs") });
    } finally {
      await h.manager.stop();
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });
  it("keeps parent prompts on original scope while new-window scans use new groups normally", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-bamboo-new-groups-"));
    const h = createCollectionOnlyHarness(paseoHome, true);
    try {
      h.scanPublicGroups.mockImplementationOnce(async () => {
        h.updateConfig({
          chats: [{ chatId: "oc_changed" }],
          troubleshootingSopDoc: "https://example.com/wiki/changed-sop",
        });
        return {};
      });
      await h.manager.scanNow("prj_1", { lookbackMinutes: 120, excludeRecentMinutes: 30 });
      await h.manager.stop();
      const prompt = (
        h.createAgent.mock.calls as unknown as Array<[{ initialPrompt: string }]>
      )[0]![0].initialPrompt;
      expect(prompt).toContain(CONFIG.troubleshootingSopDoc);
      expect(prompt).toContain("oc_alerts");
      expect(prompt).not.toContain("oc_changed");
      expect(prompt).not.toContain("changed-sop");
      await h.manager.scanNow("prj_1", { lookbackMinutes: 60, excludeRecentMinutes: 30 });
      await h.manager.stop();
      expect(h.scanPublicGroups).toHaveBeenCalledTimes(2);
      const second = h.scanPublicGroups.mock.calls[1]![0];
      expect(second.config.chats.map((chat) => chat.chatId)).toEqual(["oc_changed"]);
      expect(second.config.troubleshootingSopDoc).toBe("https://example.com/wiki/changed-sop");
      expect(second.resultDirectory).not.toBe(h.scanPublicGroups.mock.calls[0]![0].resultDirectory);
    } finally {
      await h.manager.stop();
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });
  it("keeps a manual group scan collection-only when automatic troubleshooting is disabled", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-bamboo-collection-"));
    const harness = createCollectionOnlyHarness(paseoHome);
    try {
      const summary = await harness.manager.scanNow("prj_1", {
        lookbackMinutes: 120,
        excludeRecentMinutes: 30,
      });
      await harness.manager.stop();
      expect(summary).toMatchObject({ matchedCount: 1, failureCount: 0 });
      expect(harness.recordStore.upsertMessage).toHaveBeenCalledWith(
        expect.objectContaining({ trigger: "manual_scan" }),
      );
      expect(harness.listChatMessages).toHaveBeenCalledOnce();
      expect(harness.scanPublicGroups).not.toHaveBeenCalled();
      expect(harness.agentOrchestrator).not.toHaveBeenCalled();
      expect(harness.createAgent).not.toHaveBeenCalled();
      expect(harness.manager.listTasks("prj_1")).toEqual([
        expect.objectContaining({ status: "queued", trigger: "manual_scan", attempts: 0 }),
      ]);
    } finally {
      await harness.manager.stop();
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });

  it("still launches an explicitly selected result with automatic troubleshooting disabled", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-bamboo-manual-result-"));
    const harness = createCollectionOnlyHarness(paseoHome);
    try {
      await harness.manager.scanNow("prj_1", { lookbackMinutes: 120, excludeRecentMinutes: 30 });
      await harness.manager.stop();
      expect(await harness.manager.enqueueResultId("prj_1", "456")).toBe(true);
      await harness.manager.stop();
      expect(harness.createAgent).toHaveBeenCalledOnce();
      expect(harness.agentOrchestrator).toHaveBeenCalledWith(
        expect.objectContaining({
          record: expect.objectContaining({ resultId: "456" }),
          item: expect.objectContaining({ trigger: "manual" }),
        }),
        undefined,
      );
      expect(harness.listChatMessages).toHaveBeenCalledOnce();
      expect(harness.scanPublicGroups).not.toHaveBeenCalled();
      expect(harness.manager.listTasks("prj_1")).toHaveLength(2);
      expect(harness.manager.listTasks("prj_1")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ resultId: "456", status: "succeeded", trigger: "manual" }),
          expect.objectContaining({
            resultId: "123",
            status: "queued",
            trigger: "manual_scan",
            attempts: 0,
          }),
        ]),
      );
    } finally {
      await harness.manager.stop();
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });

  it("builds the requested two-hour window while excluding the newest half hour", () => {
    const now = new Date("2026-09-04T08:00:00.000Z");
    const window = buildScheduledBambooScanWindow(now, CONFIG);
    expect(window.start.toISOString()).toBe("2026-09-04T06:00:00.000Z");
    expect(window.end.toISOString()).toBe("2026-09-04T07:30:00.000Z");
  });

  it("recognizes interactive Bamboo alarm cards", () => {
    expect(isBambooAlertMessage("Bamboo 对账报警 result_id=123", "interactive")).toBe(true);
    expect(isBambooAlertMessage("离线数据质量告警", "interactive")).toBe(true);
    expect(isBambooAlertMessage("普通聊天消息", "text")).toBe(false);
  });

  it("routes realtime cards locally and queues the original public group plan without SDK claims", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-bamboo-test-"));
    let current = state();
    const workspaceCwd = path.join(paseoHome, "project");
    const scanPublicGroups = vi.fn(async () => ({
      success: true,
      scan: {
        groups: [{ group_id: "oc_alerts", scan_status: "succeeded", inserted: 1, skipped: 0 }],
      },
      troubleshoot: { awaiting_model_results: [{ result_id: "456" }] },
    }));
    const listChatMessages = vi.fn(async () => [
      {
        eventId: "history:om-2",
        messageId: "om-2",
        chatId: "oc_alerts",
        chatType: "group" as const,
        messageType: "interactive",
        threadId: null,
        rootMessageId: null,
        openId: null,
        unionId: null,
        senderType: "app",
        displayName: "Bamboo",
        topicName: "报警",
        text: "Bamboo 对账报警 result_id=456",
        createTime: Date.parse("2026-09-04T07:30:00.000Z"),
      },
      {
        eventId: "history:om-unrelated",
        messageId: "om-unrelated",
        chatId: "oc_alerts",
        chatType: "group" as const,
        messageType: "interactive",
        threadId: null,
        rootMessageId: null,
        openId: null,
        unionId: null,
        senderType: "app",
        displayName: "其他系统",
        topicName: "报警",
        text: "其他系统报警，请及时处理",
        createTime: Date.parse("2026-09-04T07:29:00.000Z"),
      },
    ]);
    const createAgent = vi.fn(async () => ({
      snapshot: { id: "agent-1" },
      liveSnapshot: { id: "agent-1" },
      background: true,
      initialPromptStarted: true,
      initialPromptError: null,
    }));
    const records = new Map<
      string,
      Awaited<ReturnType<AlertTroubleshooterRecordStore["getRecord"]>>
    >();
    const recordStore: AlertTroubleshooterRecordStore = {
      upsertMessage: vi.fn(async ({ event, trigger }) => {
        const resultId = event.text.match(/result_id=(\d+)/u)?.[1] ?? null;
        const record = {
          recordId: `rec_${event.messageId}`,
          uniqueId: resultId ?? `message_id:${event.messageId}`,
          resultId,
          tableDate: "20260904",
          messageId: event.messageId,
          chatId: event.chatId,
          chatName: "结算报警群",
          messageText: event.text,
          messageTime: new Date(event.createTime ?? 0).toISOString(),
          trigger,
        };
        records.set(record.recordId, record);
        return record;
      }),
      listUnclaimed: vi.fn(async () => []),
      getRecord: vi.fn(async ({ recordId }) => records.get(recordId) ?? null),
      markRunning: vi.fn(async () => undefined),
      markSucceeded: vi.fn(async () => undefined),
      markFailed: vi.fn(async () => undefined),
    };
    const manager = new BambooTroubleshooterManager({
      paseoHome,
      pluginService: {
        listAppProjects: () => [current],
        configureApp: (_pluginId, _appId, _projectId, _defaultAgent, data) => {
          current = { ...current, data: { ...current.data, ...data } };
          return current;
        },
      },
      projectRegistry: {
        get: async () => ({
          projectId: "prj_1",
          rootPath: "/tmp/project",
          kind: "non_git",
          displayName: "结算项目",
          projectKey: null,
          customName: null,
          customIconRevision: null,
          parentProjectId: null,
          createdAt: "2026-09-04T00:00:00.000Z",
          updatedAt: "2026-09-04T00:00:00.000Z",
          archivedAt: null,
        }),
      },
      assistantStore: { get: () => null },
      teamStore: { get: () => null },
      recordStore,
      agentOrchestrator: async (input) => {
        const agent = await input.launchAgent({
          stage: "parent_orchestration",
          title: "Bamboo 对账自动排查",
          prompt: input.prompt,
          notifyOnFinish: true,
          env: input.commandEnvironment as Record<string, string>,
        });
        return {
          agentId: agent.agentId,
          completion: {
            status: "succeeded",
            summary: "排查完成",
            documentUrl: "https://example.com/wiki/result",
          },
        };
      },
      createAgent: createAgent as never,
      waitForAgentCompletion: async () => ({
        lastMessage:
          '{"status":"succeeded","summary":"排查完成","feishu_doc_url":"https://example.com/wiki/result"}',
      }),
      createProjectWorkspace: async () => ({ workspaceId: "ws-1", cwd: workspaceCwd }),
      logger: createTestLogger(),
      now: () => new Date("2026-09-04T08:00:00.000Z"),
      listChatMessages,
      scanPublicGroups,
      resolveCommandEnvironment: () => ({
        LARK_CLI_APP_ID: "selected-bot",
        LARK_CLI_APP_SECRET: "test-secret",
      }),
    });

    const event = {
      eventId: "evt-1",
      messageId: "om-1",
      chatId: "oc_alerts",
      chatType: "group",
      messageType: "interactive",
      threadId: null,
      rootMessageId: null,
      openId: null,
      unionId: null,
      senderType: "app",
      displayName: "Bamboo",
      topicName: "报警",
      text: "Bamboo 对账报警 result_id=123",
      createTime: Date.parse("2026-09-04T07:59:00.000Z"),
    };
    try {
      await manager.observeIncomingMessage("bot-1", {
        ...event,
        eventId: "evt-unrelated",
        messageId: "om-unrelated-realtime",
        displayName: "其他系统",
        text: "其他系统报警，请及时处理",
      });
      await manager.observeIncomingMessage("bot-1", event);
      await vi.waitFor(() => expect(createAgent).toHaveBeenCalledTimes(1));
      await manager.observeIncomingMessage("bot-1", event);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(recordStore.upsertMessage).not.toHaveBeenCalled();
      expect(recordStore.markRunning).not.toHaveBeenCalled();
      expect(createAgent).toHaveBeenCalledTimes(1);
      expect(createAgent.mock.calls[0]?.[0]).toMatchObject({
        provider: "codex/gpt-5.6",
        cwd: workspaceCwd,
        workspaceId: "ws-1",
        background: true,
        notifyOnFinish: true,
        env: { LARK_CLI_APP_ID: "selected-bot", LARK_CLI_APP_SECRET: "test-secret" },
      });
      const realtime = buildRealtimeBambooScanWindow(
        new Date("2026-09-04T08:00:00.000Z"),
        event.createTime,
      );
      expect(realtime.start.toISOString()).toBe("2026-09-04T07:49:00.000Z");
      expect(realtime.end.toISOString()).toBe("2026-09-04T08:00:00.000Z");

      manager.start();
      await vi.waitFor(() =>
        expect(manager.listTasks("prj_1").map(taskStatusAndError)).toEqual([
          { status: "succeeded", error: null },
          { status: "succeeded", error: null },
        ]),
      );
      expect(createAgent).toHaveBeenCalledTimes(2);
      expect(scanPublicGroups).toHaveBeenCalledOnce();
      expect(scanPublicGroups).toHaveBeenCalledWith(
        expect.objectContaining({
          cwd: workspaceCwd,
          window: {
            start: new Date("2026-09-04T06:00:00.000Z"),
            end: new Date("2026-09-04T07:30:00.000Z"),
          },
          commandEnvironment: {
            LARK_CLI_APP_ID: "selected-bot",
            LARK_CLI_APP_SECRET: "test-secret",
          },
        }),
      );
      expect(listChatMessages).not.toHaveBeenCalled();
      expect(recordStore.upsertMessage).not.toHaveBeenCalled();
      expect(recordStore.listUnclaimed).not.toHaveBeenCalled();
      expect(recordStore.markRunning).not.toHaveBeenCalled();
      const parentInput = createAgent.mock.calls[1]?.[0] as { initialPrompt?: string } | undefined;
      const parentPrompt = parentInput?.initialPrompt ?? "";
      expect(parentPrompt).toContain("guide alarms-troubleshoot-closed");
      expect(parentPrompt).not.toContain("test-secret");
    } finally {
      await manager.stop();
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });

  it("keeps an overlapping scan window so newer records cannot hide an older missed alert", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-bamboo-scan-test-"));
    let current = {
      ...state(),
      data: {
        bambooTroubleshooter: {
          ...CONFIG,
          troubleshootingEnabled: false,
          chats: [
            { chatId: "oc_failed", name: "失败群" },
            { chatId: "oc_ok", name: "正常群" },
          ],
        },
      },
    };
    const listChatMessages = vi.fn(async (_botId: string, chatId: string) => {
      if (chatId === "oc_failed") throw new Error("临时网络错误");
      return [];
    });
    const recordStore = {
      upsertMessage: vi.fn(),
      listUnclaimed: vi.fn(async () => []),
      getRecord: vi.fn(),
      getRecordByUniqueId: vi.fn(),
      markRunning: vi.fn(),
      markSucceeded: vi.fn(),
      markPaused: vi.fn(),
      markFailed: vi.fn(),
      getLatestMessageTimeByChat: vi.fn(async ({ chatId }: { chatId: string }) =>
        chatId === "oc_ok" ? Date.parse("2026-09-04T07:00:00.000Z") : null,
      ),
    } satisfies AlertTroubleshooterRecordStore;
    const manager = new BambooTroubleshooterManager({
      paseoHome,
      pluginService: {
        listAppProjects: () => [current],
        configureApp: (_pluginId, _appId, _projectId, _defaultAgent, data) => {
          current = { ...current, data: { ...current.data, ...data } };
          return current;
        },
      },
      projectRegistry: {
        get: async () => ({
          projectId: "prj_1",
          rootPath: "/tmp/project",
          kind: "non_git",
          displayName: "结算项目",
          projectKey: null,
          customName: null,
          customIconRevision: null,
          parentProjectId: null,
          createdAt: "2026-09-04T00:00:00.000Z",
          updatedAt: "2026-09-04T00:00:00.000Z",
          archivedAt: null,
        }),
      },
      assistantStore: { get: () => null },
      teamStore: { get: () => null },
      recordStore,
      createAgent: vi.fn() as never,
      createProjectWorkspace: async () => ({ workspaceId: "ws-1", cwd: "/tmp/project" }),
      logger: createTestLogger(),
      now: () => new Date("2026-09-04T08:00:00.000Z"),
      listChatMessages,
    });

    try {
      manager.start();
      await vi.waitFor(() => expect(listChatMessages).toHaveBeenCalledTimes(2));
      expect(listChatMessages).toHaveBeenCalledWith("bot-1", "oc_ok", {
        start: new Date("2026-09-04T06:00:00.000Z"),
        end: new Date("2026-09-04T07:30:00.000Z"),
      });
      expect(recordStore.getLatestMessageTimeByChat).not.toHaveBeenCalled();
      expect(manager.listTasks("prj_1")).toEqual([
        expect.objectContaining({
          trigger: "schedule",
          status: "failed",
          error: "扫描飞书群 失败群 失败：临时网络错误",
        }),
      ]);
    } finally {
      await manager.stop();
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });
});
