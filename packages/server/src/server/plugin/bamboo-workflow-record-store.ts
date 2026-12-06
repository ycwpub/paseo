import { AsyncQueue } from "./async-io.js";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { writePrivateFileAtomic } from "../private-files.js";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type {
  AlertTroubleshooterConfig,
  AlertTroubleshooterTask,
} from "@getpaseo/protocol/messages";
import type { AlertScanWindow } from "./alert-troubleshooter-manager.js";
import type {
  AlertTroubleshooterRecord,
  AlertTroubleshooterRecordStore,
} from "./alert-troubleshooter-record-store.js";
import type { AlertTroubleshooterQueueTrigger } from "./alert-troubleshooter-queue-store.js";
import { bambooDateKeys } from "./bamboo-date-range.js";
import { AlertTroubleshooterPendingError } from "./alert-troubleshooter-failure-policy.js";
import { findUnfinishedBambooDirectoryRequest } from "./bamboo-directory-poll.js";

const EntrySchema = z.object({
  projectId: z.string(),
  target: z.string(),
  record: z
    .object({
      recordId: z.string(),
      uniqueId: z.string(),
      resultId: z.string().nullable(),
      tableDate: z.string(),
      messageId: z.string().nullable(),
      chatId: z.string().nullable(),
      chatName: z.string().nullable(),
      messageText: z.string(),
      messageTime: z.string().nullable(),
      trigger: z.enum(["message", "schedule", "manual_scan", "manual", "table"]),
      extra: z.record(z.string(), z.unknown()).optional(),
    })
    .passthrough(),
});
const LegacyReferenceSchema = z.object({
  projectId: z.string(),
  target: z.string(),
  recordId: z.string(),
  uniqueId: z.string(),
  resultId: z.string(),
  tableDate: z.string(),
  workflow: z.record(z.string(), z.unknown()),
});
const FileSchema = z.object({
  version: z.literal(1),
  entries: z.array(EntrySchema),
  legacyReferences: z.array(LegacyReferenceSchema).default([]),
  nativeReferences: z.array(LegacyReferenceSchema).default([]),
});
const WorkspaceReferencesSchema = z.array(
  z.object({
    projectId: z.string(),
    workspaceId: z.string().min(1),
    cwd: z.string().min(1),
    archivedAt: z.string().nullable(),
  }),
);
type FileState = z.infer<typeof FileSchema>;
type Entry = z.infer<typeof EntrySchema>;
function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}
function target(config: AlertTroubleshooterConfig): string {
  return config.attributionRecordRoot;
}
function localRequest(record: AlertTroubleshooterRecord): boolean {
  return (
    record.recordId.startsWith("bamboo-request:") || record.recordId.startsWith("bamboo-directory:")
  );
}
async function jsonObject(file: string): Promise<Record<string, unknown>> {
  return z.record(z.string(), z.unknown()).parse(JSON.parse(await readFile(file, "utf8")));
}
function legacyPending(recordId: string, cause?: unknown): never {
  throw new AlertTroubleshooterPendingError(
    `Cannot recover trustworthy original Bamboo refs for ${recordId}; do not prepare or claim again`,
    "public_closed_loop_audit_blocked",
    cause === undefined ? undefined : { cause },
  );
}

