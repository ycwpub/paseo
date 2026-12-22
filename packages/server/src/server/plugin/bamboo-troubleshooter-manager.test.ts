import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BambooTroubleshooterConfigSchema, type PluginAppState } from "@getpaseo/protocol/messages";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  BambooTroubleshooterManager,
  buildRealtimeBambooScanWindow,
  buildScheduledBambooScanWindow,
  isBambooAlertMessage,
  listConfiguredBambooProjects,
} from "./bamboo-troubleshooter-manager.js";
import { PluginDisabledError, PluginNotInstalledError } from "./plugin-service.js";
import type {
  AlertTroubleshooterRecord,
  AlertTroubleshooterRecordStore,
} from "./alert-troubleshooter-record-store.js";
import type { BambooAgentOrchestrator } from "./bamboo-agent-orchestrator.js";
import type { NormalizedLarkMessageEvent } from "../channels/lark/lark-message-format.js";
import * as publicLoop from "./bamboo-public-closed-loop.js";

const directories: string[] = [];
const managers: BambooTroubleshooterManager[] = [];
afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.stop()));
  directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true }));
  vi.restoreAllMocks();
});
const CONFIG = {
  version: 3 as const,
  enabled: true,
  listenEnabled: true,
  troubleshootingEnabled: true,
  botId: "bot-1",
  chats: [{ chatId: "oc_alerts", name: "结算报警群" }],
  target: { kind: "default" as const },
  troubleshootingSopDoc: "https://example.com/wiki/sop",
  attributionRecordRoot: "https://example.feishu.cn/wiki/wiki_records",
  promptTemplate: "",
  queuePollIntervalMinutes: 5,
  schedule: { enabled: true, intervalMinutes: 30, lookbackMinutes: 120, excludeRecentMinutes: 30 },
};
function event(resultId = "123", messageId = "om-1"): NormalizedLarkMessageEvent {
  return {
    eventId: `event:${messageId}`,
    messageId,
    chatId: "oc_alerts",
    chatType: "group",
    messageType: "interactive",
    threadId: null,
    rootMessageId: null,
    openId: null,
    unionId: null,
    text: `Bamboo 对账报警 result_id=${resultId}`,
    createTime: Date.parse("2026-09-04T07:00:00Z"),
  };
}
function baseRecord(message = event()): AlertTroubleshooterRecord {
  const resultId = message.text.match(/result_id=(\d+)/u)?.[1] ?? "123";
  return {
    recordId: `rec_${resultId}`,
    uniqueId: resultId,
    resultId,
    tableDate: "20260904",
    messageId: message.messageId,
    chatId: message.chatId,
    chatName: "结算报警群",
    messageText: message.text,
    messageTime: "2026-09-04T07:00:00Z",
    trigger: "message",
  };
}
function harness(
  troubleshootingEnabled = true,
  overrides: Partial<ConstructorParameters<typeof BambooTroubleshooterManager>[0]> = {},
) {
  const home = mkdtempSync(path.join(tmpdir(), "paseo-bamboo-native-"));
  directories.push(home);
  let current: PluginAppState = {
    pluginId: "bamboo-reconciliation-troubleshooter",
    appId: "bamboo-troubleshooter-console",
    projectId: "prj_1",
    defaultAgent: { provider: "codex", model: "gpt-5.6" },
    knowledge: "",
    data: { bambooTroubleshooter: { ...CONFIG, troubleshootingEnabled } },
    document: null,
    conversation: [],
    createdAt: "2026-09-04T00:00:00Z",
    updatedAt: "2026-09-04T00:00:00Z",
  };
  const records = new Map<string, AlertTroubleshooterRecord>();
  const recordStore: AlertTroubleshooterRecordStore = {
    upsertMessage: vi.fn(async ({ event: message, trigger }) => {
      const candidate = baseRecord(message);
      const record = records.get(candidate.recordId) ?? { ...candidate, trigger };
      records.set(record.recordId, record);
      return record;
    }),
    listUnclaimed: vi.fn(async () => []),
    getRecord: vi.fn(async ({ recordId }) => records.get(recordId) ?? null),
    getRecordByUniqueId: vi.fn(
      async ({ uniqueId }) =>
        [...records.values()].find((record) => record.uniqueId === uniqueId) ?? null,
    ),
    resolveExecutionContext: vi.fn(async () => ({
      wikiTarget: { spaceId: "space_native", parentNodeToken: "wiki_daily" },
      closeContext: {
        baseToken: "base_native",
        tableId: "table_native",
        parentWikiToken: "wiki_daily",
        targetSpaceId: "space_native",
      },
    })),
    markRunning: vi.fn(async () => undefined),
    markSucceeded: vi.fn(async () => undefined),
    markFailed: vi.fn(async () => undefined),
  };
  const createAgent = vi.fn(async (_input: { initialPrompt: string }) => ({
    snapshot: { id: "parent-1" },
    liveSnapshot: { id: "parent-1" },
    background: true,
    initialPromptStarted: true,
    initialPromptError: null,
  }));
  const agentOrchestrator = vi.fn<BambooAgentOrchestrator>(async (input) => {
    const agent = await input.launchAgent({
      stage: "parent_orchestration",
      title: "Bamboo",
      prompt: input.prompt,
    });
    return { agentId: agent.agentId, completion: { status: "succeeded", summary: "Done" } };
  });
  const listChatMessages = vi.fn(async (_bot: unknown, _chat: string, _window: unknown) => [
    event(),
  ]);
  const publicCommand = vi
    .spyOn(publicLoop, "runPublicBambooCommand")
    .mockRejectedValue(new Error("Unexpected public group scan"));
  const manager = new BambooTroubleshooterManager({
    paseoHome: home,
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
        rootPath: home,
        kind: "non_git",
        displayName: "结算项目",
        projectKey: null,
        customName: null,
        customIconRevision: null,
        parentProjectId: null,
        createdAt: "2026-09-04T00:00:00Z",
        updatedAt: "2026-09-04T00:00:00Z",
        archivedAt: null,
      }),
    },
    assistantStore: { get: () => null },
    teamStore: { get: () => null },
    recordStore,
    createAgent: createAgent as never,
    createProjectWorkspace: async () => ({ workspaceId: "ws-1", cwd: home }),
    logger: createTestLogger(),
    now: () => new Date("2026-09-04T08:00:00Z"),
    agentOrchestrator,
    listChatMessages,
    ...overrides,
  });
  managers.push(manager);
  return {
    home,
    manager,
    records,
    recordStore,
    createAgent,
    agentOrchestrator,
    listChatMessages,
    publicCommand,
    updateConfig: (patch: Record<string, unknown>) => {
      current = {
        ...current,
        data: { bambooTroubleshooter: { ...current.data.bambooTroubleshooter, ...patch } },
      };
    },
  };
}
const range = { lookbackMinutes: 120, excludeRecentMinutes: 30 };
describe("BambooTroubleshooterManager", () => {
  it("uses native scan and verified Base ids before launching AI", async () => {
    const h = harness();
    const summary = await h.manager.scanNow("prj_1", range);
    await h.manager.stop();
    expect(summary).toMatchObject({ matchedCount: 1, failureCount: 0 });
    expect(h.listChatMessages).toHaveBeenCalledWith("bot-1", "oc_alerts", {
      start: new Date("2026-09-04T06:00:00Z"),
      end: new Date("2026-09-04T07:30:00Z"),
    });
    expect(h.recordStore.upsertMessage).toHaveBeenCalledOnce();
    expect(h.publicCommand).not.toHaveBeenCalled();
    expect(await h.manager.listTasks("prj_1")).toEqual([
      expect.objectContaining({ recordId: "rec_123", resultId: "123", status: "succeeded" }),
    ]);
    expect(h.agentOrchestrator.mock.calls[0]?.[0].record.recordId).toBe("rec_123");
    expect(h.recordStore.markRunning).not.toHaveBeenCalled();
  });
  it("deduplicates realtime and scanned messages for the same result", async () => {
    const h = harness();
    await h.manager.observeIncomingMessage("bot-1", event());
    await h.manager.stop();
    h.listChatMessages.mockResolvedValue([
      event("123", "om-resend"),
      event("456", "om-2"),
      {
        ...event("789", "om-unrelated"),
        text: "其他系统报警",
      },
    ]);
    await h.manager.scanNow("prj_1", range);
    await h.manager.stop();
    expect(h.records.size).toBe(2);
    expect(h.createAgent).toHaveBeenCalledTimes(2);
    expect(await h.manager.listTasks("prj_1")).toHaveLength(2);
    expect(h.publicCommand).not.toHaveBeenCalled();
  });
  it("never starts AI after a Base insertion or readback failure", async () => {
    const h = harness();
    vi.mocked(h.recordStore.upsertMessage).mockRejectedValue(new Error("Base readback failed"));
    const summary = await h.manager.scanNow("prj_1", range);
    await h.manager.stop();
    expect(summary.failureCount).toBe(1);
    expect(h.createAgent).not.toHaveBeenCalled();
    expect(h.agentOrchestrator).not.toHaveBeenCalled();
    expect(await h.manager.listTasks("prj_1")).toEqual([
      expect.objectContaining({
        status: "failed",
        error: expect.stringContaining("Base readback failed"),
      }),
    ]);
  });
  it("substitutes plugin and Project variables in the actual Agent prompt", async () => {
    const h = harness();
    const configDirectory = path.join(h.home, "projects", "prj_1");
    mkdirSync(configDirectory, { recursive: true });
    writeFileSync(
      path.join(configDirectory, "paseo.json"),
      JSON.stringify({ project: { variables: { ownerName: "settlement" } } }),
    );
    h.updateConfig({
      promptTemplate:
        "owner={{owner_name}} project={{project_id}} record={{record_id}} result={{result_id}} chat={{chat_name}} message={{message_text}} SOP={{troubleshooting_sop_doc}} space={{target_space_id}} parent={{parent_wiki_token}}",
    });
    await h.manager.scanNow("prj_1", range);
    await h.manager.stop();
    const prompt = h.createAgent.mock.calls[0]?.[0].initialPrompt;
    expect(prompt).toContain(
      "owner=settlement project=prj_1 record=rec_123 result=123 chat=结算报警群",
    );
    expect(prompt).toContain(CONFIG.troubleshootingSopDoc);
    expect(prompt).toContain("space=space_native parent=wiki_daily");
    expect(prompt).not.toContain("{{");
  });
  it("rejects unknown prompt variables before launching AI", async () => {
    const h = harness();
    h.updateConfig({ promptTemplate: "处理 {{missing_variable}}" });
    await h.manager.scanNow("prj_1", range);
    await h.manager.stop();
    expect(h.createAgent).not.toHaveBeenCalled();
    expect(await h.manager.listTasks("prj_1")).toEqual([
      expect.objectContaining({
        error: expect.stringContaining("missing_variable"),
      }),
    ]);
  });
  it("collects without automatic execution when troubleshooting is disabled", async () => {
    const h = harness(false);
    await h.manager.scanNow("prj_1", range);
    await h.manager.stop();
    expect(h.recordStore.upsertMessage).toHaveBeenCalledOnce();
    expect(h.createAgent).not.toHaveBeenCalled();
    expect(await h.manager.listTasks("prj_1")).toEqual([
      expect.objectContaining({ status: "queued", attempts: 0 }),
    ]);
    expect(await h.manager.enqueueResultId("prj_1", "456")).toBe(true);
    await h.manager.stop();
    expect(h.createAgent).toHaveBeenCalledOnce();
    expect(h.agentOrchestrator.mock.calls[0]?.[0].record.resultId).toBe("456");
  });
  it("uses native reads for scheduled scans with an overlapping missed-message window", async () => {
    const h = harness(false);
    h.recordStore.getLatestMessageTimeByChat = vi.fn(async () =>
      Date.parse("2026-09-04T07:20:00Z"),
    );
    h.manager.start();
    await vi.waitFor(() => expect(h.listChatMessages).toHaveBeenCalledOnce());
    await h.manager.stop();
    expect(h.listChatMessages.mock.calls[0]?.[2]).toEqual({
      start: new Date("2026-09-04T06:00:00Z"),
      end: new Date("2026-09-04T07:30:00Z"),
    });
    expect(h.createAgent).not.toHaveBeenCalled();
  });
  it("polls actual unclaimed Base records as single tasks", async () => {
    const h = harness();
    const record = baseRecord(event("456"));
    h.records.set(record.recordId, record);
    vi.mocked(h.recordStore.listUnclaimed).mockResolvedValue([record]);
    h.updateConfig({ schedule: { ...CONFIG.schedule, enabled: false } });
    h.manager.start();
    await vi.waitFor(() => expect(h.createAgent).toHaveBeenCalledOnce());
    await h.manager.stop();
    expect(h.agentOrchestrator.mock.calls[0]?.[0].record).toMatchObject({
      recordId: "rec_456",
      resultId: "456",
    });
    expect(h.listChatMessages).not.toHaveBeenCalled();
    expect(h.publicCommand).not.toHaveBeenCalled();
  });
  it("treats an uninstalled or disabled plugin as no configured projects", async () => {
    const listAppProjects = vi
      .fn()
      .mockRejectedValueOnce(new PluginNotInstalledError("bamboo-reconciliation-troubleshooter"))
      .mockRejectedValueOnce(new PluginDisabledError("bamboo-reconciliation-troubleshooter"))
      .mockResolvedValueOnce([]);
    await expect(listConfiguredBambooProjects({ listAppProjects })).resolves.toEqual([]);
    await expect(listConfiguredBambooProjects({ listAppProjects })).resolves.toEqual([]);
    await expect(listConfiguredBambooProjects({ listAppProjects })).resolves.toEqual([]);
    expect(listAppProjects).toHaveBeenCalledWith(
      "bamboo-reconciliation-troubleshooter",
      "bamboo-troubleshooter-console",
    );
  });
  it("keeps unexpected project lookup failures visible", async () => {
    const listAppProjects = vi.fn().mockRejectedValue(new Error("store corrupt"));
    await expect(listConfiguredBambooProjects({ listAppProjects })).rejects.toThrow(
      "store corrupt",
    );
  });
  it("does not warn while reconciling a missing Bamboo plugin", async () => {
    const warn = vi.fn();
    const startEvents = vi.fn();
    const h = harness(true, {
      pluginService: {
        listAppProjects: async () => {
          throw new PluginNotInstalledError("bamboo-reconciliation-troubleshooter");
        },
        configureApp: async () => {
          throw new Error("configureApp should not be called");
        },
      },
      credentialResolver: { resolve: vi.fn() },
      startEvents,
      logger: {
        child: () => ({ warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() }),
      } as unknown as pino.Logger,
    });
    await h.manager.start();
    await h.manager.stop();
    expect(startEvents).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
  it("builds scheduled and realtime windows and recognizes Bamboo cards", () => {
    const now = new Date("2026-09-04T08:00:00Z");
    expect(
      buildScheduledBambooScanWindow(now, BambooTroubleshooterConfigSchema.parse(CONFIG)),
    ).toEqual({
      start: new Date("2026-09-04T06:00:00Z"),
      end: new Date("2026-09-04T07:30:00Z"),
    });
    expect(buildRealtimeBambooScanWindow(now, Date.parse("2026-09-04T07:59:00Z"))).toEqual({
      start: new Date("2026-09-04T07:49:00Z"),
      end: now,
    });
    expect(isBambooAlertMessage("Bamboo 对账报警 result_id=123", "interactive")).toBe(true);
    expect(isBambooAlertMessage("其他系统报警", "interactive")).toBe(false);
  });
});
