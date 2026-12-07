import { AsyncQueue } from "./async-io.js";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { writePrivateFileAtomic } from "../private-files.js";
import path from "node:path";
import { z } from "zod";
import {
  type AlertTroubleshooterRunReport,
  AlertTroubleshooterTaskSchema,
  type AlertTroubleshooterTask,
  type AlertTroubleshooterTaskTrigger,
  type AlertTaskAuthBinding,
  type AlertTaskOriginalResources,
} from "@getpaseo/protocol/messages";
import {
  isAlertTroubleshooterRetryDue,
  nextAlertTroubleshooterRetryAt,
} from "./alert-troubleshooter-retry-policy.js";
import { localAlertTroubleshooterRecordId } from "./alert-troubleshooter-task-reference.js";

export type AlertTroubleshooterQueueTrigger = AlertTroubleshooterTaskTrigger;

const LegacyQueueItemSchema = z.object({
  id: z.string(),
  recordId: z.string(),
  messageId: z.string().nullable(),
  trigger: z.enum(["message", "schedule", "table", "manual"]),
  status: z.enum(["queued", "running", "succeeded", "failed"]),
  attempts: z.number().int().nonnegative(),
  queuedAt: z.string(),
  updatedAt: z.string(),
  agentId: z.string().nullable(),
  error: z.string().nullable(),
});
export type AlertTroubleshooterQueueItem = AlertTroubleshooterTask;

const QueueFileSchema = z.object({
  version: z.literal(2),
  items: z.array(AlertTroubleshooterTaskSchema),
});

const LegacyQueueFileSchema = z.object({
  version: z.literal(1),
  items: z.array(LegacyQueueItemSchema),
});

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/gu, "_");
}

function cloneTask(task: AlertTroubleshooterQueueItem): AlertTroubleshooterQueueItem {
  return AlertTroubleshooterTaskSchema.parse(task);
}

export class AlertTroubleshooterQueueStore {
  private readonly operations = new AsyncQueue();

  private readonly recoveredProjects = new Set<string>();

