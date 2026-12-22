import { StoreOperations, pathExists } from "../async-storage.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  LarkSubstituteTaskSchema,
  type LarkSubstituteTask,
  type LarkSubstituteTaskFailureStage,
  type LarkSubstituteTaskSource,
  type LarkSubstituteTaskStatus,
} from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";
import {
  LarkTaskReviewContextSchema,
  type LarkTaskReviewContext,
} from "./lark-task-review-context.js";
import type { LarkTaskIdentityDelivery } from "@getpaseo/protocol/channel/lark/task-identity";
import { preconvertPersonalMessageContent } from "./user-session/protocol/proto.js";
import { LARK_DAEMON_RESTART_INTERRUPTED_ERROR } from "./lark-task-restart-recovery.js";

const LARK_SUBSTITUTE_TASK_STORE_VERSION = 1;
const MAX_STORED_TASKS = 2_000;
const MAX_RECORDING_ONLY_TASKS = 200;
const StoredTaskSchema = LarkSubstituteTaskSchema.extend({
  recordingOnly: z.boolean().optional(),
  hidden: z.boolean().optional(),
  reviewContext: LarkTaskReviewContextSchema.optional(),
});

const LarkSubstituteTaskStorePayloadSchema = z.object({
  version: z.literal(LARK_SUBSTITUTE_TASK_STORE_VERSION),
  tasks: z.array(StoredTaskSchema),
  deliveryAuthorities: z
    .record(
      z.string(),
      z.object({
        messageId: z.string().min(1),
        appId: z.string().min(1),
        openId: z.string().min(1),
        chatType: z.enum(["group", "p2p"]).optional(),
        fingerprint: z.string().optional(),
      }),
    )
    .default({}),
});

type LarkSubstituteTaskStorePayload = z.infer<typeof LarkSubstituteTaskStorePayloadSchema>;
type StoredLarkSubstituteTask = z.infer<typeof StoredTaskSchema>;

export interface EnqueueLarkSubstituteTaskInput {
  /** Refresh an unsent personal card task without changing its pinned authority. */
  refreshSource?: boolean;
  identity?: LarkSubstituteTask["identity"];
  configurationSnapshot?: LarkSubstituteTask["configurationSnapshot"];
  modeId: string;
  modeName: string;
  botId: string;
  source: LarkSubstituteTaskSource;
  chatId: string;
  chatName: string | null;
  messageId: string;
  senderOpenId: string | null;
  senderName: string | null;
  content: string;
  rawMessage?: LarkSubstituteTask["rawMessage"];
  scheduledAt: string | null;
}

export interface RecordLarkSubstituteTaskFailureInput {
  taskId?: string;
  modeId: string;
  modeName: string;
  botId: string;
  source: LarkSubstituteTaskSource;
  stage: LarkSubstituteTaskFailureStage;
  chatId?: string | null;
  chatName?: string | null;
  messageId?: string | null;
  senderOpenId?: string | null;
  senderName?: string | null;
  content?: string | null;
  rawMessage?: LarkSubstituteTask["rawMessage"];
  error: string;
}

function cloneTask(task: LarkSubstituteTask): LarkSubstituteTask {
  return structuredClone(task);
}

function limitStoredTasks(tasks: readonly StoredLarkSubstituteTask[]): StoredLarkSubstituteTask[] {
  const sorted = [...tasks].sort((left, right) => left.updatedAt.localeCompare(right.updatedAt));
  const keptRecordingOnly = new Set(
    sorted
      .filter((task) => task.recordingOnly)
      .slice(-MAX_RECORDING_ONLY_TASKS)
      .map((task) => task.id),
  );
  return sorted
    .filter((task) => !task.recordingOnly || keptRecordingOnly.has(task.id))
    .slice(-MAX_STORED_TASKS);
}

function sourceMetadata(raw: LarkSubstituteTask["rawMessage"]): string {
  if (!raw || typeof raw !== "object") return "";
  return JSON.stringify(
    ["cardId", "cardStreaming", "threadId", "rootId", "parentId", "chatType"].map(
      (key) => (raw as Record<string, unknown>)[key] ?? null,
    ),
  );
}

