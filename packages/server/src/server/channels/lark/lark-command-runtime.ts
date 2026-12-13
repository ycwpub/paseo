import type {
  LarkCommandConfig,
  LarkCommandConfigCreateInput,
  LarkCommandConfigUpdateInput,
  LarkCommandExecution,
} from "@getpaseo/protocol/channel/lark/command-types";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { LarkCommandStore, type MutateLarkCommandExecutionsInput } from "./lark-command-store.js";
import { PromptAdmission } from "../../agent/prompt-admission.js";
import { LarkSubstituteBotLoopGuard } from "./lark-substitute-bot-loop-guard.js";

export interface LarkCommandRunInput {
  execution: LarkCommandExecution;
  event: NormalizedLarkMessageEvent;
  agentId: string | null;
  admission: PromptAdmission;
  onAgent: (agentId: string) => Promise<void>;
}
export interface LarkCommandRuntimeOptions {
  store: LarkCommandStore;
  validate: (config: LarkCommandConfigCreateInput) => Promise<void>;
  changed: (configs: LarkCommandConfig[]) => void;
  run: (input: LarkCommandRunInput) => Promise<{ agentId: string; text: string }>;
  cancel: (agentId: string) => Promise<void>;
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
}
function sessionKey(
  execution: LarkCommandExecution,
  chatType: NormalizedLarkMessageEvent["chatType"],
): string {
  const config = execution.configurationSnapshot;
  return JSON.stringify([
    config.botId,
    config.id,
    execution.chatId,
    chatType === "p2p" ? "private" : execution.rootId || execution.threadId || execution.messageId,
    config.updatedAt,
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
      this.sources.add(
        JSON.stringify([execution.configurationSnapshot.botId, execution.messageId]),
      );
      if (execution.status === "pending" || execution.status === "running")
        await this.store.updateExecution(
          execution.id,
          { status: "cancelled", error: "服务重启，执行已取消", completedAt: this.now() },
          this.now(),
        );
    }
  }
  private now() {
    return new Date().toISOString();
  }
  async create(input: LarkCommandConfigCreateInput) {
    input = structuredClone(input);
    await this.options.validate(input);
    const config = await this.store.create(input, this.now());
    this.options.changed(this.store.list());
    return config;
  }
  async update(id: string, input: LarkCommandConfigUpdateInput) {
    input = structuredClone(input);
    const current = this.store.get(id);
    if (!current || this.deleted.has(id)) return null;
    await this.options.validate({
      ...current,
      ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)),
    });
    if (this.deleted.has(id)) return null;
    const revision = new Date(
      Math.max(Date.now(), Date.parse(this.store.get(id)?.updatedAt ?? current.updatedAt) + 1),
    ).toISOString();
    const config = await this.store.update(id, input, revision);
    if (config) this.options.changed(this.store.list());
    return config;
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
    if (deleted) this.options.changed(this.store.list());
    return deleted;
  }
  async execute(config: LarkCommandConfig, event: NormalizedLarkMessageEvent): Promise<void> {
    config = structuredClone(config);
    event = structuredClone(event);
    if (this.stopped || this.deleted.has(config.id)) return;
    const source = JSON.stringify([config.botId, event.messageId]);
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
    const admission = new PromptAdmission(30 * 60 * 1000, "指令执行超时");
    const job: CommandJob = { execution, event, admission, agentId: null, done: Promise.resolve() };
    this.jobs.set(execution.id, job);
    job.done = (this.queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.process(job, key))
      .finally(() => {
        admission.dispose();
        this.jobs.delete(execution.id);
        if (this.queues.get(key) === job.done) this.queues.delete(key);
      });
    this.queues.set(key, job.done);
    void job.done.catch((error) => this.options.onError?.(error));
    await job.done;
  }
  private assertReplyAuthority(job: CommandJob) {
    const execution = this.store.getExecution(job.execution.id);
    if (
      this.stopped ||
      this.deleted.has(job.execution.configId) ||
      !this.store.get(job.execution.configId) ||
      !execution ||
      execution.status === "paused" ||
      execution.status === "cancelled"
    )
      job.admission.abort(new Error("指令执行已取消"));
    job.admission.assertActive();
  }
  private async process(job: CommandJob, key: string) {
    const { execution, event, admission } = job;
    if (this.store.getExecution(execution.id)?.status !== "pending") return;
    try {
      admission.assertActive();
      await this.store.updateExecution(
        execution.id,
        { status: "running", startedAt: this.now() },
        this.now(),
      );
      admission.assertActive();
      const claim = this.loopGuard.claimBotReply(event, Date.now(), {
        botId: JSON.stringify([execution.configurationSnapshot.botId, execution.configId]),
        claimId: execution.id,
      });
      if (!claim.allowed) throw new Error("指令话题对话已达到最大轮次");
      // Only the last successful turn can donate its session; cancelled/failed turns poison reuse.
      const previous = this.store
        .listExecutions()
        .filter(
          (entry) =>
            entry.id !== execution.id &&
            entry.startedAt &&
            sessionKey(entry, event.chatType) === key,
        )
        .sort((a, b) => b.startedAt!.localeCompare(a.startedAt!))[0];
      const agentId = previous?.status === "completed" ? previous.agentId : null;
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
      this.assertReplyAuthority(job);
      const replyMessageId = await this.options.reply(execution, event, result.text, admission);
      this.assertReplyAuthority(job);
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
      try {
        this.assertReplyAuthority(job);
        const replyMessageId = await this.options.reply(
          execution,
          event,
          `指令执行失败：${message}`,
          admission,
        );
        this.assertReplyAuthority(job);
        await this.store.updateExecution(execution.id, { replyMessageId }, this.now());
      } catch (cause) {
        if (!admission.signal.aborted) this.options.onError?.(cause);
      }
    }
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
    const jobs = [...this.jobs.values()];
    await this.cancelJobs(jobs.map((job) => job.execution.id));
    await Promise.all(jobs.map((job) => job.done));
    for (const execution of this.store.listExecutions())
      if (execution.status === "pending" || execution.status === "running")
        await this.store.updateExecution(
          execution.id,
          { status: "cancelled", completedAt: this.now() },
          this.now(),
        );
  }
}
