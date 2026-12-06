import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AlertTroubleshooterConfig } from "@getpaseo/protocol/messages";
import type {
  AlertTroubleshooterRecord,
  AlertTroubleshooterRecordStore,
} from "./alert-troubleshooter-record-store.js";
import { AlertTroubleshooterPendingError } from "./alert-troubleshooter-failure-policy.js";
import { bambooAgentArtifactPaths } from "./bamboo-agent-artifact-store.js";
import { BambooWorkflowRecordStore } from "./bamboo-workflow-record-store.js";

const directories: string[] = [];
afterEach(() =>
  directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);
const config = {
  troubleshootingEnabled: true,
  attributionRecordRoot: "https://example.com/wiki/root",
  dateLookbackDays: 2,
  chats: [{ chatId: "oc_1" }],
  troubleshootingSopDoc: "https://example.com/wiki/sop",
} as AlertTroubleshooterConfig;
function harness() {
  const home = mkdtempSync(path.join(tmpdir(), "bamboo-workflow-store-"));
  directories.push(home);
  const collection = {
    upsertMessage: vi.fn(),
    listUnclaimed: vi.fn(),
    getRecord: vi.fn(async () => null),
    getRecordByUniqueId: vi.fn(async () => null),
    resolveExecutionContext: vi.fn(async () => ({
      wikiTarget: { spaceId: "space_native", parentNodeToken: "wiki_daily" },
      closeContext: {
        baseToken: "base_native",
        tableId: "table_native",
        parentWikiToken: "wiki_daily",
        targetSpaceId: "space_native",
      },
    })),
    markRunning: vi.fn(),
    markSucceeded: vi.fn(),
    markPaused: vi.fn(),
    markFailed: vi.fn(),
  } satisfies AlertTroubleshooterRecordStore;
  return { home, collection, store: new BambooWorkflowRecordStore(home, collection) };
}
const event = {
  eventId: "event-1",
  messageId: "om_1",
  chatId: "oc_1",
  chatType: "group",
  messageType: "interactive",
  text: "Bamboo 对账报警 result_id=123",
  createTime: Date.parse("2026-12-02T12:00:00Z"),
  threadId: null,
  rootMessageId: null,
  openId: null,
  unionId: null,
  senderType: "app",
  displayName: "Bamboo",
  topicName: null,
};
function legacyFixture(h: ReturnType<typeof harness>) {
  const record: AlertTroubleshooterRecord = {
    recordId: "rec_old",
    uniqueId: "123",
    resultId: "123",
    tableDate: "20261120",
    messageId: "om_old",
    chatId: "oc_1",
    chatName: null,
    messageText: "Original Base task",
    messageTime: null,
    trigger: "message",
  };
  const workspace = {
    projectId: "prj_1",
    workspaceId: "ws_old",
    cwd: path.join(h.home, "original-worktree"),
    archivedAt: null as string | null,
  };
  const paths = bambooAgentArtifactPaths({
    workspaceCwd: workspace.cwd,
    resultId: record.resultId!,
    queueItemId: "original-queue-id",
    attempt: 2,
  });
  function json(file: string, value: unknown) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
  }
  const workItem = {
    result_id: "123",
    record_id: record.recordId,
    base_token: "base_old",
    table_id: "table_old",
    task_date: record.tableDate,
    troubleshooting_sop_doc: config.troubleshootingSopDoc,
    extra: { processing_session_id: "original-session", processing_started_at: "original-time" },
    source: "paseo-bamboo-agent-orchestrator",
  };
  json(path.join(h.home, "projects/workspaces.json"), [workspace]);
  json(paths.runInput, {
    version: 1,
    result_id: record.resultId,
    queue_item_id: "original-queue-id",
    attempt: 2,
    record,
    writeback_owner: "parent_orchestrator",
  });
  json(paths.preparedAudit, { result_id: "123", work_item: { result_id: "123" } });
  json(paths.workItem, workItem);
  json(paths.workItems, [workItem]);
  json(paths.resultWorkItems, [workItem]);
  h.collection.getRecord.mockResolvedValue(record as never);
  h.collection.getRecordByUniqueId.mockResolvedValue(record as never);
  const lookup = {
    config,
    projectId: workspace.projectId,
    pluginId: "bamboo-reconciliation-troubleshooter",
    recordId: record.recordId,
    tableDate: record.tableDate,
  };
  return { record, workspace, paths, workItem, json, lookup };
}
describe("BambooWorkflowRecordStore", () => {
  it("reuses the original batch owner when one of its Base records is replayed", async () => {
    const h = harness();
    const f = legacyFixture(h);
    rmSync(f.paths.runDirectory, { recursive: true });
    const directory = path.join(f.workspace.cwd, ".tmp", "original-batch");
    const batch = await h.store.createBatchRequest({
      config,
      projectId: "prj_1",
      trigger: "manual_scan",
      cwd: f.workspace.cwd,
      workspaceId: f.workspace.workspaceId,
      resultDirectory: directory,
    });
    f.json(path.join(directory, "work-items.json"), [f.workItem]);
    h.collection.upsertMessage.mockResolvedValue(f.record);
    const restored = new BambooWorkflowRecordStore(h.home, h.collection);
    const replayed = await restored.upsertMessage({
      config,
      projectId: "prj_1",
      pluginId: "bamboo",
      trigger: "message",
      event,
    });
    expect(replayed).toEqual(batch);
    expect(restored.resolveWorkspace(replayed)).toEqual({
      cwd: f.workspace.cwd,
      workspaceId: f.workspace.workspaceId,
    });
    const state = JSON.parse(
      readFileSync(
        path.join(h.home, "plugins/bamboo-reconciliation-troubleshooter/workflow-requests.json"),
        "utf8",
      ),
    );
    expect(state.nativeReferences).toEqual([]);
    const fresh = { ...f.record, recordId: "rec_new", resultId: "456", uniqueId: "456" };
    h.collection.listUnclaimed.mockResolvedValue([f.record, fresh]);
    expect(
      (
        await restored.listUnclaimed({
          config,
          projectId: "prj_1",
          pluginId: "bamboo",
          limit: 20,
        })
      ).map((record) => record.recordId),
    ).toEqual([batch.recordId, fresh.recordId]);
  });
  it("keeps conflicting batch ownership pending instead of choosing a new single", async () => {
    const h = harness();
    const f = legacyFixture(h);
    rmSync(f.paths.runDirectory, { recursive: true });
    const directory = path.join(f.workspace.cwd, ".tmp", "conflicting-batch");
    await h.store.createBatchRequest({
      config,
      projectId: "prj_1",
      trigger: "table",
      cwd: f.workspace.cwd,
      resultDirectory: directory,
    });
    f.json(path.join(directory, "work-items.json"), [{ ...f.workItem, record_id: "rec_other" }]);
    h.collection.upsertMessage.mockResolvedValue(f.record);
    await expect(
      h.store.upsertMessage({
        config,
        projectId: "prj_1",
        pluginId: "bamboo",
        trigger: "message",
        event,
      }),
    ).rejects.toBeInstanceOf(AlertTroubleshooterPendingError);
  });
  it("recovers existing physical legacy attempts even when queue and snapshots are absent", async () => {
    const h = harness();
    const f = legacyFixture(h);
    h.collection.upsertMessage.mockResolvedValue(f.record);
    const record = await h.store.upsertMessage({
      config,
      projectId: "prj_1",
      pluginId: "bamboo",
      trigger: "message",
      event,
    });
    expect(record.extra?.paseoWorkflow).toMatchObject({
      legacyRecovery: true,
      resultDirectory: f.paths.runDirectory,
    });
  });
  it("never promotes an old Base snapshot to a native new claim after queue deletion", async () => {
    const h = harness();
    const f = legacyFixture(h);
    rmSync(f.paths.runDirectory, { recursive: true });
    f.json(
      path.join(h.home, "plugins/bamboo-reconciliation-troubleshooter/workflow-requests.json"),
      {
        version: 1,
        entries: [{ projectId: "prj_1", target: config.attributionRecordRoot, record: f.record }],
      },
    );
    h.collection.upsertMessage.mockResolvedValue(f.record);
    await expect(
      h.store.upsertMessage({
        config,
        projectId: "prj_1",
        pluginId: "bamboo",
        trigger: "message",
        event,
      }),
    ).rejects.toBeInstanceOf(AlertTroubleshooterPendingError);
    expect(
      JSON.parse(
        readFileSync(
          path.join(h.home, "plugins/bamboo-reconciliation-troubleshooter/workflow-requests.json"),
          "utf8",
        ),
      ).nativeReferences ?? [],
    ).toEqual([]);
  });
  it("returns unrelated new records when one old record cannot recover", async () => {
    const h = harness();
    const f = legacyFixture(h);
    rmSync(f.paths.runDirectory, { recursive: true });
    f.json(
      path.join(h.home, "plugins/bamboo-reconciliation-troubleshooter/workflow-requests.json"),
      {
        version: 1,
        entries: [{ projectId: "prj_1", target: config.attributionRecordRoot, record: f.record }],
      },
    );
    const record = {
      recordId: "rec_new",
      resultId: "456",
      uniqueId: "456",
      tableDate: "20261202",
    } as AlertTroubleshooterRecord;
    h.collection.listUnclaimed.mockResolvedValue([f.record, record]);
    const records = await h.store.listUnclaimed({
      config,
      projectId: "prj_1",
      pluginId: "bamboo",
      limit: 20,
    });
    expect(records.map((item) => item.recordId)).toEqual([f.record.recordId, record.recordId]);
    expect(records[1]?.extra?.paseoWorkflow).toMatchObject({ mode: "single" });
    await expect(h.store.getRecord(f.lookup)).rejects.toBeInstanceOf(
      AlertTroubleshooterPendingError,
    );
  });
  it("resolves Wiki context only for the exact native project and record", async () => {
    const h = harness();
    const record = {
      recordId: "rec_native",
      resultId: "123",
      uniqueId: "123",
      tableDate: "20261202",
    } as AlertTroubleshooterRecord;
    h.collection.upsertMessage.mockResolvedValue(record);
    await h.store.upsertMessage({
      config,
      projectId: "prj_1",
      pluginId: "bamboo",
      trigger: "message",
      event,
    });
    const input = {
      config,
      pluginId: "bamboo",
      tableDate: "20261202",
      projectId: "prj_other",
      recordId: record.recordId,
    };
    await expect(h.store.resolveExecutionContext(input)).resolves.toBeUndefined();
    await expect(
      h.store.resolveExecutionContext({
        ...input,
        projectId: "prj_1",
        recordId: "bamboo-request:manual",
      }),
    ).resolves.toBeUndefined();
    expect(h.collection.resolveExecutionContext).not.toHaveBeenCalled();
    await expect(
      h.store.resolveExecutionContext({ ...input, projectId: "prj_1" }),
    ).resolves.toMatchObject({ wikiTarget: { parentNodeToken: "wiki_daily" } });
  });
  it("persists immutable nonsecret batch scope across same-window config changes and reloads", async () => {
    const h = harness();
    const window = {
      start: new Date("2026-12-02T10:00:00Z"),
      end: new Date("2026-12-02T11:30:00Z"),
    };
    const originalConfig = { ...config, botId: "original-bot", botAppSecret: "do-not-persist" };
    const original = await h.store.createBatchRequest({
      config: originalConfig,
      projectId: "prj_1",
      trigger: "manual_scan",
      cwd: "/tmp/original",
      resultDirectory: "/tmp/original/results",
      scanOutputFile: "/tmp/original/results/scan.json",
      window,
    });
    expect(original.extra?.paseoWorkflow).toMatchObject({
      scanInputs: {
        groupIds: ["oc_1"],
        scanDirUrl: config.attributionRecordRoot,
        troubleshootingSopDoc: config.troubleshootingSopDoc,
      },
      scanWindow: { start: window.start.toISOString(), end: window.end.toISOString() },
    });
    const restored = new BambooWorkflowRecordStore(h.home, h.collection);
    expect(
      await restored.createBatchRequest({
        config: {
          ...config,
          chats: [{ chatId: "oc_changed" }],
          troubleshootingSopDoc: "https://example.com/wiki/changed-sop",
          dateLookbackDays: 8,
        },
        projectId: "prj_1",
        trigger: "manual_scan",
        cwd: "/tmp/replacement",
        resultDirectory: "/tmp/replacement/results",
        window,
      }),
    ).toEqual(original);
    const persisted = readFileSync(
      path.join(h.home, "plugins/bamboo-reconciliation-troubleshooter/workflow-requests.json"),
      "utf8",
    );
    expect(persisted).not.toContain("do-not-persist");
    expect(persisted).not.toContain("original-bot");
    expect(persisted).not.toContain("botAppSecret");
  });
  it("writes messages to Base before persisting execution refs and reads fresh fields on retry", async () => {
    const { store, home, collection } = harness();
    const base = {
      recordId: "rec_native",
      uniqueId: "123",
      resultId: "123",
      tableDate: "20261202",
      messageId: event.messageId,
      chatId: event.chatId,
      chatName: null,
      messageText: event.text,
      messageTime: "2026-12-02T12:00:00Z",
      trigger: "message",
    } as AlertTroubleshooterRecord;
    collection.upsertMessage.mockResolvedValue(base);
    collection.getRecord.mockResolvedValue(base as never);
    const record = await store.upsertMessage({
      config,
      projectId: "prj_1",
      pluginId: "bamboo-reconciliation-troubleshooter",
      trigger: "message",
      event,
    });
    expect(record.resultId).toBe("123");
    expect(record.recordId).toBe("rec_native");
    expect(collection.upsertMessage).toHaveBeenCalledOnce();
    const bound = await store.bindExecutionWorkspace(record, "/tmp/original-workspace", {
      config,
      projectId: "prj_1",
      workspaceId: "ws_native",
    });
    const restored = new BambooWorkflowRecordStore(home, collection);
    collection.getRecord.mockResolvedValue({ ...base, taskName: "Updated in Base" } as never);
    const loaded = await restored.getRecord({
      config,
      projectId: "prj_1",
      pluginId: "bamboo",
      recordId: record.recordId,
      tableDate: record.tableDate,
    });
    expect(loaded).toMatchObject({ taskName: "Updated in Base", extra: bound.extra });
    const persisted = readFileSync(
      path.join(home, "plugins/bamboo-reconciliation-troubleshooter/workflow-requests.json"),
      "utf8",
    );
    expect(persisted).not.toContain(event.text);
    expect(
      (
        await restored.bindExecutionWorkspace(loaded!, "/tmp/new-workspace", {
          config,
          projectId: "prj_1",
          workspaceId: "new",
        })
      ).extra?.paseoWorkflow,
    ).toEqual(bound.extra?.paseoWorkflow);
    await store.markRunning();
    await store.markFailed();
    await store.markPaused();
    expect(collection.markRunning).not.toHaveBeenCalled();
    expect(collection.markFailed).not.toHaveBeenCalled();
    expect(collection.markPaused).not.toHaveBeenCalled();
  });
  it("keeps disabled troubleshooting in collection-only mode", async () => {
    const { store, collection } = harness();
    collection.upsertMessage.mockResolvedValue({
      recordId: "collected",
      resultId: "123",
      uniqueId: "123",
      tableDate: "20261202",
    } as never);
    await store.upsertMessage({
      config: { ...config, troubleshootingEnabled: false },
      projectId: "prj_1",
      pluginId: "bamboo",
      trigger: "message",
      event,
    });
    expect(collection.upsertMessage).toHaveBeenCalledOnce();
  });
  it("keeps public group plan references and never fabricates a work item", async () => {
    const { store, collection } = harness();
    const record = await store.createBatchRequest({
      config,
      projectId: "prj_1",
      trigger: "manual_scan",
      cwd: "/tmp/source",
      resultDirectory: "/tmp/source/.tmp/original",
      scanOutputFile: "/tmp/source/.tmp/original/scan.json",
      window: { start: new Date("2026-12-02T10:00:00Z"), end: new Date("2026-12-02T11:30:00Z") },
    });
    expect(record.extra?.paseoWorkflow).toMatchObject({
      mode: "batch",
      resultDirectory: "/tmp/source/.tmp/original",
      scanOutputFile: "/tmp/source/.tmp/original/scan.json",
    });
    expect(record.resultId).toBeNull();
    expect(collection.upsertMessage).not.toHaveBeenCalled();
    expect(JSON.stringify(record)).not.toContain("work_item");
  });
  it("polls native unclaimed records without allocating new directory requests", async () => {
    const { store, collection } = harness();
    collection.listUnclaimed.mockResolvedValue([]);
    const records = await store.listUnclaimed({
      config,
      projectId: "prj_1",
      pluginId: "bamboo",
      limit: 20,
    });
    expect(records).toEqual([]);
    expect(collection.listUnclaimed).toHaveBeenCalledOnce();
  });
  it("does not look up a local batch through a changed directory target", async () => {
    const h = harness();
    const record = await h.store.createBatchRequest({
      config,
      projectId: "prj_1",
      trigger: "table",
    });
    expect(
      await h.store.getRecord({
        config: { ...config, attributionRecordRoot: "https://example.com/wiki/changed-root" },
        projectId: "prj_1",
        pluginId: "bamboo",
        recordId: record.recordId,
        tableDate: record.tableDate,
      }),
    ).toBeNull();
    expect(h.collection.getRecord).not.toHaveBeenCalled();
  });
  it("keeps an unfinished legacy batch without starving new native records", async () => {
    const h = harness();
    const tasks: Array<{ recordId: string; status: string; queuedAt: string }> = [];
    const store = new BambooWorkflowRecordStore(
      h.home,
      h.collection,
      () => new Date("2026-12-02T12:00:00Z"),
      () => tasks as never,
    );
    const original = await store.createBatchRequest({
      config,
      projectId: "prj_1",
      trigger: "table",
    });
    tasks.push({
      recordId: original.recordId,
      status: "pending",
      queuedAt: "2026-12-02T12:00:00Z",
    });
    const record = {
      recordId: "rec_new",
      resultId: "456",
      uniqueId: "456",
      tableDate: "20261202",
    } as AlertTroubleshooterRecord;
    h.collection.listUnclaimed.mockResolvedValue([record]);
    const records = await store.listUnclaimed({
      config,
      projectId: "prj_1",
      pluginId: "bamboo",
      limit: 20,
    });
    expect(records.map((item) => item.recordId)).toEqual([original.recordId, record.recordId]);
    expect(records[1]?.extra?.paseoWorkflow).toMatchObject({ mode: "single" });
  });
  it("recovers real legacy Base refs from the registered original workspace without shadowing business data", async () => {
    const h = harness();
    const f = legacyFixture(h);
    const recovered = await h.store.getRecord(f.lookup);
    expect(recovered?.extra?.paseoWorkflow).toMatchObject({
      mode: "single",
      legacyRecovery: true,
      cwd: f.workspace.cwd,
      workspaceId: f.workspace.workspaceId,
      resultDirectory: f.paths.runDirectory,
      workItemsFile: f.paths.workItems,
      prepareFile: f.paths.preparedAudit,
    });
    expect(h.store.resolveWorkspace(recovered!)).toEqual({
      workspaceId: f.workspace.workspaceId,
      cwd: f.workspace.cwd,
    });
    expect(
      await h.store.bindExecutionWorkspace(recovered!, "/tmp/replacement", {
        config,
        projectId: "prj_1",
        workspaceId: "replacement",
      }),
    ).toEqual(recovered);
    const stored = JSON.parse(
      readFileSync(
        path.join(h.home, "plugins/bamboo-reconciliation-troubleshooter/workflow-requests.json"),
        "utf8",
      ),
    );
    expect(stored.entries).toEqual([]);
    expect(JSON.stringify(stored)).not.toContain("Original Base task");
    h.collection.getRecord.mockResolvedValue({ ...f.record, taskName: "Updated in Base" } as never);
    const restored = new BambooWorkflowRecordStore(h.home, h.collection);
    expect(await restored.getRecord(f.lookup)).toMatchObject({
      taskName: "Updated in Base",
      extra: { paseoWorkflow: recovered!.extra!.paseoWorkflow },
    });
    expect(
      await restored.getRecordByUniqueId({
        config,
        projectId: "prj_1",
        pluginId: f.lookup.pluginId,
        uniqueId: f.record.uniqueId,
      }),
    ).toMatchObject({ extra: { paseoWorkflow: recovered!.extra!.paseoWorkflow } });
  });
  it.each([
    "missing",
    "corrupt",
    "wrong-record",
    "wrong-result",
    "wrong-work-items",
    "archived",
    "other-project",
  ])(
    "keeps uncertain legacy recovery pending (%s) without allocating a new directory",
    async (reason) => {
      const h = harness();
      const f = legacyFixture(h);
      if (reason === "missing") rmSync(f.paths.preparedAudit);
      if (reason === "corrupt") writeFileSync(f.paths.workItems, "{");
      if (reason === "wrong-record")
        f.json(f.paths.runInput, {
          result_id: "123",
          record: { ...f.record, recordId: "another-record" },
        });
      if (reason === "wrong-result") f.json(f.paths.preparedAudit, { result_id: "999" });
      if (reason === "wrong-work-items")
        f.json(f.paths.workItems, [
          { ...f.workItem, extra: { processing_session_id: "different-claim" } },
        ]);
      if (reason === "archived" || reason === "other-project")
        f.json(path.join(h.home, "projects/workspaces.json"), [
          {
            ...f.workspace,
            ...(reason === "archived"
              ? { archivedAt: "2026-11-21T00:00:00Z" }
              : { projectId: "prj_other" }),
          },
        ]);
      await expect(h.store.getRecord(f.lookup)).rejects.toBeInstanceOf(
        AlertTroubleshooterPendingError,
      );
      await expect(
        h.store.bindExecutionWorkspace(f.record, "/tmp/replacement", {
          config,
          projectId: "prj_1",
          workspaceId: "replacement",
        }),
      ).rejects.toThrow(AlertTroubleshooterPendingError);
    },
  );
  it("does not choose a legacy attempt by newest timestamp or guessed claim", async () => {
    const h = harness();
    const f = legacyFixture(h);
    const other = bambooAgentArtifactPaths({
      workspaceCwd: f.workspace.cwd,
      resultId: "123",
      queueItemId: "different-queue",
      attempt: 8,
    });
    for (const name of [
      "runInput",
      "preparedAudit",
      "workItem",
      "workItems",
      "resultWorkItems",
    ] as const) {
      f.json(other[name], JSON.parse(readFileSync(f.paths[name], "utf8")));
    }
    await expect(h.store.getRecord(f.lookup)).rejects.toBeInstanceOf(
      AlertTroubleshooterPendingError,
    );
  });
  it("keeps a legacy record with no local originals pending, even on its first local attempt", async () => {
    const h = harness();
    const f = legacyFixture(h);
    rmSync(f.paths.runDirectory, { recursive: true });
    await expect(
      h.store.bindExecutionWorkspace(f.record, "/tmp/replacement", {
        config,
        projectId: "prj_1",
        workspaceId: "replacement",
      }),
    ).rejects.toThrow(AlertTroubleshooterPendingError);
  });
  it("still binds new manual single requests without legacy artifacts", async () => {
    const h = harness();
    const record = await h.store.upsertManualResult({
      config,
      projectId: "prj_1",
      pluginId: "bamboo",
      resultId: "456",
    });
    const bound = await h.store.bindExecutionWorkspace(record, "/tmp/new", {
      config,
      projectId: "prj_1",
      workspaceId: "ws_new",
    });
    expect(bound.extra?.paseoWorkflow).toMatchObject({
      mode: "single",
      cwd: "/tmp/new",
      workspaceId: "ws_new",
      resultDirectory: expect.stringContaining("/tmp/new/.tmp/bamboo-public-closed-loop/"),
    });
    expect(h.collection.upsertMessage).not.toHaveBeenCalled();
  });
  it("does not trust a legacy directory fabricated by the previous binder", async () => {
    const h = harness();
    const f = legacyFixture(h);
    rmSync(f.paths.runDirectory, { recursive: true });
    const fabricated = {
      ...f.record,
      extra: {
        paseoWorkflow: {
          mode: "single",
          cwd: "/tmp/replacement",
          workspaceId: "replacement",
          resultDirectory: "/tmp/replacement/.tmp/bamboo-public-closed-loop/fabricated",
        },
      },
    };
    await expect(
      h.store.bindExecutionWorkspace(fabricated, "/tmp/replacement", {
        config,
        projectId: "prj_1",
        workspaceId: "replacement",
      }),
    ).rejects.toThrow(AlertTroubleshooterPendingError);
  });
  it("replaces an old binder's Base snapshot with refs while reading the fresh Base record", async () => {
    const h = harness();
    const f = legacyFixture(h);
    f.json(
      path.join(h.home, "plugins/bamboo-reconciliation-troubleshooter/workflow-requests.json"),
      {
        version: 1,
        entries: [
          {
            projectId: "prj_1",
            target: config.attributionRecordRoot,
            record: {
              ...f.record,
              messageText: "Stale snapshot",
              extra: { paseoWorkflow: { mode: "single", resultDirectory: "/tmp/fabricated" } },
            },
          },
        ],
      },
    );
    const recovered = await h.store.getRecord(f.lookup);
    expect(recovered?.messageText).toBe("Original Base task");
    expect(recovered?.extra?.paseoWorkflow).toMatchObject({
      legacyRecovery: true,
      resultDirectory: f.paths.runDirectory,
    });
    expect(h.collection.getRecord).toHaveBeenCalledOnce();
  });
});