  constructor(
    private readonly paseoHome: string,
    private readonly pluginId: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async enqueue(
    projectId: string,
    input: {
      recordId: string;
      uniqueId?: string;
      resultId?: string | null;
      tableDate?: string;
      messageId?: string | null;
      trigger: AlertTroubleshooterQueueTrigger;
      matchedCount?: number;
      force?: boolean;
      resumeExisting?: boolean;
      originalAuth?: AlertTaskAuthBinding;
      originalResources?: AlertTaskOriginalResources;
    },
  ): Promise<AlertTroubleshooterQueueItem> {
    return this.operations.run(async () => {
      const state = await this.read(projectId);
      if (input.force && input.resumeExisting) {
        const existing = state.items
          .toReversed()
          .find(
            (item) =>
              item.recordId === input.recordId &&
              ["paused", "pending", "failed", "queued", "running"].includes(item.status),
          );
        if (existing) {
          if (existing.status !== "running") {
            existing.status = "queued";
            existing.error = null;
            existing.nextRetryAt = null;
            existing.trigger = input.trigger;
            existing.retryStopped = false;
            existing.updatedAt = this.now().toISOString();
            await this.write(projectId, state);
          }
          return cloneTask(existing);
        }
      }
      if (!input.force) {
        const existing = state.items.find((item) => item.recordId === input.recordId);
        if (existing) return existing;
      }
      const timestamp = this.now().toISOString();
      const item = AlertTroubleshooterTaskSchema.parse({
        id: randomUUID(),
        recordId: input.recordId,
        uniqueId: input.uniqueId ?? `record_id:${input.recordId}`,
        resultId: input.resultId ?? null,
        tableDate: input.tableDate ?? this.now().toISOString().slice(0, 10).replaceAll("-", ""),
        messageId: input.messageId ?? null,
        trigger: input.trigger,
        status: "queued",
        matchedCount: input.matchedCount ?? 1,
        attempts: 0,
        queuedAt: timestamp,
        updatedAt: timestamp,
        nextRetryAt: null,
        agentId: null,
        error: null,
        originalAuth: input.originalAuth,
        originalResources: input.originalResources,
        effectiveCredentialRevision: input.originalAuth?.credentialRevision,
      });
      state.items.push(item);
      await this.write(projectId, state);
      return item;
    });
  }

  async recordFailure(
    projectId: string,
    input: {
      uniqueId: string;
      resultId?: string | null;
      messageId?: string | null;
      trigger: AlertTroubleshooterQueueTrigger;
      matchedCount?: number;
      error: string;
      originalAuth?: AlertTaskAuthBinding;
      originalResources?: AlertTaskOriginalResources;
    },
  ): Promise<AlertTroubleshooterQueueItem> {
    return this.operations.run(async () => {
      const timestamp = this.now().toISOString();
      const item = AlertTroubleshooterTaskSchema.parse({
        id: randomUUID(),
        recordId: localAlertTroubleshooterRecordId(input.uniqueId),
        uniqueId: input.uniqueId,
        resultId: input.resultId ?? null,
        tableDate: timestamp.slice(0, 10).replaceAll("-", ""),
        messageId: input.messageId ?? null,
        trigger: input.trigger,
        status: "failed",
        matchedCount: input.matchedCount ?? 1,
        attempts: 0,
        queuedAt: timestamp,
        updatedAt: timestamp,
        nextRetryAt: null,
        agentId: null,
        error: input.error,
        originalAuth: input.originalAuth,
        originalResources: input.originalResources,
        effectiveCredentialRevision: input.originalAuth?.credentialRevision,
      });
      const state = await this.read(projectId);
      state.items.push(item);
      await this.write(projectId, state);
      return item;
    });
  }

  async claimNext(
    projectId: string,
    options?: {
      trigger?: AlertTroubleshooterQueueTrigger;
      triggers?: readonly AlertTroubleshooterQueueTrigger[];
      maxAutomaticRetries?: number;
    },
  ): Promise<AlertTroubleshooterQueueItem | null> {
    return this.operations.run(async () => {
      const state = await this.read(projectId);
      const item = state.items.find(
        (candidate) =>
          candidate.status === "queued" &&
          (candidate.trigger === "manual" ||
            candidate.attempts <= (options?.maxAutomaticRetries ?? 0)) &&
          (options?.trigger === undefined || candidate.trigger === options.trigger) &&
          (options?.triggers === undefined || options.triggers.includes(candidate.trigger)),
      );
      if (!item) return null;
      item.status = "running";
      item.attempts += 1;
      item.updatedAt = this.now().toISOString();
      item.nextRetryAt = null;
      item.retryStopped = false;
      item.error = null;
      await this.write(projectId, state);
      return { ...item };
    });
  }

  async complete(
    projectId: string,
    itemId: string,
    agentId: string | null,
    status: "succeeded" | "pending" | "not_support" = "succeeded",
    warning?: string,
    report?: AlertTroubleshooterRunReport,
  ): Promise<void> {
    await this.patch(projectId, itemId, {
      status,
      agentId,
      nextRetryAt: null,
      error: warning?.trim() || null,
      report,
    });
  }

  async fail(
    projectId: string,
    itemId: string,
    error: string,
    retry: { intervalMinutes: number; maxAutomaticRetries: number },
  ): Promise<AlertTroubleshooterQueueItem | null> {
    return this.operations.run(async () => {
      const state = await this.read(projectId);
      const item = state.items.find((candidate) => candidate.id === itemId);
      if (!item || item.status === "paused") return null;
      const failedAt = this.now();
      item.status = "failed";
      item.updatedAt = failedAt.toISOString();
      item.retryStopped = false;
      item.nextRetryAt = nextAlertTroubleshooterRetryAt({
        failedAt,
        attempts: item.attempts,
        intervalMinutes: retry.intervalMinutes,
        maxAutomaticRetries: retry.maxAutomaticRetries,
      });
      item.error = error;
      await this.write(projectId, state);
      return cloneTask(item);
    });
  }

  async stopRetry(projectId: string, itemId: string, error: string): Promise<void> {
    await this.patch(projectId, itemId, {
      status: "failed",
      nextRetryAt: null,
      retryStopped: true,
      error,
    });
  }

  async promoteDueRetries(
    projectId: string,
    retry: { intervalMinutes: number; maxAutomaticRetries: number },
  ): Promise<number> {
    return this.operations.run(async () => {
      const state = await this.read(projectId);
      const now = this.now();
      let promoted = 0;
      let changed = false;
      for (const item of state.items) {
        if (
          item.status === "queued" &&
          item.trigger !== "manual" &&
          item.attempts > retry.maxAutomaticRetries
        ) {
          item.status = "failed";
          item.updatedAt = now.toISOString();
          item.nextRetryAt = null;
          item.error ??= `已达到自动重试上限（${retry.maxAutomaticRetries} 次）`;
          changed = true;
          continue;
        }
        if (item.status !== "failed") continue;
        if (item.retryStopped) {
          if (item.nextRetryAt !== null) {
            item.nextRetryAt = null;
            changed = true;
          }
          continue;
        }
        const failedAt = new Date(item.updatedAt);
        const nextRetryAt = Number.isFinite(failedAt.getTime())
          ? nextAlertTroubleshooterRetryAt({
              failedAt,
              attempts: item.attempts,
              intervalMinutes: retry.intervalMinutes,
              maxAutomaticRetries: retry.maxAutomaticRetries,
            })
          : null;
        if (item.nextRetryAt !== nextRetryAt) {
          item.nextRetryAt = nextRetryAt;
          changed = true;
        }
        if (!isAlertTroubleshooterRetryDue(nextRetryAt, now)) continue;
        item.status = "queued";
        item.updatedAt = now.toISOString();
        item.nextRetryAt = null;
        promoted += 1;
        changed = true;
      }
      if (changed) await this.write(projectId, state);
      return promoted;
    });
  }

  async countQueued(projectId: string): Promise<number> {
    return this.operations.run(async () => {
      return (await this.read(projectId)).items.filter((item) => item.status === "queued").length;
    });
  }

  async list(projectId: string): Promise<AlertTroubleshooterQueueItem[]> {
    return this.operations.run(async () => {
      return (await this.read(projectId)).items
        .map(cloneTask)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    });
  }

  async get(projectId: string, itemId: string): Promise<AlertTroubleshooterQueueItem | null> {
    return this.operations.run(async () => {
      const item = (await this.read(projectId)).items.find((candidate) => candidate.id === itemId);
      return item ? { ...item } : null;
    });
  }

  /** Diagnostic reads must not trigger startup recovery or mark a project recovered. */
  async peek(projectId: string, itemId: string): Promise<AlertTroubleshooterQueueItem | null> {
    return this.peekMatching(projectId, (item) => item.id === itemId);
  }

  async withPausedAttempt(
    projectId: string,
    expected: AlertTroubleshooterQueueItem,
    invoke: (task: AlertTroubleshooterQueueItem) => { completion: Promise<void> },
  ): Promise<{ completion: Promise<void> } | null> {
    return this.operations.run(async () => {
      const task = await this.readPeekMatching(projectId, (item) => item.id === expected.id);
      if (
        task?.status !== "paused" ||
        task.attempts !== expected.attempts ||
        task.updatedAt !== expected.updatedAt
      )
        return null;
      // Invoke synchronously after the read; await completion outside both owners' guards.
      return invoke(task);
    });
  }

  async peekByReference(
    projectId: string,
    reference: { uniqueId?: string; resultId?: string },
  ): Promise<AlertTroubleshooterQueueItem | null> {
    return this.peekMatching(
      projectId,
      (item) =>
        ["paused", "pending", "failed", "queued", "running"].includes(item.status) &&
        (reference.uniqueId !== undefined
          ? item.uniqueId === reference.uniqueId
          : item.resultId === reference.resultId),
    );
  }

  private async peekMatching(
    projectId: string,
    matches: (item: AlertTroubleshooterQueueItem) => boolean,
  ): Promise<AlertTroubleshooterQueueItem | null> {
    return this.operations.run(() => this.readPeekMatching(projectId, matches));
  }

  private async readPeekMatching(
    projectId: string,
    matches: (item: AlertTroubleshooterQueueItem) => boolean,
  ): Promise<AlertTroubleshooterQueueItem | null> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.filePath(projectId), "utf8"));
      const current = QueueFileSchema.safeParse(raw);
      const state = current.success ? current.data : this.migrateLegacy(raw);
      const task = state.items.toReversed().find(matches);
      return task ? cloneTask(task) : null;
    } catch {
      return null;
    }
  }

  async attachExecutionMetadata(
    projectId: string,
    itemId: string,
    resources: AlertTaskOriginalResources,
    effectiveCredentialRevision?: string | null,
  ): Promise<void> {
    await this.operations.run(async () => {
      const state = await this.read(projectId);
      const item = state.items.find((task) => task.id === itemId);
      if (!item || item.status === "paused") return;
      // First accepted locations win. Resumption never rebinds original artifacts.
      const stageAgents = [...(item.originalResources?.stageAgents ?? [])];
      for (const agent of resources.stageAgents ?? []) {
        if (
          !stageAgents.some((saved) => saved.stage === agent.stage && saved.round === agent.round)
        )
          stageAgents.push(agent);
      }
      item.originalResources = {
        ...resources,
        ...item.originalResources,
        ...(stageAgents.length > 0 ? { stageAgents } : {}),
      };
      if (effectiveCredentialRevision !== undefined)
        item.effectiveCredentialRevision = effectiveCredentialRevision;
      await this.write(projectId, state);
    });
  }

  async attachAgent(
    projectId: string,
    itemId: string,
    agentId: string,
    preservePrimary = false,
  ): Promise<void> {
    await this.operations.run(async () => {
      const state = await this.read(projectId);
      const item = state.items.find((task) => task.id === itemId);
      if (!item || item.status === "paused") return;
      item.agentId = preservePrimary ? (item.agentId ?? agentId) : agentId;
      item.status = "running";
      item.error = null;
      item.updatedAt = this.now().toISOString();
      await this.write(projectId, state);
    });
  }

  async replaceRecordReference(
    projectId: string,
    itemId: string,
    input: {
      recordId: string;
      uniqueId: string;
      resultId: string | null;
      tableDate: string;
      messageId: string | null;
    },
  ): Promise<AlertTroubleshooterQueueItem | null> {
    return this.operations.run(async () => {
      const state = await this.read(projectId);
      const item = state.items.find((candidate) => candidate.id === itemId);
      if (!item) return null;
      state.items = state.items.filter(
        (candidate) =>
          candidate.id === itemId ||
          candidate.recordId !== input.recordId ||
          candidate.status !== "queued",
      );
      Object.assign(item, input, { updatedAt: this.now().toISOString() });
      await this.write(projectId, state);
      return cloneTask(item);
    });
  }

  async pause(
    projectId: string,
    taskIds: readonly string[],
  ): Promise<AlertTroubleshooterQueueItem[]> {
    return this.operations.run(async () => {
      const state = await this.read(projectId);
      const requested = new Set(taskIds);
      const updatedAt = this.now().toISOString();
      let changed = false;
      for (const item of state.items) {
        if (
          !requested.has(item.id) ||
          (item.status !== "queued" && item.status !== "running" && !item.nextRetryAt)
        ) {
          continue;
        }
        item.status = "paused";
        item.updatedAt = updatedAt;
        item.nextRetryAt = null;
        changed = true;
      }
      if (changed) await this.write(projectId, state);
      return state.items
        .filter((item) => requested.has(item.id) && item.status === "paused")
        .map(cloneTask);
    });
  }

  async deleteMany(
    projectId: string,
    taskIds: readonly string[],
  ): Promise<AlertTroubleshooterQueueItem[]> {
    return this.operations.run(async () => {
      const state = await this.read(projectId);
      const requested = new Set(taskIds);
      const deleted = state.items.filter((item) => requested.has(item.id)).map(cloneTask);
      if (deleted.length === 0) return [];
      state.items = state.items.filter((item) => !requested.has(item.id));
      await this.write(projectId, state);
      return deleted;
    });
  }

  private async patch(
    projectId: string,
    itemId: string,
    patch: Partial<
      Pick<
        AlertTroubleshooterQueueItem,
        "status" | "error" | "agentId" | "nextRetryAt" | "retryStopped" | "report"
      >
    >,
  ): Promise<void> {
    return this.operations.run(async () => {
      const state = await this.read(projectId);
      const item = state.items.find((candidate) => candidate.id === itemId);
      if (!item || item.status === "paused") return;
      Object.assign(item, patch, { updatedAt: this.now().toISOString() });
      await this.write(projectId, state);
    });
  }

  private filePath(projectId: string): string {
    return path.join(
      this.paseoHome,
      "projects",
      safeSegment(projectId),
      "plugin-data",
      safeSegment(this.pluginId),
      "alert-queue.json",
    );
  }

  private async read(projectId: string): Promise<z.infer<typeof QueueFileSchema>> {
    const filePath = this.filePath(projectId);
    try {
      const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
      const current = QueueFileSchema.safeParse(raw);
      const parsed = current.success ? current.data : this.migrateLegacy(raw);
      if (!this.recoveredProjects.has(projectId)) {
        this.recoveredProjects.add(projectId);
        let changed = false;
        for (const item of parsed.items) {
          if (item.status !== "running") continue;
          item.status = "queued";
          item.updatedAt = this.now().toISOString();
          changed = true;
        }
        if (changed) await this.write(projectId, parsed);
      }
      return parsed;
    } catch {
      this.recoveredProjects.add(projectId);
      return { version: 2, items: [] };
    }
  }

  private migrateLegacy(raw: unknown): z.infer<typeof QueueFileSchema> {
    const legacy = LegacyQueueFileSchema.parse(raw);
    const items = legacy.items.map((item) =>
      AlertTroubleshooterTaskSchema.parse({
        ...item,
        uniqueId: `record_id:${item.recordId}`,
        resultId: null,
        tableDate: item.queuedAt.slice(0, 10).replaceAll("-", ""),
        matchedCount: 1,
      }),
    );
    return { version: 2, items };
  }

  private async write(projectId: string, state: z.infer<typeof QueueFileSchema>): Promise<void> {
    const filePath = this.filePath(projectId);
    await writePrivateFileAtomic(
      filePath,
      `${JSON.stringify(QueueFileSchema.parse(state), null, 2)}\n`,
    );
  }
}
