import { StoreOperations, pathExists } from "../async-storage.js";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  LarkGroupMessageProcessorTaskSchema,
  type LarkGroupMessageProcessorTask,
  type LarkGroupMessageProcessorTaskFailureStage,
  type LarkGroupMessageProcessorTaskSource,
  type LarkGroupMessageProcessorTaskStatus,
} from "@getpaseo/protocol/messages";

import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";
import type { LarkBashResult } from "./lark-group-processor-bash.js";
import type { LarkTaskIdentityDelivery } from "@getpaseo/protocol/channel/lark/task-identity";
import { preconvertPersonalMessageContent } from "./user-session/protocol/proto.js";
import { LARK_DAEMON_RESTART_INTERRUPTED_ERROR } from "./lark-task-restart-recovery.js";

const STORE_VERSION = 1;
const MAX_STORED_TASKS = 2_000;
const MAX_RECORDING_ONLY_TASKS = 200;
const StoredTaskSchema = LarkGroupMessageProcessorTaskSchema.extend({
  recordingOnly: z.boolean().optional(),
  hidden: z.boolean().optional(),
});
const PayloadSchema = z.object({
  version: z.literal(STORE_VERSION),
  tasks: z.array(StoredTaskSchema),
});
type Payload = z.infer<typeof PayloadSchema>;
type StoredLarkGroupProcessorTask = Payload["tasks"][number];

export interface EnqueueLarkGroupMessageProcessorTaskInput {
  identity?: LarkGroupMessageProcessorTask["identity"];
  configurationSnapshot?: LarkGroupMessageProcessorTask["configurationSnapshot"];
  processingType?: "ai" | "bash";
  processorId: string;
  processorName: string;
  botId: string;
  botAppId?: string;
  source: LarkGroupMessageProcessorTaskSource;
  chatId: string;
  chatName: string | null;
  messageId: string;
  senderOpenId: string | null;
  senderName: string | null;
  senderKind: "human" | "bot" | "app" | null;
  senderAppId: string | null;
  senderUnionId: string | null;
  content: string;
  rawMessage?: LarkGroupMessageProcessorTask["rawMessage"];
  scheduledAt: string | null;
}

export interface RecordLarkGroupMessageProcessorTaskFailureInput {
  processorId: string;
  processorName: string;
  botId: string;
  source: LarkGroupMessageProcessorTaskSource;
  stage: LarkGroupMessageProcessorTaskFailureStage;
  chatId?: string | null;
  chatName?: string | null;
  messageId?: string | null;
  senderOpenId?: string | null;
  senderName?: string | null;
  content?: string | null;
  rawMessage?: LarkGroupMessageProcessorTask["rawMessage"];
  error: string;
}

function cloneTask(task: LarkGroupMessageProcessorTask): LarkGroupMessageProcessorTask {
  return structuredClone(task);
}