function sourceRevision(raw: LarkSubstituteTask["rawMessage"]): number {
  const revision = raw && typeof raw === "object" ? raw.paseoSourceRevision : undefined;
  return typeof revision === "number" && Number.isSafeInteger(revision) ? revision : 0;
}

function canRefreshSource(
  current: z.infer<typeof StoredTaskSchema>,
  input: EnqueueLarkSubstituteTaskInput,
): boolean {
  return Boolean(
    input.refreshSource &&
    !current.hidden &&
    !current.delivery &&
    !current.identityDelivery &&
    ["pending", "running", "skipped", "failed", "review"].includes(current.status) &&
    current.chatId === input.chatId &&
    current.senderOpenId === input.senderOpenId &&
    current.identity?.read.type === "user" &&
    isDeepStrictEqual(current.identity, input.identity) &&
    (current.content !== input.content ||
      sourceMetadata(current.rawMessage) !== sourceMetadata(input.rawMessage)),
  );
}

function initialSourceMessage(input: EnqueueLarkSubstituteTaskInput) {
  return input.refreshSource
    ? { ...structuredClone(input.rawMessage), paseoSourceRevision: 0 }
    : structuredClone(input.rawMessage);
}

function resolveFailureRawMessage({
  rawMessage,
  existing,
  messageId,
}: {
  rawMessage: LarkSubstituteTask["rawMessage"];
  existing: LarkSubstituteTask;
  messageId: string;
}): LarkSubstituteTask["rawMessage"] {
  if (rawMessage !== undefined) return structuredClone(rawMessage);
  return existing.messageId === messageId ? existing.rawMessage : null;
}

export interface LarkTaskChangeEvent {
  taskId: string;
  task: LarkSubstituteTask | null;
}

export class LarkSubstituteTaskStore {
  private readonly changeListeners = new Set<(event: LarkTaskChangeEvent) => void>();

  onTaskChanged(listener: (event: LarkTaskChangeEvent) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  async initialize(): Promise<void> {
    return await this.operations.run(async () => {
      if (!this.loaded) await this.load();
    });
  }

  private readonly operations = new StoreOperations();
  static async open(paseoHome: string): Promise<LarkSubstituteTaskStore> {
    const store = new LarkSubstituteTaskStore(paseoHome);
    await store.initialize();
    return store;
  }

  private readonly filePath: string;
  private loaded = false;
  private payload: LarkSubstituteTaskStorePayload = {
    version: LARK_SUBSTITUTE_TASK_STORE_VERSION,
    tasks: [],
    deliveryAuthorities: {},
  };

  constructor(paseoHome: string) {
    this.filePath = path.join(paseoHome, "channels", "lark-substitute-tasks.json");
  }

  getFilePath(): string {
    return this.filePath;
  }

  list(): LarkSubstituteTask[] {
    this.ensureLoaded();
    return this.payload.tasks
      .filter((task) => !task.hidden)
      .map(cloneTask)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  /** Lightweight echo check for incoming personal messages; never clones stored messages. */
  hasIdentityDeliveryMessage(accountId: string, messageId: string, cid: string): boolean {
    this.ensureLoaded();
    return this.payload.tasks.some(
      (task) =>
        !task.hidden &&
        task.identity?.reply.type === "user" &&
        task.identity.reply.accountId === accountId &&
        task.identityDelivery !== undefined &&
        (task.identityDelivery.messageId === messageId ||
          (Boolean(cid) && task.identityDelivery.requestId === cid)),
    );
  }

  /** Detached lifecycle/ownership data; archive checks must not clone source messages. */
  listAgentMetadata(
    targetAgentId: string,
  ): Array<Pick<LarkSubstituteTask, "agentId" | "modeId" | "status" | "updatedAt">> {
    this.ensureLoaded();
    return this.payload.tasks
      .filter((task) => !task.hidden && task.agentId === targetAgentId)
      .map(({ agentId, modeId, status, updatedAt }) => ({ agentId, modeId, status, updatedAt }))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  get(taskId: string): LarkSubstituteTask | null {
    this.ensureLoaded();
    const task = this.payload.tasks.find((entry) => entry.id === taskId && !entry.hidden);
    return task ? cloneTask(task) : null;
  }

  getForMessage(modeId: string, messageId: string): LarkSubstituteTask | null {
    this.ensureLoaded();
    const task = this.payload.tasks.find(
      (entry) => entry.modeId === modeId && entry.messageId === messageId,
    );
    return task ? cloneTask(task) : null;
  }

  isCurrentSource(expected: LarkSubstituteTask): boolean {
    const current = this.get(expected.id);
    return Boolean(
      current &&
      current.messageId === expected.messageId &&
      current.chatId === expected.chatId &&
      current.senderOpenId === expected.senderOpenId &&
      current.content === expected.content &&
      sourceRevision(current.rawMessage) === sourceRevision(expected.rawMessage) &&
      sourceMetadata(current.rawMessage) === sourceMetadata(expected.rawMessage),
    );
  }

  hasMessage(modeId: string, messageId: string): boolean {
    this.ensureLoaded();
    return this.payload.tasks.some(
      (task) => task.modeId === modeId && task.messageId === messageId && !task.recordingOnly,
    );
  }

  isRecordingOnly(taskId: string): boolean {
    this.ensureLoaded();
    return this.payload.tasks.some((task) => task.id === taskId && task.recordingOnly);
  }

  async bindDeliveryAuthority(
    taskId: string,
    messageId: string,
    authority: { appId: string; openId: string; chatType?: "group" | "p2p"; fingerprint?: string },
  ): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const task = this.get(taskId);
      if (!task || task.messageId !== messageId) throw new Error("替身任务发送身份与源消息不匹配");
      if (this.isRecordingOnly(taskId)) throw new Error("仅记录的替身任务不能绑定发送身份");
      this.payload.deliveryAuthorities[taskId] = { messageId, ...authority };
      await this.persistTasks(this.payload.tasks);
    });
  }