async function legacyWorkflowInDirectory(
  record: AlertTroubleshooterRecord,
  config: AlertTroubleshooterConfig,
  workspace: z.infer<typeof WorkspaceReferencesSchema>[number],
  directory: string,
): Promise<Record<string, unknown> | undefined> {
  const original = await jsonObject(path.join(directory, "run-input.json"));
  const originalRecord = z.record(z.string(), z.unknown()).parse(original.record);
  if (originalRecord.recordId !== record.recordId) return undefined;
  if (
    workspace.archivedAt !== null ||
    original.result_id !== record.resultId ||
    originalRecord.resultId !== record.resultId ||
    originalRecord.uniqueId !== record.uniqueId ||
    originalRecord.tableDate !== record.tableDate
  )
    legacyPending(record.recordId);
  const prepareFile = path.join(directory, "prepared", "prepare-result.json");
  const prepared = await jsonObject(prepareFile);
  const workItem = await jsonObject(path.join(directory, `work-item-${record.resultId}.json`));
  const workItemsFile = path.join(directory, "work-items.json");
  const workItems: unknown = JSON.parse(await readFile(workItemsFile, "utf8"));
  const singleWorkItems: unknown = JSON.parse(
    await readFile(path.join(directory, `work-items-${record.resultId}.json`), "utf8"),
  );
  if (
    prepared.result_id !== record.resultId ||
    workItem.result_id !== record.resultId ||
    workItem.record_id !== record.recordId ||
    workItem.task_date !== record.tableDate ||
    !workItem.base_token ||
    !workItem.table_id ||
    workItem.troubleshooting_sop_doc !== config.troubleshootingSopDoc ||
    !isDeepStrictEqual(workItems, [workItem]) ||
    !isDeepStrictEqual(singleWorkItems, workItems)
  )
    legacyPending(record.recordId);
  return {
    mode: "single",
    legacyRecovery: true,
    cwd: workspace.cwd,
    workspaceId: workspace.workspaceId,
    resultDirectory: directory,
    prepareFile,
    workItemsFile,
  };
}

/**
 * Native messages are inserted and verified by the collection adapter before
 * storing execution references. Runner exclusively owns business claims/outcomes.
 */
export class BambooWorkflowRecordStore implements AlertTroubleshooterRecordStore {
  private readonly operations = new AsyncQueue();

