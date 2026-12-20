import type {
  LarkCommandConfig,
  LarkCommandConfigCreateInput,
  LarkCommandConfigUpdateInput,
  LarkCommandExecution,
} from "@getpaseo/protocol/channel/lark/command-types";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { LarkCommandStore, type MutateLarkCommandExecutionsInput } from "./lark-command-store.js";
import { PromptAdmission } from "../../agent/prompt-admission.js";
import type { LarkBashResult } from "./lark-group-processor-bash.js";
import { LarkSubstituteBotLoopGuard } from "./lark-substitute-bot-loop-guard.js";
import {
  COMMAND_EXECUTION_TIMEOUT_MS,
  COMMAND_RESTART_CANCELLED,
  COMMAND_RESTART_WAITING,
  commandRecoveryPending,
} from "./lark-command-recovery-state.js";
import {
  commandIdentity,
  commandIdentityKey,
  commandSourceKey,
  mergeLarkCommandConfigUpdate,
} from "./lark-command-config.js";
import {
  larkTaskIdentityKey,
  type LarkTaskIdentitySnapshot,
} from "@getpaseo/protocol/channel/lark/task-identity";

export interface LarkCommandRunInput {
  execution: LarkCommandExecution;
  event: NormalizedLarkMessageEvent;
  agentId: string | null;
  admission: PromptAdmission;
  onAgent: (agentId: string) => Promise<void>;
}
export interface LarkCommandRuntimeOptions {
  store: LarkCommandStore;
  resolveConfig?: (config: LarkCommandConfig) => Promise<LarkCommandConfig>;
  captureIdentity?: (
    config: LarkCommandConfig,
  ) => LarkTaskIdentitySnapshot | Promise<LarkTaskIdentitySnapshot>;
  verifyIdentity?: (
    execution: Pick<
      LarkCommandExecution,
      "identity" | "senderOpenId" | "chatId" | "messageId" | "configurationSnapshot"
    >,
  ) => void | Promise<void>;
  validate: (config: LarkCommandConfigCreateInput) => Promise<void>;
  changed: (configs: LarkCommandConfig[]) => void;
  run: (input: LarkCommandRunInput) => Promise<{ agentId: string; text: string }>;
  runBash?: (input: LarkCommandRunInput) => Promise<LarkBashResult>;
  cancel: (agentId: string) => Promise<void>;
  release?: (agentId: string, sourceMessageId: string) => Promise<void>;
  reply: (
    execution: LarkCommandExecution,
    event: NormalizedLarkMessageEvent,
    text: string,
    admission: PromptAdmission,
  ) => Promise<string | null>;
  onError?: (error: unknown) => void;
}
interface CommandJob {
  execution: LarkCommandExecution;
  event: NormalizedLarkMessageEvent;
  admission: PromptAdmission;
  agentId: string | null;
  done: Promise<void>;
  mutationCancelled?: boolean;
  recovered?: boolean;
}
function sessionKey(
  execution: LarkCommandExecution,
  chatType: NormalizedLarkMessageEvent["chatType"],
): string {
  const config = execution.configurationSnapshot;
  return JSON.stringify([
    commandIdentityKey(config),
    config.id,
    execution.chatId,
    execution.rootId || execution.threadId
      ? ["topic", execution.rootId || execution.threadId]
      : ["chat", chatType === "p2p" ? "private" : execution.messageId],
    // The identity hash covers reply defaults too; only a persisted edit changes this revision.
    config.updatedAt,
    execution.identity?.readAccountVersion ?? execution.identity?.readBotCredentialFingerprint,
    config.target,
    config.prompt,
  ]);
}
export class LarkCommandRuntime {
  readonly store: LarkCommandStore;
  private readonly jobs = new Map<string, CommandJob>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly sources = new Set<string>();
  private readonly deleted = new Set<string>();
  private readonly loopGuard = new LarkSubstituteBotLoopGuard();
  private stopped = false;
  constructor(private readonly options: LarkCommandRuntimeOptions) {
    this.store = options.store;
  }
  async initialize() {
    await this.store.initialize();
    for (const execution of this.store.listExecutions()) {
      this.sources.add(commandSourceKey(execution.configurationSnapshot, execution.messageId));
      if (execution.identityDelivery?.status === "sending")
        await this.store.updateExecution(
          execution.id,
          {
            identityDelivery: {
              ...execution.identityDelivery,
              status: "unknown",
              error: "发送期间服务退出，请核对结果；不会自动重发。",
            },
          },
          this.now(),
        );
      if (
        (execution.status === "running" || commandRecoveryPending(execution)) &&
        this.store.get(execution.configId) &&
        execution.agentId &&
        execution.identity &&
        !execution.identityDelivery &&
        !execution.replyMessageId
      )
        await this.store.updateExecution(
          execution.id,
          { status: "running", error: COMMAND_RESTART_WAITING, completedAt: null },
          this.now(),
        );
      else if (execution.status === "pending" || execution.status === "running")
        await this.store.updateExecution(
          execution.id,
          { status: "cancelled", error: COMMAND_RESTART_CANCELLED, completedAt: this.now() },
          this.now(),
        );
    }
  }
  private now() {
    return new Date().toISOString();
  }
  async listConfigs(): Promise<LarkCommandConfig[]> {
    return Promise.all(
      this.store.list().map(async (config) => {
        try {
          return await this.resolveConfig(config);
        } catch {
          return config;
        }
      }),
    );
  }
  private resolveConfig(config: LarkCommandConfig): Promise<LarkCommandConfig> {
    return this.options.resolveConfig?.(config) ?? Promise.resolve(config);
  }
  private async changed() {
    this.options.changed(await this.listConfigs());
  }
  private async verifyIdentity(
    execution: Pick<
      LarkCommandExecution,
      "identity" | "senderOpenId" | "chatId" | "messageId" | "configurationSnapshot"
    >,
  ) {
    const selected = commandIdentity(execution.configurationSnapshot);
    if (selected.type === "user") {
      const snapshot = execution.identity;
      if (
        !snapshot ||
        !this.options.verifyIdentity ||
        !snapshot.readUserId ||
        execution.senderOpenId !== snapshot.readUserId ||
        snapshot.replyUserId !== snapshot.readUserId ||
        !snapshot.readAccountVersion ||
        snapshot.replyAccountVersion !== snapshot.readAccountVersion ||
        !snapshot.readRegion ||
        snapshot.readRegion !== snapshot.replyRegion ||
        larkTaskIdentityKey(snapshot.read) !== larkTaskIdentityKey(selected) ||
        larkTaskIdentityKey(snapshot.reply) !== larkTaskIdentityKey(selected)
      )
        throw new Error("用户指令仅允许该登录账号本人发送");
    }
    await this.options.verifyIdentity?.(execution);
  }
  async create(input: LarkCommandConfigCreateInput) {
    input = structuredClone(input);
    await this.options.validate(input);
    const config = await this.store.create(input, this.now());
    await this.changed();
    return this.resolveConfig(config);
  }
  async update(id: string, input: LarkCommandConfigUpdateInput) {
    input = structuredClone(input);
    const current = this.store.get(id);
    if (!current || this.deleted.has(id)) return null;
    await this.options.validate(mergeLarkCommandConfigUpdate(current, input));
    if (this.deleted.has(id)) return null;
    const revision = new Date(
      Math.max(Date.now(), Date.parse(this.store.get(id)?.updatedAt ?? current.updatedAt) + 1),
    ).toISOString();
    const config = await this.store.update(id, input, revision);
    if (config) await this.changed();
    return config ? this.resolveConfig(config) : null;
  }
  async delete(id: string) {
    if (!this.store.get(id)) return false;
    this.deleted.add(id);
    const active = this.store
      .listExecutions({ configId: id })
      .filter(
        (entry) =>
          entry.status === "pending" || entry.status === "running" || this.jobs.has(entry.id),
      );
    const cancellation = this.cancelJobs(active.map((entry) => entry.id));
    for (const execution of active)
      await this.store.updateExecution(
        execution.id,
        { status: "cancelled", completedAt: this.now() },
        this.now(),
      );
    const deleted = await this.store.delete(id);
    await cancellation;
    if (deleted) await this.changed();
    return deleted;
  }
  async execute(config: LarkCommandConfig, event: NormalizedLarkMessageEvent): Promise<void> {
    event = structuredClone(event);
    if (this.stopped || this.deleted.has(config.id)) return;
    const current = this.store.get(config.id);
    if (!current?.enabled) return;
    let identity: LarkTaskIdentitySnapshot | undefined;
    try {
      config = structuredClone(await this.resolveConfig(current));
      identity = await this.options.captureIdentity?.(config);
      await this.verifyIdentity({
        identity,
        senderOpenId: event.openId,
        chatId: event.chatId,
        messageId: event.messageId,
        configurationSnapshot: config,
      });
    } catch {
      return;
    }
    const latest = this.store.get(config.id);
    if (
      this.stopped ||
      this.deleted.has(config.id) ||
      !latest?.enabled ||
      latest.updatedAt !== current.updatedAt
    )
      return;
    const source = commandSourceKey(config, event.messageId);
    if (this.sources.has(source)) return;
    this.sources.add(source);
    const execution = await this.store.admitExecution(
      {
        configId: config.id,
        messageId: event.messageId,
        request: event.text,
        attachments: (event.resources ?? []).map((resource) =>
          resource.type === "image"
            ? { type: "image", imageKey: resource.key, name: resource.name }
            : {
                type: resource.type === "video" ? "media" : "file",
                fileKey: resource.key,
                name: resource.name,
              },
        ),
        chatId: event.chatId,
        chatName: event.topicName || null,
        rootId: event.rootMessageId,
        threadId: event.threadId,
        senderOpenId: event.openId,
        senderName: event.displayName || null,
        identity,
      },
      this.now(),
      config,
    );
    if (!execution) return;
    if (this.deleted.has(config.id) || this.stopped) {
      await this.store.updateExecution(
        execution.id,
        { status: "cancelled", completedAt: this.now() },
        this.now(),
      );
      return;
    }
    const key = sessionKey(execution, event.chatType);
    const admission = new PromptAdmission(COMMAND_EXECUTION_TIMEOUT_MS, "指令执行超时");
    const job: CommandJob = { execution, event, admission, agentId: null, done: Promise.resolve() };
    this.jobs.set(execution.id, job);
    job.done = (this.queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.process(job, key))
      .finally(async () => {
        try {
          if (job.agentId) await this.options.release?.(job.agentId, event.messageId);
        } finally {
          admission.dispose();
          this.jobs.delete(execution.id);
          if (this.queues.get(key) === job.done) this.queues.delete(key);
        }
      });
    this.queues.set(key, job.done);
    void job.done.catch((error) => this.options.onError?.(error));
    await job.done;
  }
  private async assertReplyAuthority(job: CommandJob) {
    const execution = this.store.getExecution(job.execution.id);
    if (
      this.stopped ||
      this.deleted.has(job.execution.configId) ||
      !this.store.get(job.execution.configId) ||
      !execution ||
      execution.status === "paused" ||
      (execution.status === "cancelled" && !(job.recovered && commandRecoveryPending(execution)))
    )
      job.admission.abort(new Error("指令执行已取消"));
    job.admission.assertActive();
    try {
      await this.verifyIdentity(job.execution);
    } catch (error) {
      job.admission.abort(error);
    }
    job.admission.assertActive();
  }
  private recoveredEvent(execution: LarkCommandExecution): NormalizedLarkMessageEvent {
    return {
      eventId: execution.messageId,
      messageId: execution.messageId,
      chatId: execution.chatId,
      chatType: execution.rootId || execution.threadId ? "group" : "p2p",
      rootMessageId: execution.rootId,
      threadId: execution.threadId,
      openId: execution.senderOpenId,
      unionId: null,
      displayName: execution.senderName ?? "",
      topicName: execution.chatName ?? "",
      text: execution.request,
      createTime: Date.parse(execution.createdAt),
    };
  }
  async expireRecoveredExecution(executionId: string, reason: string): Promise<void> {
    const execution = this.store.getExecution(executionId);
    if (
      this.stopped ||
      this.jobs.has(executionId) ||
      !execution ||
      !commandRecoveryPending(execution)
    )
      return;
    const event = this.recoveredEvent(execution);
    const admission = new PromptAdmission(60_000, "续跑超时回传结果超时");
    const job: CommandJob = {
      execution,
      event,
      admission,
      agentId: execution.agentId,
      recovered: true,
      done: Promise.resolve(),
    };
    this.jobs.set(executionId, job);
    job.done = Promise.resolve()
      .then(async () => {
        try {
          await this.assertReplyAuthority(job);
          const current = this.store.getExecution(executionId);
          if (!current || !commandRecoveryPending(current)) return;
          await this.store.updateExecution(
            executionId,
            { status: "failed", error: reason, completedAt: this.now() },
            this.now(),
          );
          const delivery = this.store.getExecution(executionId)?.identityDelivery;
          if (delivery && ["sending", "unknown", "sent"].includes(delivery.status)) return;
          await this.assertReplyAuthority(job);
          const replyMessageId = await admission.wait(
            this.options.reply(execution, event, `指令执行失败：${reason}`, admission),
          );
          await this.assertReplyAuthority(job);
          if (replyMessageId)
            await this.store.updateExecution(executionId, { replyMessageId }, this.now());
        } catch (error) {
          if (!admission.signal.aborted) this.options.onError?.(error);
        }
        return undefined;
      })
      .finally(() => {
        admission.dispose();
        this.jobs.delete(executionId);
      });
    await job.done;
  }
  async recoverExecution(
    executionId: string,
    resolveAnswer: (
      execution: LarkCommandExecution,
    ) => Promise<{ agentId: string; text: string } | null>,
  ): Promise<void> {
    const execution = this.store.getExecution(executionId);
    if (
      this.stopped ||
      this.jobs.has(executionId) ||
      !execution ||
      !commandRecoveryPending(execution)
    )
      return;
    const event = this.recoveredEvent(execution);
    const admission = new PromptAdmission(60_000, "续跑结果回传超时");
    const job: CommandJob = {
      execution,
      event,
      admission,
      agentId: execution.agentId,
      recovered: true,
      done: Promise.resolve(),
    };
    this.jobs.set(executionId, job);
    job.done = Promise.resolve()
      .then(async () => {
        try {
          // Resolve only the existing turn's answer; recovery must never run a new model request.
          const result = await admission.wait(resolveAnswer(execution));
          if (!result || result.agentId !== execution.agentId || !result.text.trim()) return;
          await this.assertReplyAuthority(job);
          const current = this.store.getExecution(executionId);
          if (!current || !commandRecoveryPending(current)) return;
          await this.store.updateExecution(
            executionId,
            {
              status: "running",
              result: result.text,
              error: null,
              completedAt: null,
            },
            this.now(),
          );
          await this.assertReplyAuthority(job);
          const replyMessageId = await admission.wait(
            this.options.reply(execution, event, result.text, admission),
          );
          await this.assertReplyAuthority(job);
          if (!replyMessageId) throw new Error("指令结果发送失败");
          await this.store.updateExecution(
            executionId,
            {
              status: "completed",
              result: result.text,
              replyMessageId,
              error: null,
              completedAt: this.now(),
            },
            this.now(),
          );
        } catch (error) {
          if (!admission.signal.aborted) {
            const current = this.store.getExecution(executionId);
            if (current?.status === "running" && current.error === null)
              await this.store.updateExecution(
                executionId,
                {
                  status: "failed",
                  error: error instanceof Error ? error.message : String(error),
                  completedAt: this.now(),
                },
                this.now(),
              );
            this.options.onError?.(error);
          }
        }
        return undefined;
      })
      .finally(() => {
        admission.dispose();
        this.jobs.delete(executionId);
      });
    await job.done;
  }
  private previousAgentId(
    execution: LarkCommandExecution,
    event: NormalizedLarkMessageEvent,
    key: string,
  ): string | null {
    // Only the last successful turn can donate its session; cancelled/failed turns poison reuse.
    const executions = this.store.listExecutions();
    const previous = executions
      .filter(
        (entry) =>
          entry.id !== execution.id && entry.startedAt && sessionKey(entry, event.chatType) === key,
      )
      .sort((a, b) => b.startedAt!.localeCompare(a.startedAt!))[0];
    if (previous?.status !== "completed" || !previous.agentId) return null;
    // Older private-chat sessions may already contain turns from several real topics.
    if (
      executions.some(
        (entry) =>
          entry.agentId === previous.agentId &&
          entry.startedAt &&
          sessionKey(entry, event.chatType) !== key,
      )
    )
      return null;
    return previous.agentId;
  }
  private async process(job: CommandJob, key: string) {
    const { execution, event, admission } = job;
    if (this.store.getExecution(execution.id)?.status !== "pending") return;
    try {
      admission.assertActive();
      await this.assertReplyAuthority(job);
      await this.store.updateExecution(
        execution.id,
        { status: "running", startedAt: this.now() },
        this.now(),
      );
      admission.assertActive();
      if (execution.configurationSnapshot.processingType === "bash") {
        await this.processBash(job);
        return;
      }
      const claim = this.loopGuard.claimBotReply(event, Date.now(), {
        botId: JSON.stringify([
          commandIdentityKey(execution.configurationSnapshot),
          execution.configId,
        ]),
        claimId: execution.id,
      });
      if (!claim.allowed) throw new Error("指令话题对话已达到最大轮次");
      const agentId = this.previousAgentId(execution, event, key);
      const result = await admission.wait(
        this.options.run({
          execution,
          event,
          agentId,
          admission,
          onAgent: async (id) => {
            job.agentId = id;
            if (admission.signal.aborted) {
              await this.options.cancel(id);
              admission.assertActive();
            }
            await this.store.updateExecution(execution.id, { agentId: id }, this.now());
            admission.assertActive();
          },
        }),
      );
      admission.assertActive();
      await this.store.updateExecution(
        execution.id,
        { agentId: result.agentId, result: result.text },
        this.now(),
      );
      await this.assertReplyAuthority(job);
      const replyMessageId = await admission.wait(
        this.options.reply(execution, event, result.text, admission),
      );
      await this.assertReplyAuthority(job);
      if (!replyMessageId) throw new Error("指令结果发送失败");
      await this.store.updateExecution(
        execution.id,
        {
          status: "completed",
          agentId: result.agentId,
          result: result.text,
          replyMessageId,
          completedAt: this.now(),
        },
        this.now(),
      );
    } catch (error) {
      if (admission.signal.aborted) {
        if (
          !job.mutationCancelled &&
          ["pending", "running"].includes(this.store.getExecution(execution.id)?.status ?? "")
        )
          await this.store.updateExecution(
            execution.id,
            {
              status: "cancelled",
              error: String(admission.signal.reason),
              completedAt: this.now(),
            },
            this.now(),
          );
        if (job.agentId)
          await this.options.cancel(job.agentId).catch((cause) => this.options.onError?.(cause));
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      await this.store.updateExecution(
        execution.id,
        { status: "failed", error: message, completedAt: this.now() },
        this.now(),
      );
      await this.replyFailure(job, message);
    }
  }
  private async replyFailure(job: CommandJob, message: string) {
    const { execution, event, admission } = job;
    if (execution.configurationSnapshot.processingType === "bash") return;
    try {
      const delivery = this.store.getExecution(execution.id)?.identityDelivery;
      if (delivery && ["sending", "unknown", "sent"].includes(delivery.status)) return;
      await this.assertReplyAuthority(job);
      const replyMessageId = await this.options.reply(
        execution,
        event,
        `指令执行失败：${message}`,
        admission,
      );
      await this.assertReplyAuthority(job);
      await this.store.updateExecution(execution.id, { replyMessageId }, this.now());
    } catch (cause) {
      if (!admission.signal.aborted) this.options.onError?.(cause);
    }
  }
  private async processBash({ execution, event, admission }: CommandJob) {
    if (!this.options.runBash) throw new Error("当前主机不支持 Bash 指令任务，请升级宿主");
    // Await cleanup too: pausing/stopping must reap the owned process tree before returning.
    const result = await this.options.runBash({
      execution,
      event,
      agentId: null,
      admission,
      onAgent: async () => {},
    });
    admission.assertActive();
    await this.store.updateExecution(
      execution.id,
      {
        status: result.error || result.exitCode !== 0 ? "failed" : "completed",
        bashResult: { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode },
        error: result.error,
        completedAt: this.now(),
      },
      this.now(),
    );
  }
  private async cancelJobs(ids: string[]) {
    const jobs = ids.flatMap((id) => (this.jobs.get(id) ? [this.jobs.get(id)!] : []));
    for (const job of jobs) {
      job.mutationCancelled = true;
      job.admission.abort(new Error("指令执行已取消"));
    }
    await Promise.all(
      jobs.map(async (job) => {
        if (job.agentId)
          await this.options.cancel(job.agentId).catch((error) => this.options.onError?.(error));
      }),
    );
  }
  async mutateExecutions(operation: "pause" | "delete", input: MutateLarkCommandExecutionsInput) {
    input = structuredClone(input);
    const selected = this.store
      .listExecutions({ configId: input.configId })
      .filter(
        (entry) =>
          input.executionIds.includes(entry.id) &&
          (operation === "delete" ||
            entry.status === "running" ||
            entry.status === "pending" ||
            this.jobs.has(entry.id)),
      );
    const cancellation = this.cancelJobs(selected.map((entry) => entry.id));
    const ids =
      operation === "pause"
        ? await this.store.pauseExecutions(
            input,
            this.now(),
            selected.map((entry) => entry.id),
          )
        : await this.store.deleteExecutions(input);
    await cancellation;
    return ids;
  }
  async stop() {
    this.stopped = true;
    const interrupted = this.store
      .listExecutions()
      .filter(
        (execution) =>
          execution.status === "pending" ||
          execution.status === "running" ||
          (this.jobs.has(execution.id) && commandRecoveryPending(execution)),
      );
    const jobs = [...this.jobs.values()];
    await this.cancelJobs(jobs.map((job) => job.execution.id));
    await Promise.all(jobs.map((job) => job.done));
    for (const execution of interrupted) {
      const current = this.store.getExecution(execution.id);
      if (
        current &&
        this.store.get(current.configId) &&
        !this.deleted.has(current.configId) &&
        ["pending", "running", "cancelled"].includes(current.status)
      )
        await this.store.updateExecution(
          execution.id,
          { status: "cancelled", error: COMMAND_RESTART_CANCELLED, completedAt: this.now() },
          this.now(),
        );
    }
  }
}