  getDeliveryAuthority(
    taskId: string,
  ): { appId: string; openId: string; chatType?: "group" | "p2p"; fingerprint?: string } | null {
    this.ensureLoaded();
    const task = this.get(taskId);
    const authority = this.payload.deliveryAuthorities[taskId];
    if (!task || authority?.messageId !== task.messageId) return null;
    const { messageId: _messageId, ...identity } = authority;
    return identity;
  }
  getReviewContext(taskId: string): LarkTaskReviewContext | undefined {
    return structuredClone(
      this.payload.tasks.find((t) => t.id === taskId && !t.hidden)?.reviewContext,
    );
  }
  async stageReview(taskId: string, draft: string, reviewContext: LarkTaskReviewContext) {
    return this.operations.run(async () => {
      const task = this.get(taskId);
      if (!task || task.delivery || !["running", "pending"].includes(task.status)) return null;
      return this.update(taskId, {
        status: "review",
        draft,
        reviewContext,
        error: null,
        updatedAt: new Date().toISOString(),
      });
    });
  }
  async updateReply(
    taskId: string,
    expected: LarkSubstituteTaskStatus[],
    patch: Partial<LarkSubstituteTask>,
  ) {
    return this.operations.run(async () => {
      const stored = this.payload.tasks.find((t) => t.id === taskId && !t.hidden);
      if (!stored || !expected.includes(stored.status))
        throw new Error("任务状态已变化，请刷新后重试。");
      return this.update(taskId, { ...patch, updatedAt: new Date().toISOString() });
    });
  }