function limitStoredTasks(
  tasks: readonly StoredLarkGroupProcessorTask[],
): StoredLarkGroupProcessorTask[] {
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

export interface LarkGroupMessageProcessorTaskChangeEvent {
  taskId: string;
  task: LarkGroupMessageProcessorTask | null;
}

export class LarkGroupMessageProcessorTaskStore {
  private readonly changeListeners = new Set<
    (event: LarkGroupMessageProcessorTaskChangeEvent) => void
  >();

  onTaskChanged(listener: (event: LarkGroupMessageProcessorTaskChangeEvent) => void): () => void {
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
  static async open(paseoHome: string): Promise<LarkGroupMessageProcessorTaskStore> {
    const store = new LarkGroupMessageProcessorTaskStore(paseoHome);
    await store.initialize();
    return store;
  }

  private readonly filePath: string;
  private loaded = false;
  private payload: Payload = { version: STORE_VERSION, tasks: [] };

  constructor(
    paseoHome: string,
    private readonly writeFile: (
      filePath: string,
      content: string,
    ) => Promise<void> = writePrivateFileAtomic,
  ) {
    this.filePath = path.join(paseoHome, "channels", "lark-group-processor-tasks.json");
  }

  list(processorId?: string): LarkGroupMessageProcessorTask[] {
    this.ensureLoaded();
    return this.payload.tasks
      .filter((task) => !task.hidden && (!processorId || task.processorId === processorId))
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
  ): Array<
    Pick<LarkGroupMessageProcessorTask, "agentId" | "processorId" | "status" | "updatedAt">
  > {
    this.ensureLoaded();
    return this.payload.tasks
      .filter((task) => !task.hidden && task.agentId === targetAgentId)
      .map(({ agentId, processorId, status, updatedAt }) => ({
        agentId,
        processorId,
        status,
        updatedAt,
      }))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  get(taskId: string): LarkGroupMessageProcessorTask | null {
    this.ensureLoaded();
    const task = this.payload.tasks.find((entry) => entry.id === taskId);
    return task ? cloneTask(task) : null;
  }

  hasMessage(processorId: string, messageId: string): boolean {
    this.ensureLoaded();
    return this.payload.tasks.some(
      (task) =>
        task.processorId === processorId && task.messageId === messageId && !task.recordingOnly,
    );
  }

  isRecordingOnly(taskId: string): boolean {
    this.ensureLoaded();
    return this.payload.tasks.some((task) => task.id === taskId && task.recordingOnly);
  }

  async enqueue(
    input: EnqueueLarkGroupMessageProcessorTaskInput,
    now: string,
    skipReason?: string,
  ): Promise<LarkGroupMessageProcessorTask> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const existing = this.payload.tasks.find(
        (task) => task.processorId === input.processorId && task.messageId === input.messageId,
      );
      if (existing && (skipReason || !existing.recordingOnly)) return cloneTask(existing);
      const task = StoredTaskSchema.parse({
        ...input,
        rawMessage: structuredClone(input.rawMessage),
        id: existing?.id ?? randomUUID(),
        status: skipReason ? "skipped" : "pending",
        recordingOnly: skipReason ? true : undefined,
        startedAt: null,
        completedAt: skipReason ? now : null,
        agentId: null,
        error: skipReason ?? null,
        failureStage: null,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      await this.persist([...this.payload.tasks.filter((entry) => entry.id !== task.id), task]);
      return cloneTask(task);
    });
  }

  async markRunning(
    taskId: string,
    now: string,
    processingType?: "ai" | "bash",
    isCurrent: () => boolean = () => true,
  ): Promise<LarkGroupMessageProcessorTask | null> {
    return await this.operations.run(async () => {
      if (this.get(taskId)?.status !== "pending" || !isCurrent()) return null;
      return await this.update(taskId, {
        status: "running",
        startedAt: now,
        completedAt: null,
        error: null,
        failureStage: null,
        updatedAt: now,
        ...(processingType ? { processingType, bashResult: undefined } : {}),
      });
    });
  }

  async beginIdentityDelivery(taskId: string, delivery: LarkTaskIdentityDelivery) {
    return this.operations.run(async () => {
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

  /** 话题内 `/ai` 续聊开启新一轮投递，仅允许覆盖 absent 或已终态的投递槽。 */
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

  async completeBash(
    taskId: string,
    result: LarkBashResult,
    now: string,
    isCurrent: () => boolean,
    failureStage: LarkGroupMessageProcessorTaskFailureStage = "processing",
  ): Promise<LarkGroupMessageProcessorTask | null> {
    return await this.operations.run(async () => {
      if (this.get(taskId)?.status !== "running" || !isCurrent()) return null;
      const failed = result.error !== null || result.exitCode !== 0;
      return await this.update(taskId, {
        status: failed ? "failed" : "completed",
        processingType: "bash",
        bashResult: { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode },
        completedAt: now,
        error:
          result.error ?? (failed ? `Bash 执行失败（退出码 ${result.exitCode ?? "无"}）` : null),
        failureStage: failed ? failureStage : null,
        updatedAt: now,
      });
    });
  }

  async attachAgent(
    taskId: string,
    agentId: string,
    now: string,
    isCurrent: () => boolean = () => true,
  ): Promise<LarkGroupMessageProcessorTask | null> {
    return await this.operations.run(async () => {
      if (!isCurrent()) return null;
      return await this.update(taskId, { agentId, updatedAt: now });
    });
  }

  async markCompleted(
    taskId: string,
    status: Extract<LarkGroupMessageProcessorTaskStatus, "completed" | "skipped" | "failed">,
    now: string,
    error: string | null = null,
    failureStage: LarkGroupMessageProcessorTaskFailureStage | null = null,
    isCurrent: () => boolean = () => true,
  ): Promise<LarkGroupMessageProcessorTask | null> {
    return await this.operations.run(async () => {
      if (!isCurrent()) return null;
      return await this.update(taskId, {
        status,
        completedAt: now,
        error,
        failureStage: status === "failed" ? (failureStage ?? "processing") : null,
        updatedAt: now,
      });
    });
  }

  async markRejected(
    taskId: string,
    now: string,
    reason: string,
    retain: boolean,
    isCurrent: () => boolean = () => true,
  ): Promise<void> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      if (!isCurrent()) return;
      await this.persist(
        this.payload.tasks.map((task) =>
          task.id === taskId
            ? StoredTaskSchema.parse({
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
              })
            : task,
        ),
      );
    });
  }

  async recordOperationalFailure(
    input: RecordLarkGroupMessageProcessorTaskFailureInput,
    now: string,
  ): Promise<LarkGroupMessageProcessorTask> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const chatId = input.chatId?.trim() || `${input.source}:${input.processorId}`;
      const messageId =
        input.messageId?.trim() || `${input.source}-failure:${input.stage}:${chatId}`;
      const existing = this.payload.tasks.find(
        (task) =>
          task.processorId === input.processorId &&
          task.messageId === messageId &&
          (task.status === "failed" || Boolean(input.messageId)),
      );
      if (existing) {
        const updated = await this.update(existing.id, {
          processorName: input.processorName,
          botId: input.botId,
          source: input.source,
          chatId,
          chatName: input.chatName ?? existing.chatName,
          senderOpenId: input.senderOpenId ?? existing.senderOpenId,
          senderName: input.senderName ?? existing.senderName,
          content: input.content?.trim() || existing.content,
          rawMessage:
            input.rawMessage === undefined
              ? existing.rawMessage
              : structuredClone(input.rawMessage),
          status: "failed",
          scheduledAt: null,
          completedAt: now,
          error: input.error,
          failureStage: input.stage,
          updatedAt: now,
        });
        if (!updated) throw new Error(`无法更新群消息处理器失败任务 ${existing.id}`);
        return updated;
      }
      const task = LarkGroupMessageProcessorTaskSchema.parse({
        id: randomUUID(),
        processorId: input.processorId,
        processorName: input.processorName,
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
      await this.persist([...this.payload.tasks, task]);
      return cloneTask(task);
    });
  }

  async pause(
    taskIds: readonly string[],
    now: string,
    cancelledBashTaskIds: readonly string[] = [],
  ): Promise<string[]> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const requested = new Set(taskIds);
      const cancelledBash = new Set(cancelledBashTaskIds);
      const pausedTaskIds: string[] = [];
      const tasks = this.payload.tasks.map((task) => {
        // Execution ownership can outlive completion while its Agent is archived.
        if (!["pending", "running"].includes(task.status)) return task;
        if (
          !requested.has(task.id) ||
          (task.status !== "pending" &&
            !(
              task.processingType === "bash" &&
              (task.status === "running" || cancelledBash.has(task.id))
            ))
        )
          return task;
        pausedTaskIds.push(task.id);
        return LarkGroupMessageProcessorTaskSchema.parse({
          ...task,
          status: "paused",
          scheduledAt: null,
          completedAt: null,
          error: null,
          failureStage: null,
          updatedAt: now,
        });
      });
      if (pausedTaskIds.length > 0) await this.persist(tasks);
      return pausedTaskIds;
    });
  }

  async pausePendingForProcessor(processorId: string, now: string): Promise<string[]> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      return await this.pause(
        this.payload.tasks
          .filter((task) => task.processorId === processorId && task.status === "pending")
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
          !requested.has(task.id) ||
          !["failed", "paused"].includes(task.status) ||
          task.identityDelivery
        )
          return task;
        retriedTaskIds.push(task.id);
        return LarkGroupMessageProcessorTaskSchema.parse({
          ...task,
          status: "pending",
          scheduledAt: null,
          startedAt: null,
          completedAt: null,
          agentId: null,
          error: null,
          failureStage: null,
          bashResult: undefined,
          updatedAt: now,
        });
      });
      if (retriedTaskIds.length > 0) await this.persist(tasks);
      return retriedTaskIds;
    });
  }

  async deleteMany(taskIds: readonly string[]): Promise<string[]> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      const requested = new Set(taskIds);
      const deletedTaskIds = this.payload.tasks
        .filter((task) => requested.has(task.id))
        .map((task) => task.id);
      if (deletedTaskIds.length > 0) {
        await this.persist(this.payload.tasks.filter((task) => !requested.has(task.id)));
      }
      return deletedTaskIds;
    });
  }

  private async update(
    taskId: string,
    patch: Partial<LarkGroupMessageProcessorTask>,
  ): Promise<LarkGroupMessageProcessorTask | null> {
    this.ensureLoaded();
    const index = this.payload.tasks.findIndex((task) => task.id === taskId);
    if (index < 0) return null;
    const updated = StoredTaskSchema.parse({
      ...this.payload.tasks[index],
      ...patch,
    });
    const tasks = [...this.payload.tasks];
    tasks[index] = updated;
    await this.persist(tasks);
    return cloneTask(updated);
  }

  private ensureLoaded(): void {
    this.operations.assertAvailable();
    if (!this.loaded)
      throw new Error(
        "LarkGroupMessageProcessorTaskStore is not loaded; await LarkGroupMessageProcessorTaskStore.open()",
      );
  }
  private async load(): Promise<void> {
    if (await pathExists(this.filePath)) {
      await ensurePrivateFileAsync(this.filePath);
      const parsed = PayloadSchema.parse(
        JSON.parse(await readFile(this.filePath, "utf8")) as unknown,
      );
      const now = new Date().toISOString();
      const tasks = parsed.tasks.map((saved) => {
        const rawMessage = saved.rawMessage
          ? preconvertPersonalMessageContent(saved.rawMessage, saved.content)
          : saved.rawMessage;
        const task = rawMessage === saved.rawMessage ? saved : { ...saved, rawMessage };
        if (task.identityDelivery?.status === "sending") {
          return LarkGroupMessageProcessorTaskSchema.parse({
            ...task,
            identityDelivery: { ...task.identityDelivery, status: "unknown" },
            status: "failed",
            failureStage: "reply",
            error: "发送结果未知，禁止自动重发",
            updatedAt: now,
          });
        }
        if (task.status === "pending" || task.status === "running") {
          return LarkGroupMessageProcessorTaskSchema.parse({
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
      this.payload = { version: STORE_VERSION, tasks: limited };
      if (
        limited.length !== parsed.tasks.length ||
        limited.some((task, index) => task !== parsed.tasks[index])
      )
        await this.persist(limited);
    }
    this.loaded = true;
  }

  private async persist(tasks: LarkGroupMessageProcessorTask[]): Promise<void> {
    const previousTasks = this.payload.tasks;
    const limited = limitStoredTasks(tasks);
    const payload: Payload = { version: STORE_VERSION, tasks: limited };
    await this.writeFile(this.filePath, JSON.stringify(payload));
    this.payload = payload;
    this.loaded = true;
    this.notifyTaskChanges(previousTasks, payload.tasks);
  }

  private notifyTaskChanges(
    previousTasks: StoredLarkGroupProcessorTask[],
    nextTasks: StoredLarkGroupProcessorTask[],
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

  private emitTaskChange(event: LarkGroupMessageProcessorTaskChangeEvent): void {
    for (const listener of this.changeListeners) {
      try {
        listener(event);
      } catch {
        // Listener failures must not break task persistence.
      }
    }
  }

  private failureContent(stage: LarkGroupMessageProcessorTaskFailureStage): string {
    switch (stage) {
      case "listener":
        return "监听飞书群消息";
      case "scan":
        return "扫描飞书群消息";
      case "context":
        return "读取群消息上下文";
      case "processing":
        return "处理群消息任务";
      case "reply":
        return "发送群消息回复";
    }
  }
}