  private readonly file: string;
  constructor(
    private readonly paseoHome: string,
    private readonly collection: AlertTroubleshooterRecordStore,
    private readonly now: () => Date = () => new Date(),
    private readonly listTasks: (
      projectId: string,
    ) =>
      | readonly AlertTroubleshooterTask[]
      | Promise<readonly AlertTroubleshooterTask[]> = () => [],
  ) {
    this.file = path.join(
      paseoHome,
      "plugins",
      "bamboo-reconciliation-troubleshooter",
      "workflow-requests.json",
    );
  }
  private async readState(): Promise<FileState> {
    try {
      return FileSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { version: 1, entries: [], legacyReferences: [], nativeReferences: [] };
      throw error;
    }
  }
  private async read(): Promise<Entry[]> {
    return (await this.readState()).entries;
  }
  private async writeState(state: FileState): Promise<void> {
    await writePrivateFileAtomic(this.file, JSON.stringify(FileSchema.parse(state), null, 2));
  }
  private async save(entry: Entry): Promise<AlertTroubleshooterRecord> {
    const state = await this.readState();
    state.entries = state.entries.filter((item) => item.record.recordId !== entry.record.recordId);
    state.entries.push(entry);
    await this.writeState(state);
    return structuredClone(entry.record) as AlertTroubleshooterRecord;
  }
  private async recoverLegacy(
    record: AlertTroubleshooterRecord,
    config: AlertTroubleshooterConfig,
    projectId?: string,
  ): Promise<AlertTroubleshooterRecord> {
    try {
      if (!projectId || !record.resultId || !/^[1-9]\d*$/u.test(record.resultId))
        legacyPending(record.recordId);
      const workspaces = WorkspaceReferencesSchema.parse(
        JSON.parse(
          await readFile(path.join(this.paseoHome, "projects", "workspaces.json"), "utf8"),
        ),
      ).filter((workspace) => workspace.projectId === projectId);
      const matches: Record<string, unknown>[] = [];
      for (const workspace of workspaces) {
        if (!path.isAbsolute(workspace.cwd)) legacyPending(record.recordId);
        // Enumerate existing attempts, never infer a claim or select the newest attempt.
        const root = path.join(workspace.cwd, ".tmp", "bamboo-agent-runs", record.resultId);
        let attempts;
        try {
          attempts = await readdir(root, { withFileTypes: true });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw error;
        }
        for (const attempt of attempts) {
          if (!attempt.isDirectory()) legacyPending(record.recordId);
          const directory = path.join(root, attempt.name);
          const workflow = await legacyWorkflowInDirectory(record, config, workspace, directory);
          if (workflow) matches.push(workflow);
        }
      }
      if (matches.length !== 1) legacyPending(record.recordId);
      const workflow = matches[0]!;
      const state = await this.readState();
      const reference = {
        projectId,
        target: target(config),
        recordId: record.recordId,
        uniqueId: record.uniqueId,
        resultId: record.resultId,
        tableDate: record.tableDate,
        workflow,
      };
      const previous = state.legacyReferences.find(
        (item) => item.recordId === record.recordId && item.projectId === projectId,
      );
      if (previous && !isDeepStrictEqual(previous, reference)) legacyPending(record.recordId);
      if (!previous) {
        state.legacyReferences.push(reference);
        // Drop snapshots made by the old binder; retain only references to the real Base record.
        state.entries = state.entries.filter((entry) => entry.record.recordId !== record.recordId);
        await this.writeState(state);
      }
      return { ...record, extra: { ...record.extra, paseoWorkflow: structuredClone(workflow) } };
    } catch (error) {
      if (error instanceof AlertTroubleshooterPendingError) throw error;
      legacyPending(record.recordId, error);
    }
  }
  private async single(input: {
    config: AlertTroubleshooterConfig;
    projectId: string;
    resultId: string;
    trigger: AlertTroubleshooterQueueTrigger;
    record?: Partial<AlertTroubleshooterRecord>;
  }): Promise<AlertTroubleshooterRecord> {
    const id = `bamboo-request:${hash(`${input.projectId}:${target(input.config)}:${input.resultId}`)}`;
    const existing = (await this.read()).find((entry) => entry.record.recordId === id);
    if (existing) return structuredClone(existing.record) as AlertTroubleshooterRecord;
    return await this.save({
      projectId: input.projectId,
      target: target(input.config),
      record: {
        ...input.record,
        recordId: id,
        uniqueId: input.resultId,
        resultId: input.resultId,
        // Local scheduling date only; prepare-single-alert resolves authoritative business date.
        tableDate:
          input.record?.tableDate ?? this.now().toISOString().slice(0, 10).replaceAll("-", ""),
        messageId: input.record?.messageId ?? null,
        chatId: input.record?.chatId ?? null,
        chatName: input.record?.chatName ?? null,
        messageText: input.record?.messageText ?? "",
        messageTime: input.record?.messageTime ?? null,
        trigger: input.trigger,
        extra: { paseoWorkflow: { mode: "single", resultDirectory: "" } },
      },
    });
  }
  async upsertMessage(input: Parameters<AlertTroubleshooterRecordStore["upsertMessage"]>[0]) {
    return this.operations.run(async () => {
      const record = await this.collection.upsertMessage(input);
      return await this.registerNative(record, input.config, input.projectId);
    });
  }
  async resolveExecutionContext(
    input: Parameters<NonNullable<AlertTroubleshooterRecordStore["resolveExecutionContext"]>>[0],
  ) {
    return this.operations.run(async () => {
      if (
        !(await this.readState()).nativeReferences.some(
          (ref) =>
            ref.target === target(input.config) &&
            ref.tableDate === input.tableDate &&
            ref.projectId === input.projectId &&
            ref.recordId === input.recordId,
        )
      )
        return undefined;
      return this.collection.resolveExecutionContext?.(input);
    });
  }
  private async nativeReference(
    record: AlertTroubleshooterRecord,
    config: AlertTroubleshooterConfig,
    projectId?: string,
  ) {
    return (await this.readState()).nativeReferences.find(
      (ref) =>
        ref.recordId === record.recordId &&
        ref.target === target(config) &&
        ref.projectId === projectId &&
        ref.resultId === record.resultId &&
        ref.uniqueId === record.uniqueId &&
        ref.tableDate === record.tableDate,
    );
  }
  private async registerNative(
    record: AlertTroubleshooterRecord,
    config: AlertTroubleshooterConfig,
    projectId: string,
  ): Promise<AlertTroubleshooterRecord> {
    if (!record.resultId || !/^[1-9]\d*$/u.test(record.resultId))
      throw new Error("Bamboo 归因记录缺少有效 result_id");
    const state = await this.readState();
    const batchOwner = await this.originalBatchOwner(record, config, projectId, state.entries);
    if (batchOwner) return batchOwner;
    const original = await this.nativeReference(record, config, projectId);
    if (original)
      return { ...record, extra: { ...record.extra, paseoWorkflow: original.workflow } };
    // An existing queue owner predates native ingestion: recover its original claim.
    if (
      state.entries.some(
        (entry) =>
          entry.projectId === projectId &&
          entry.target === target(config) &&
          (entry.record.recordId === record.recordId || entry.record.resultId === record.resultId),
      ) ||
      state.legacyReferences.some(
        (ref) => ref.recordId === record.recordId && ref.projectId === projectId,
      ) ||
      (await this.hasLegacyAttempts(record, projectId)) ||
      (await this.listTasks(projectId)).some(
        (task) => task.recordId === record.recordId || task.resultId === record.resultId,
      )
    ) {
      return await this.recoverLegacy(record, config, projectId);
    }
    const workflow = { mode: "single", resultDirectory: "" };
    state.nativeReferences.push({
      projectId,
      target: target(config),
      recordId: record.recordId,
      uniqueId: record.uniqueId,
      resultId: record.resultId,
      tableDate: record.tableDate,
      workflow,
    });
    await this.writeState(state);
    return { ...record, extra: { ...record.extra, paseoWorkflow: workflow } };
  }
  private async originalBatchOwner(
    record: AlertTroubleshooterRecord,
    config: AlertTroubleshooterConfig,
    projectId: string,
    entries: Entry[],
  ): Promise<AlertTroubleshooterRecord | undefined> {
    const owners: AlertTroubleshooterRecord[] = [];
    const scopedEntries = entries.filter(
      (entry) => entry.projectId === projectId && entry.target === target(config),
    );
    for (const entry of scopedEntries) {
      const workflow = entry.record.extra?.paseoWorkflow as
        | { mode?: string; cwd?: string; resultDirectory?: string; workItemsFile?: string }
        | undefined;
      if (workflow?.mode !== "batch" || !workflow.resultDirectory) continue;
      const directory = path.resolve(workflow.cwd ?? ".", workflow.resultDirectory);
      const file = workflow.workItemsFile
        ? path.resolve(workflow.cwd ?? directory, workflow.workItemsFile)
        : path.join(directory, "work-items.json");
      let items: Record<string, unknown>[];
      try {
        items = z
          .array(z.record(z.string(), z.unknown()))
          .parse(JSON.parse(await readFile(file, "utf8")));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        legacyPending(record.recordId, error);
      }
      const matches = items.filter((item) => String(item.result_id) === record.resultId);
      if (!matches.length) continue;
      const item = matches[0]!;
      if (
        matches.length !== 1 ||
        item.record_id !== record.recordId ||
        item.task_date !== record.tableDate ||
        !item.base_token ||
        !item.table_id
      )
        legacyPending(record.recordId);
      owners.push(entry.record as AlertTroubleshooterRecord);
    }
    if (owners.length > 1) legacyPending(record.recordId);
    return owners[0] ? structuredClone(owners[0]) : undefined;
  }
  private async hasLegacyAttempts(
    record: AlertTroubleshooterRecord,
    projectId: string,
  ): Promise<boolean> {
    let workspaces: z.infer<typeof WorkspaceReferencesSchema>;
    try {
      workspaces = WorkspaceReferencesSchema.parse(
        JSON.parse(
          await readFile(path.join(this.paseoHome, "projects", "workspaces.json"), "utf8"),
        ),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      legacyPending(record.recordId, error);
    }
    for (const workspace of workspaces.filter((item) => item.projectId === projectId)) {
      if (!path.isAbsolute(workspace.cwd)) legacyPending(record.recordId);
      try {
        if (
          (await readdir(path.join(workspace.cwd, ".tmp", "bamboo-agent-runs", record.resultId!)))
            .length
        )
          return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          legacyPending(record.recordId, error);
      }
    }
    return false;
  }
  private async executionReference(
    record: AlertTroubleshooterRecord,
    config: AlertTroubleshooterConfig,
    projectId?: string,
  ): Promise<AlertTroubleshooterRecord> {
    const ref = await this.nativeReference(record, config, projectId);
    return ref
      ? { ...record, extra: { ...record.extra, paseoWorkflow: structuredClone(ref.workflow) } }
      : await this.recoverLegacy(record, config, projectId);
  }
  async upsertManualResult(
    input: NonNullable<
      Parameters<NonNullable<AlertTroubleshooterRecordStore["upsertManualResult"]>>[0]
    >,
  ) {
    return this.operations.run(async () => {
      return await this.single({ ...input, trigger: "manual" });
    });
  }
  async createBatchRequest(input: {
    config: AlertTroubleshooterConfig;
    projectId: string;
    trigger: AlertTroubleshooterQueueTrigger;
    cwd?: string;
    workspaceId?: string;
    resultDirectory?: string;
    scanOutputFile?: string;
    window?: AlertScanWindow;
  }): Promise<AlertTroubleshooterRecord> {
    return this.operations.run(async () => {
      const scope = input.window
        ? `${input.window.start.toISOString()}:${input.window.end.toISOString()}`
        : this.now().toISOString();
      const uniqueId = `bamboo-directory:${hash(`${input.projectId}:${target(input.config)}:${scope}`)}`;
      const existing = (await this.read()).find((entry) => entry.record.recordId === uniqueId);
      if (existing) return structuredClone(existing.record) as AlertTroubleshooterRecord;
      return await this.save({
        projectId: input.projectId,
        target: target(input.config),
        record: {
          recordId: uniqueId,
          uniqueId,
          resultId: null,
          tableDate: this.now().toISOString().slice(0, 10).replaceAll("-", ""),
          messageId: null,
          chatId: null,
          chatName: null,
          messageTime: null,
          messageText: input.window ? "Bamboo 群扫描闭环" : "Bamboo 日报目录排查",
          trigger: input.trigger,
          extra: {
            paseoWorkflow: {
              mode: "batch",
              resultDirectory: input.resultDirectory ?? "",
              dateKeys: bambooDateKeys(input.config.dateLookbackDays, this.now()),
              scanInputs: {
                groupIds: input.config.chats.map((chat) => chat.chatId),
                scanDirUrl: input.config.attributionRecordRoot,
                troubleshootingSopDoc: input.config.troubleshootingSopDoc,
              },
              ...(input.cwd ? { cwd: input.cwd } : {}),
              ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
              ...(input.scanOutputFile ? { scanOutputFile: input.scanOutputFile } : {}),
              ...(input.window
                ? {
                    scanWindow: {
                      start: input.window.start.toISOString(),
                      end: input.window.end.toISOString(),
                    },
                  }
                : {}),
            },
          },
        },
      });
    });
  }
  async listUnclaimed(input: Parameters<AlertTroubleshooterRecordStore["listUnclaimed"]>[0]) {
    return this.operations.run(async () => {
      if (!input.config.troubleshootingEnabled) return [];
      const original = await findUnfinishedBambooDirectoryRequest({
        projectId: input.projectId,
        target: target(input.config),
        dateKeys: bambooDateKeys(input.config.dateLookbackDays, this.now()),
        requests: await this.read(),
        tasks: await this.listTasks(input.projectId),
      });
      const records = await this.collection.listUnclaimed(input);
      const queued = original ? [original] : [];
      for (const record of records) {
        try {
          queued.push(await this.registerNative(record, input.config, input.projectId));
        } catch (error) {
          if (!(error instanceof AlertTroubleshooterPendingError)) throw error;
          // Retain blocked original claims while unrelated records still advance.
          queued.push(record);
        }
      }
      return [...new Map(queued.map((record) => [record.recordId, record])).values()];
    });
  }
  async getRecord(
    input: Parameters<AlertTroubleshooterRecordStore["getRecord"]>[0] & { projectId?: string },
  ) {
    return this.operations.run(async () => {
      const entry = (await this.read()).find(
        (candidate) => candidate.record.recordId === input.recordId,
      );
      if (entry && localRequest(entry.record as AlertTroubleshooterRecord)) {
        if (
          entry.target !== target(input.config) ||
          (input.projectId && entry.projectId !== input.projectId)
        )
          return null;
        return structuredClone(entry.record) as AlertTroubleshooterRecord;
      }
      const record = await this.collection.getRecord(input);
      return record ? await this.executionReference(record, input.config, input.projectId) : null;
    });
  }
  async getRecordByUniqueId(
    input: Parameters<AlertTroubleshooterRecordStore["getRecordByUniqueId"]>[0] & {
      projectId?: string;
    },
  ) {
    return this.operations.run(async () => {
      const entry = (await this.read()).find(
        (candidate) =>
          candidate.record.uniqueId === input.uniqueId &&
          candidate.target === target(input.config) &&
          (!input.projectId || candidate.projectId === input.projectId),
      );
      if (entry && localRequest(entry.record as AlertTroubleshooterRecord))
        return structuredClone(entry.record) as AlertTroubleshooterRecord;
      const record = await this.collection.getRecordByUniqueId(input);
      return record ? await this.executionReference(record, input.config, input.projectId) : null;
    });
  }
  async bindExecutionWorkspace(
    record: AlertTroubleshooterRecord,
    cwd: string,
    context?: { config: AlertTroubleshooterConfig; projectId: string; workspaceId?: string },
  ): Promise<AlertTroubleshooterRecord> {
    return this.operations.run(async () => {
      const entry = (await this.read()).find(
        (candidate) => candidate.record.recordId === record.recordId,
      );
      const workflow = record.extra?.paseoWorkflow as Record<string, unknown> | undefined;
      const native =
        context && (await this.nativeReference(record, context.config, context.projectId));
      if (native) {
        if (native.workflow.resultDirectory)
          return { ...record, extra: { ...record.extra, paseoWorkflow: native.workflow } };
        const boundWorkflow = {
          mode: "single",
          cwd,
          ...(context.workspaceId ? { workspaceId: context.workspaceId } : {}),
          resultDirectory: path.join(
            cwd,
            ".tmp",
            "bamboo-public-closed-loop",
            hash(record.recordId),
          ),
        };
        const state = await this.readState();
        state.nativeReferences = state.nativeReferences.map((ref) =>
          isDeepStrictEqual(ref, native) ? { ...ref, workflow: boundWorkflow } : ref,
        );
        await this.writeState(state);
        return { ...record, extra: { ...record.extra, paseoWorkflow: boundWorkflow } };
      }
      if (!localRequest(record) && workflow?.legacyRecovery !== true) {
        if (context) return await this.recoverLegacy(record, context.config, context.projectId);
        legacyPending(record.recordId);
      }
      if (workflow?.resultDirectory) return record;
      if (!entry || !localRequest(record) || !workflow) {
        if (context) return await this.recoverLegacy(record, context.config, context.projectId);
        legacyPending(record.recordId);
      }
      const bound: AlertTroubleshooterRecord = {
        ...record,
        extra: {
          ...record.extra,
          paseoWorkflow: {
            mode: workflow?.mode ?? "single",
            ...workflow,
            cwd,
            ...(context?.workspaceId ? { workspaceId: context.workspaceId } : {}),
            resultDirectory: path.join(
              cwd,
              ".tmp",
              "bamboo-public-closed-loop",
              hash(record.recordId),
            ),
          },
        },
      };
      return await this.save({ ...entry, record: { ...bound } });
    });
  }
  resolveWorkspace(
    record: AlertTroubleshooterRecord,
  ): { workspaceId: string; cwd: string } | undefined {
    const workflow = record.extra?.paseoWorkflow as Record<string, unknown> | undefined;
    return typeof workflow?.workspaceId === "string" && typeof workflow.cwd === "string"
      ? { workspaceId: workflow.workspaceId, cwd: workflow.cwd }
      : undefined;
  }
  // These are queue lifecycle notifications, never a second Base state machine.
  async markRunning() {}
  async markSucceeded() {}
  async markOutcome() {}
  async markPaused() {}
  async markFailed() {}
  async markPending() {}
  async markRetryScheduled() {}
}