  async enqueue(
    input: EnqueueLarkSubstituteTaskInput,
    now: string,
    skipReason?: string,
  ): Promise<LarkSubstituteTask> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const recorded = this.payload.tasks.find(
        (task) => task.modeId === input.modeId && task.messageId === input.messageId,
      );
      if (skipReason && recorded?.recordingOnly) {
        await this.markRejected(recorded.id, now, skipReason, true);
        return this.get(recorded.id)!;
      }
      if (recorded && !recorded.recordingOnly) {
        return this.refreshRecordedSource(recorded, input, now, skipReason);
      }
      const existingIndex = this.payload.tasks.findIndex(
        (task) =>
          task.modeId === input.modeId &&
          task.chatId === input.chatId &&
          task.source === input.source &&
          !task.hidden &&
          isDeepStrictEqual(task.identity, input.identity) &&
          task.status === "pending",
      );
      if (existingIndex >= 0 && !skipReason) {
        const current = this.payload.tasks[existingIndex]!;
        const updated = LarkSubstituteTaskSchema.parse({
          ...current,
          ...input,
          rawMessage: structuredClone(input.rawMessage ?? null),
          failureStage: null,
          error: null,
          updatedAt: now,
        });
        const tasks = [...this.payload.tasks];
        tasks[existingIndex] = updated;
        await this.persistTasks(
          recorded?.recordingOnly ? tasks.filter((task) => task.id !== recorded.id) : tasks,
        );
        return cloneTask(updated);
      }
      if (recorded?.recordingOnly && !skipReason) {
        const promoted = LarkSubstituteTaskSchema.parse({
          ...recorded,
          ...input,
          status: "pending",
          startedAt: null,
          completedAt: null,
          error: null,
          failureStage: null,
          updatedAt: now,
        });
        const tasks = this.payload.tasks.map((task) => (task.id === recorded.id ? promoted : task));
        await this.persistTasks(tasks);
        return cloneTask(promoted);
      }
      const task = StoredTaskSchema.parse({
        ...input,
        rawMessage: initialSourceMessage(input),
        id: randomUUID(),
        status: skipReason ? "skipped" : "pending",
        recordingOnly: skipReason ? true : undefined,
        startedAt: null,
        completedAt: skipReason ? now : null,
        agentId: null,
        error: skipReason ?? null,
        failureStage: null,
        createdAt: now,
        updatedAt: now,
      });
      await this.persistTasks([...this.payload.tasks, task]);
      return cloneTask(task);
    });
  }

  private async refreshRecordedSource(
    recorded: z.infer<typeof StoredTaskSchema>,
    input: EnqueueLarkSubstituteTaskInput,
    now: string,
    skipReason?: string,
  ): Promise<LarkSubstituteTask> {
    if (!canRefreshSource(recorded, input)) return cloneTask(recorded);
    const updated = StoredTaskSchema.parse({
      ...recorded,
      content: input.content,
      rawMessage: {
        ...input.rawMessage,
        paseoSourceRevision: sourceRevision(recorded.rawMessage) + 1,
      },
      scheduledAt: input.scheduledAt,
      status: skipReason ? "skipped" : "pending",
      agentId: null,
      startedAt: null,
      completedAt: skipReason ? now : null,
      draft: undefined,
      reviewContext: undefined,
      error: skipReason ?? null,
      failureStage: null,
      updatedAt: now,
    });
    await this.persistTasks(
      this.payload.tasks.map((task) => (task.id === recorded.id ? updated : task)),
    );
    return cloneTask(updated);
  }

  async beginIdentityDelivery(
    taskId: string,
    delivery: LarkTaskIdentityDelivery,
    expectedSource?: LarkSubstituteTask,
  ) {
    return this.operations.run(async () => {
      if (expectedSource && !this.isCurrentSource(expectedSource)) return null;
      const task = this.get(taskId);
      if (!task?.identity || (task.identityDelivery && task.identityDelivery.status !== "review"))
        return null;
      return this.update(taskId, {
        identityDelivery: delivery,
        updatedAt: new Date().toISOString(),
      });
    });
  }

  async updateIdentityDelivery(taskId: string, delivery: LarkTaskIdentityDelivery) {
    return this.operations.run(async () => {
      const task = this.get(taskId);
      if (!task?.identityDelivery || task.identityDelivery.requestId !== delivery.requestId)
        throw new Error("投递请求不匹配");
      return this.update(taskId, {
        identityDelivery: delivery,
        updatedAt: new Date().toISOString(),
      });
    });
  }

  /**
   * 话题内 `/ai` 续聊开启新一轮回答投递。首轮投递已终态（sent/unknown/discarded）或
   * 从未投递时允许用新的 requestId 覆盖当前投递槽；正在发送/待审核的槽不能被覆盖。
   */
  async beginContinuationIdentityDelivery(taskId: string, delivery: LarkTaskIdentityDelivery) {
    return this.operations.run(async () => {
      const task = this.get(taskId);
      if (!task?.identity) return null;
      const current = task.identityDelivery;
      if (current && !["sent", "unknown", "discarded"].includes(current.status)) return null;
      return this.update(taskId, {
        identityDelivery: delivery,
        updatedAt: new Date().toISOString(),
      });
    });
  }

  async markRunning(
    taskId: string,
    now: string,
    options?: { onlyIfPending: boolean; expectedSource?: LarkSubstituteTask },
  ): Promise<LarkSubstituteTask | null> {
    return await this.operations.run(async () => {
      if (options?.expectedSource && !this.isCurrentSource(options.expectedSource)) return null;
      if (options?.onlyIfPending && this.get(taskId)?.status !== "pending") return null;
      return await this.updateStatus(taskId, "running", now, {
        startedAt: now,
        completedAt: null,
        error: null,
        failureStage: null,
      });
    });
  }

  async updateSourceMessage(
    taskId: string,
    source: {
      messageId: string;
      chatId: string;
      content: string;
      rawMessage: LarkSubstituteTask["rawMessage"];
    },
  ): Promise<LarkSubstituteTask | null> {
    return await this.operations.run(async () => {
      const task = this.get(taskId);
      if (!task || task.messageId !== source.messageId || task.chatId !== source.chatId)
        throw new Error("替身任务源消息身份不匹配");
      return await this.update(taskId, {
        content: source.content,
        rawMessage: structuredClone(source.rawMessage),
      });
    });
  }

  async attachAgent(
    taskId: string,
    agentId: string,
    now: string,
    expectedSource?: LarkSubstituteTask,
  ): Promise<LarkSubstituteTask | null> {
    return await this.operations.run(async () => {
      if (expectedSource && !this.isCurrentSource(expectedSource)) return null;
      return await this.update(taskId, { agentId, updatedAt: now });
    });
  }

  async markCompleted(
    taskId: string,
    status: Extract<LarkSubstituteTaskStatus, "completed" | "skipped" | "failed">,
    now: string,
    error: string | null = null,
    failureStage: LarkSubstituteTaskFailureStage | null = null,
    expectedSource?: LarkSubstituteTask,
    onlyIfPending = false,
  ): Promise<LarkSubstituteTask | null> {
    return await this.operations.run(async () => {
      if (expectedSource && !this.isCurrentSource(expectedSource)) return null;
      if (onlyIfPending && this.get(taskId)?.status !== "pending") return null;
      return await this.updateStatus(taskId, status, now, {
        completedAt: now,
        error,
        failureStage: status === "failed" ? (failureStage ?? "processing") : null,
      });
    });
  }

  async markRejected(taskId: string, now: string, reason: string, retain: boolean): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const tasks = this.payload.tasks.flatMap((task) => {
        if (task.id !== taskId) return [task];
        return [
          StoredTaskSchema.parse({
            ...task,
            status: "skipped",
            recordingOnly: true,
            hidden: retain ? undefined : true,
            scheduledAt: null,
            startedAt: null,
            completedAt: now,
            agentId: null,
            error: reason,
            failureStage: null,
            updatedAt: now,
          }),
        ];
      });
      await this.persistTasks(tasks);
    });
  }

  async recordOperationalFailure(
    input: RecordLarkSubstituteTaskFailureInput,
    now: string,
  ): Promise<LarkSubstituteTask> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const chatId = input.chatId?.trim() || `${input.source}:${input.modeId}`;
      const messageId =
        input.messageId?.trim() || `${input.source}-failure:${input.stage}:${chatId}`;
      const existing = this.findFailureTask(input, chatId, messageId);
      if (existing) {
        const updated = await this.update(existing.id, {
          modeName: input.modeName,
          botId: input.botId,
          messageId,
          chatName: input.chatName ?? existing.chatName,
          senderOpenId: input.senderOpenId ?? existing.senderOpenId,
          senderName: input.senderName ?? existing.senderName,
          content: input.content?.trim() || existing.content,
          rawMessage: resolveFailureRawMessage({
            rawMessage: input.rawMessage,
            existing,
            messageId,
          }),
          status: "failed",
          scheduledAt: null,
          completedAt: now,
          error: input.error,
          failureStage: input.stage,
          updatedAt: now,
        });
        if (!updated) throw new Error(`无法更新替身失败任务 ${existing.id}`);
        return updated;
      }
      const task = LarkSubstituteTaskSchema.parse({
        id: randomUUID(),
        modeId: input.modeId,
        modeName: input.modeName,
        botId: input.botId,
        source: input.source,
        chatId,
        chatName: input.chatName ?? null,
        messageId,
        senderOpenId: input.senderOpenId ?? null,
        senderName: input.senderName ?? null,
        content: input.content?.trim() || this.failureContent(input.stage),
        rawMessage: structuredClone(input.rawMessage),
        status: "failed",
        scheduledAt: null,
        startedAt: null,
        completedAt: now,
        agentId: null,
        error: input.error,
        failureStage: input.stage,
        createdAt: now,
        updatedAt: now,
      });
      await this.persistTasks([...this.payload.tasks, task]);
      return cloneTask(task);
    });
  }

  private findFailureTask(
    input: RecordLarkSubstituteTaskFailureInput,
    chatId: string,
    messageId: string,
  ): LarkSubstituteTask | undefined {
    if (input.taskId) {
      const ownedTask = this.payload.tasks.find((task) => task.id === input.taskId);
      if (
        !ownedTask ||
        ownedTask.modeId !== input.modeId ||
        ownedTask.botId !== input.botId ||
        ownedTask.source !== input.source ||
        ownedTask.messageId !== messageId ||
        ownedTask.chatId !== chatId
      ) {
        throw new Error("替身失败任务与源消息身份不匹配");
      }
      return ownedTask;
    }
    const messageTask = input.messageId
      ? this.payload.tasks.find(
          (task) => task.modeId === input.modeId && task.messageId === messageId,
        )
      : undefined;
    return (
      messageTask ??
      this.payload.tasks.find(
        (task) =>
          task.modeId === input.modeId &&
          task.source === input.source &&
          task.chatId === chatId &&
          task.failureStage === input.stage &&
          task.status === "failed",
      )
    );
  }

  async recordPrivateScanFailure(
    input: Pick<EnqueueLarkSubstituteTaskInput, "modeId" | "modeName" | "botId">,
    now: string,
    error: string,
  ): Promise<LarkSubstituteTask> {
    return await this.operations.run(async () => {
      return await this.recordOperationalFailure(
        {
          ...input,
          source: "private_scan",
          stage: "private_scan",
          chatId: `private-scan:${input.modeId}`,
          chatName: "授权用户私聊扫描",
          content: "扫描授权用户的新增私聊消息",
          error,
        },
        now,
      );
    });
  }

  async pause(taskIds: readonly string[], now: string): Promise<string[]> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const requested = new Set(taskIds);
      const pausedTaskIds: string[] = [];
      const tasks = this.payload.tasks.map((task) => {
        if (task.hidden || !requested.has(task.id) || task.status !== "pending") return task;
        pausedTaskIds.push(task.id);
        return LarkSubstituteTaskSchema.parse({
          ...task,
          status: "paused",
          scheduledAt: null,
          updatedAt: now,
        });
      });
      if (pausedTaskIds.length > 0) await this.persistTasks(tasks);
      return pausedTaskIds;
    });
  }

  async pausePendingForMode(modeId: string, now: string): Promise<string[]> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      return await this.pause(
        this.payload.tasks
          .filter((task) => task.modeId === modeId && task.status === "pending")
          .map((task) => task.id),
        now,
      );
    });
  }

  async resetFailedForRetry(taskIds: readonly string[], now: string): Promise<string[]> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const requested = new Set(taskIds);
      const retriedTaskIds: string[] = [];
      const tasks = this.payload.tasks.map((task) => {
        if (
          task.hidden ||
          !requested.has(task.id) ||
          !["failed", "paused"].includes(task.status) ||
          task.delivery ||
          task.identityDelivery
        )
          return task;
        retriedTaskIds.push(task.id);
        return LarkSubstituteTaskSchema.parse({
          ...task,
          status: "pending",
          scheduledAt: null,
          startedAt: null,
          completedAt: null,
          agentId: null,
          error: null,
          failureStage: null,
          draft: undefined,
          reviewContext: undefined,
          updatedAt: now,
        });
      });
      if (retriedTaskIds.length > 0) await this.persistTasks(tasks);
      return retriedTaskIds;
    });
  }

  /** 刷新任务快照中的模型与工作目录目标，保留创建时固定的身份和其他配置。 */
  async refreshConfigurationTarget(
    taskId: string,
    configuration: Pick<
      NonNullable<LarkSubstituteTask["configurationSnapshot"]>,
      "target" | "updatedAt"
    >,
    now: string,
  ): Promise<LarkSubstituteTask | null> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const stored = this.payload.tasks.find((task) => task.id === taskId && !task.hidden);
      if (!stored?.configurationSnapshot) return null;
      if (isDeepStrictEqual(stored.configurationSnapshot.target, configuration.target))
        return cloneTask(stored);
      return await this.update(taskId, {
        configurationSnapshot: {
          ...stored.configurationSnapshot,
          target: structuredClone(configuration.target),
          updatedAt: configuration.updatedAt,
        },
        updatedAt: now,
      });
    });
  }

  async deleteMany(taskIds: readonly string[]): Promise<string[]> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const requested = new Set(taskIds);
      const existing = new Set(
        this.payload.tasks
          .filter((t) => !t.hidden && t.status !== "sending")
          .map((task) => task.id),
      );
      const deletedTaskIds = taskIds.filter((taskId) => existing.has(taskId));
      if (deletedTaskIds.length === 0) return [];
      await this.persistTasks(
        this.payload.tasks.map((task) =>
          requested.has(task.id) && existing.has(task.id) ? { ...task, hidden: true } : task,
        ),
      );
      return deletedTaskIds;
    });
  }

  private async updateStatus(
    taskId: string,
    status: LarkSubstituteTaskStatus,
    now: string,
    patch: Partial<z.infer<typeof StoredTaskSchema>>,
  ): Promise<LarkSubstituteTask | null> {
    return await this.update(taskId, { ...patch, status, updatedAt: now });
  }

  private async update(
    taskId: string,
    patch: Partial<z.infer<typeof StoredTaskSchema>>,
  ): Promise<LarkSubstituteTask | null> {
    this.ensureLoaded();
    const index = this.payload.tasks.findIndex((task) => task.id === taskId);
    if (index < 0) return null;
    const updated = StoredTaskSchema.parse({
      ...this.payload.tasks[index],
      ...patch,
    });
    const tasks = [...this.payload.tasks];
    tasks[index] = updated;
    await this.persistTasks(tasks);
    return cloneTask(updated);
  }

  private ensureLoaded(): void {
    this.operations.assertAvailable();
    if (!this.loaded)
      throw new Error(
        "LarkSubstituteTaskStore is not loaded; await LarkSubstituteTaskStore.open()",
      );
  }
  private async load(): Promise<void> {
    if (await pathExists(this.filePath)) {
      await ensurePrivateFileAsync(this.filePath);
      const parsed = LarkSubstituteTaskStorePayloadSchema.parse(
        JSON.parse(await readFile(this.filePath, "utf8")) as unknown,
      );
      const now = new Date().toISOString();
      const tasks = parsed.tasks.map((saved) => {
        const rawMessage = saved.rawMessage
          ? preconvertPersonalMessageContent(saved.rawMessage, saved.content)
          : saved.rawMessage;
        const task = rawMessage === saved.rawMessage ? saved : { ...saved, rawMessage };
        if (task.status === "sending")
          return StoredTaskSchema.parse({
            ...task,
            status: "unknown",
            error: "发送期间服务退出，请在飞书核对结果。",
            updatedAt: now,
          });
        if (task.identityDelivery?.status === "sending") {
          return StoredTaskSchema.parse({
            ...task,
            identityDelivery: { ...task.identityDelivery, status: "unknown" },
            status: "failed",
            failureStage: "reply",
            error: "发送结果未知，禁止自动重发",
            updatedAt: now,
          });
        }
        if (
          task.status === "running" ||
          (task.status === "pending" &&
            !(
              task.source === "group_listener" &&
              task.scheduledAt &&
              !task.agentId &&
              parsed.deliveryAuthorities[task.id]?.chatType !== "p2p"
            ))
        ) {
          return StoredTaskSchema.parse({
            ...task,
            status: "failed",
            completedAt: now,
            error: LARK_DAEMON_RESTART_INTERRUPTED_ERROR,
            failureStage: "processing",
            updatedAt: now,
          });
        }
        return task;
      });
      const limited = limitStoredTasks(tasks);
      this.payload = { ...parsed, tasks: limited };
      if (
        limited.length !== parsed.tasks.length ||
        limited.some((task, index) => task !== parsed.tasks[index])
      ) {
        await this.persistTasks(limited);
      }
    }
    this.loaded = true;
  }

  private async persistTasks(tasks: LarkSubstituteTask[]): Promise<void> {
    const previousTasks = this.payload.tasks;
    const limited = limitStoredTasks(tasks);
    const deliveryAuthorities: LarkSubstituteTaskStorePayload["deliveryAuthorities"] = {};
    for (const task of limited) {
      const authority = this.payload.deliveryAuthorities[task.id];
      if (
        !("recordingOnly" in task && task.recordingOnly) &&
        authority?.messageId === task.messageId
      )
        deliveryAuthorities[task.id] = authority;
    }
    const payload: LarkSubstituteTaskStorePayload = {
      version: LARK_SUBSTITUTE_TASK_STORE_VERSION,
      tasks: limited,
      deliveryAuthorities,
    };
    await writePrivateFileAtomic(this.filePath, JSON.stringify(payload));
    this.payload = payload;
    this.loaded = true;
    this.notifyTaskChanges(previousTasks, payload.tasks);
  }

  private notifyTaskChanges(
    previousTasks: StoredLarkSubstituteTask[],
    nextTasks: StoredLarkSubstituteTask[],
  ): void {
    if (this.changeListeners.size === 0) return;
    const previousById = new Map(previousTasks.map((task) => [task.id, task]));
    const nextById = new Map(nextTasks.map((task) => [task.id, task]));
    for (const [taskId, previous] of previousById) {
      if (!nextById.has(taskId)) {
        this.emitTaskChange({ taskId, task: null });
      } else {
        const next = nextById.get(taskId)!;
        if (
          previous.status !== next.status ||
          Boolean(previous.hidden) !== Boolean(next.hidden) ||
          Boolean(previous.recordingOnly) !== Boolean(next.recordingOnly)
        ) {
          this.emitTaskChange({ taskId, task: next.hidden ? null : cloneTask(next) });
        }
      }
    }
    for (const [taskId, next] of nextById) {
      const previous = previousById.get(taskId);
      if (!previous) {
        this.emitTaskChange({ taskId, task: next.hidden ? null : cloneTask(next) });
      }
    }
  }

  private emitTaskChange(event: LarkTaskChangeEvent): void {
    for (const listener of this.changeListeners) {
      try {
        listener(event);
      } catch {
        // Listener failures must not break task persistence.
      }
    }
  }

  private failureContent(stage: LarkSubstituteTaskFailureStage): string {
    switch (stage) {
      case "listener":
        return "监听飞书消息";
      case "group_scan":
        return "扫描飞书群消息";
      case "private_scan":
        return "扫描授权用户的新增私聊消息";
      case "processing":
        return "处理替身回答任务";
      case "reply":
        return "发送替身回答";
    }
  }
}
