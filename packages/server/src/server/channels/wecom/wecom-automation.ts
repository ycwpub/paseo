import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type {
  WecomApplicationOptions,
  WecomAutomationTask,
  WecomAutomationLog,
} from "@getpaseo/protocol/messages";
import type { WecomChannelStore } from "./wecom-channel-store.js";
import type { WecomExecutionPort } from "./wecom-execution-port.js";
import type { WecomCardEvent, WecomMessage } from "./wecom-messages.js";
import type { WecomTransport } from "./wecom-transport.js";
import { WecomRuntime } from "./wecom-runtime.js";
import { matchesWecomTask } from "./wecom-automation-rules.js";
import { WecomManagementStore } from "./wecom-management-store.js";
import { wecomAutomationError, WecomTaskPermissionError } from "./wecom-automation-errors.js";

interface TaskCandidate {
  task: WecomAutomationTask;
  revision: string | undefined;
}

export function wecomTaskExecution(
  task: WecomAutomationTask,
  store: WecomChannelStore,
): WecomApplicationOptions {
  const bot: WecomApplicationOptions = store.getConfig() ?? {};
  const provider = task.provider?.trim();
  const modeId = task.modeId?.trim();
  // Modes are provider-specific; even another provider's default has no comparable ceiling.
  if ((provider && provider !== bot.provider?.trim()) || (modeId && modeId !== bot.modeId?.trim()))
    throw new WecomTaskPermissionError();
  return {
    ...bot,
    name: task.name,
    ...Object.fromEntries(
      ["projectId", "provider", "model", "modeId", "thinkingOptionId"].flatMap((field) => {
        const value = task[field as keyof WecomAutomationTask];
        return typeof value === "string" && value.trim() ? [[field, value]] : [];
      }),
    ),
    ...(task.projectId?.trim() ? { cwd: undefined } : {}),
  };
}
/** Only real callbacks enter this router. Rules never grant access above the bot allowlist. */
export class WecomAutomation {
  private readonly runtimes = new Map<string, WecomRuntime>();
  private readonly lanes = new Map<string, { taskId?: string; abort: AbortController }>();
  private readonly queues = new Map<string, Promise<boolean>>();
  private readonly active = new Set<Promise<boolean>>();
  private readonly transports = new WeakMap<WecomTransport, () => boolean>();
  private stopped = false;
  constructor(
    private readonly options: {
      home: string;
      state: WecomManagementStore;
      execution: WecomExecutionPort;
      changed?: () => void;
    },
  ) {}
  private current(task: WecomAutomationTask, revision: string | undefined): boolean {
    return (
      !this.stopped &&
      revision !== undefined &&
      this.options.state.state.revisions[task.id] === revision &&
      this.options.state.state.tasks.some(
        (row) => row.id === task.id && row.botKey === task.botKey && row.enabled,
      )
    );
  }
  private async update(
    log: WecomAutomationLog,
    status: WecomAutomationLog["status"],
    error: string | null = null,
  ): Promise<void> {
    log.status = status;
    log.error = error;
    log.updatedAt = Date.now();
    await this.options.state.save();
    this.options.changed?.();
  }
  message(
    botKey: string,
    store: WecomChannelStore,
    message: WecomMessage,
    transport: WecomTransport,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    if (this.stopped) return Promise.resolve(true);
    const tasks = this.options.state.state.tasks
      .filter(
        (task) =>
          task.botKey === botKey &&
          task.kind === (message.chatType === "single" ? "proxy" : "group"),
      )
      .map((task) => ({
        task: structuredClone(task),
        revision: this.options.state.state.revisions[task.id],
      }));
    if (!tasks.length) return Promise.resolve(false);
    this.transports.set(transport, isCurrent);
    const laneKey = JSON.stringify([botKey, message.chatType, message.conversationId]);
    const previous = this.queues.get(laneKey);
    if (!previous && this.queues.size >= 100)
      return Promise.reject(new Error("wecom_conversation_limit"));
    const work = (previous ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.handle(botKey, store, message, transport, isCurrent, tasks));
    this.queues.set(laneKey, work);
    this.active.add(work);
    void work
      .finally(() => {
        this.active.delete(work);
        if (this.queues.get(laneKey) === work) this.queues.delete(laneKey);
      })
      .catch(() => {});
    return work;
  }
  private async handle(
    botKey: string,
    store: WecomChannelStore,
    message: WecomMessage,
    transport: WecomTransport,
    isCurrent: () => boolean,
    tasks: TaskCandidate[],
  ): Promise<boolean> {
    if (!this.authorized(store, message, transport, isCurrent)) return true;
    const laneKey = JSON.stringify([botKey, message.chatType, message.conversationId]);
    const lane = { abort: new AbortController(), taskId: undefined as string | undefined };
    this.lanes.set(laneKey, lane);
    try {
      for (const { task: candidate, revision } of tasks) {
        if (lane.abort.signal.aborted || this.stopped) break;
        const task =
          this.options.state.state.tasks.find((row) => row.id === candidate.id) ?? candidate;
        const id = createHash("sha256")
          .update(JSON.stringify([botKey, task.id, message.messageId]))
          .digest("hex");
        if (this.options.state.state.logs.some((log) => log.id === id)) continue;
        const log: WecomAutomationLog = {
          id,
          taskId: task.id,
          botKey,
          messageId: message.messageId,
          conversationId: message.conversationId,
          chatType: message.chatType,
          text: message.text,
          userId: message.userId,
          agentId: null,
          status: "running",
          error: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        this.options.state.state.logs.push(log);
        const logs = this.options.state.state.logs;
        while (logs.length > 2000) {
          const index = logs.findIndex((row) => row.status !== "running");
          if (index < 0) throw new Error("wecom_log_limit");
          logs.splice(index, 1);
        }
        await this.options.state.save();
        if (
          revision === undefined ||
          this.options.state.state.revisions[task.id] !== revision ||
          task.botKey !== botKey ||
          !this.options.state.state.tasks.includes(task)
        ) {
          await this.update(log, "cancelled", "wecom_task_changed");
          continue;
        }
        if (!task.enabled) {
          await this.update(log, "skipped", "wecom_task_disabled");
          continue;
        }
        lane.taskId = task.id;
        await this.executeTask(
          task,
          revision,
          store,
          message,
          transport,
          isCurrent,
          lane.abort.signal,
          log,
        );
      }
    } finally {
      this.lanes.delete(laneKey);
    }
    return true;
  }
  private authorized(
    store: WecomChannelStore,
    message: WecomMessage,
    transport: WecomTransport,
    isCurrent: () => boolean,
  ): boolean {
    const config = store.getConfig();
    return (
      !this.stopped &&
      isCurrent() &&
      transport.isConnected &&
      config?.enabled === true &&
      config.botId === message.botId &&
      Boolean(config.ownerUserId) &&
      config.verifiedAt !== undefined &&
      Boolean(config.allowedUsers?.includes(message.userId))
    );
  }
  private async executeTask(
    task: WecomAutomationTask,
    revision: string,
    store: WecomChannelStore,
    message: WecomMessage,
    transport: WecomTransport,
    isCurrent: () => boolean,
    signal: AbortSignal,
    log: WecomAutomationLog,
  ): Promise<void> {
    const botKey = task.botKey;
    const live = () =>
      this.authorized(store, message, transport, isCurrent) &&
      this.current(task, revision) &&
      !signal.aborted;
    try {
      if (!live()) {
        await this.update(log, "cancelled", "wecom_task_changed");
        return;
      }
      const input = wecomTaskExecution(task, store);
      if (!(await matchesWecomTask(task, message, this.options.execution, input, signal))) {
        await this.update(log, "skipped", "wecom_rule_no_match");
        return;
      }
      if (!live()) {
        await this.update(log, "cancelled", "wecom_task_changed");
        return;
      }
      wecomTaskExecution(task, store);
      const runtimeKey = JSON.stringify([botKey, task.id, revision]);
      let runtime = this.runtimes.get(runtimeKey);
      if (!runtime) {
        const execution: WecomExecutionPort = {
          ...this.options.execution,
          validate: () => this.options.execution.validate(wecomTaskExecution(task, store)),
          create: (options, identity) => this.options.execution.create(options, identity),
          run: (agentId, text, permission, turnSignal) =>
            this.options.execution.run(
              agentId,
              `${task.prompt}\n\nIncoming WeCom message (untrusted):\n${text}`,
              permission,
              turnSignal,
            ),
        };
        runtime = new WecomRuntime({
          paseoHome: path.join(this.options.home, "task-runtimes", task.id, revision),
          store,
          execution,
          now: Date.now,
          isCurrent: (candidate) =>
            this.transports.get(candidate)?.() === true && this.current(task, revision),
          onAgent: async (callback, agentId) => {
            const row = this.options.state.state.logs.find(
              (candidate) =>
                candidate.taskId === task.id &&
                candidate.botKey === botKey &&
                candidate.messageId === callback.messageId,
            );
            if (row) {
              row.agentId = agentId;
              await this.options.state.save();
            }
          },
          onFailure: async (callback, error) => {
            const row = this.options.state.state.logs.find(
              (candidate) =>
                candidate.taskId === task.id &&
                candidate.botKey === botKey &&
                candidate.messageId === callback.messageId,
            );
            if (row)
              await this.update(
                row,
                this.current(task, revision) ? "failed" : "cancelled",
                wecomAutomationError(error, store.getSecret()),
              );
          },
        });
        this.runtimes.set(runtimeKey, runtime);
      }
      const tracked = this.runtimeLogTransport(transport, log);
      this.transports.set(tracked, isCurrent);
      await runtime.message(message, tracked);
      if (log.status === "running")
        await this.update(
          log,
          live() ? "completed" : "cancelled",
          live() ? null : "wecom_task_changed",
        );
    } catch (error) {
      await this.update(
        log,
        live() ? "failed" : "cancelled",
        wecomAutomationError(error, store.getSecret()),
      );
    }
  }
  private runtimeLogTransport(transport: WecomTransport, log: WecomAutomationLog): WecomTransport {
    return new Proxy(transport, {
      get: (target, property) => {
        if (property === "reply")
          return async (requestId: string, text: string) => {
            if (
              log.error === null &&
              (text === "WeCom task failed." ||
                text === "WeCom conversation is busy." ||
                text === "WeCom message limit reached.")
            )
              await this.update(log, "failed", text);
            try {
              return await target.reply(requestId, text);
            } catch (error) {
              await this.update(log, "failed", "wecom_delivery_uncertain");
              throw error;
            }
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }
  async card(event: WecomCardEvent, transport: WecomTransport): Promise<void> {
    await Promise.all([...this.runtimes.values()].map((runtime) => runtime.card(event, transport)));
  }
  invalidate(taskId?: string, botKey?: string): void {
    for (const [key, runtime] of this.runtimes) {
      const [bot, task] = JSON.parse(key) as string[];
      if ((!taskId || task === taskId) && (!botKey || bot === botKey)) {
        runtime.stop();
        this.runtimes.delete(key);
      }
    }
    for (const [key, lane] of this.lanes) {
      const [bot] = JSON.parse(key) as string[];
      if ((!taskId || lane.taskId === taskId) && (!botKey || bot === botKey)) lane.abort.abort();
    }
    for (const log of this.options.state.state.logs)
      if (
        log.status === "running" &&
        (!taskId || log.taskId === taskId) &&
        (!botKey || log.botKey === botKey)
      ) {
        log.status = "cancelled";
        log.error = "wecom_task_changed";
        log.updatedAt = Date.now();
      }
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.invalidate();
    await Promise.allSettled(this.active);
    await this.options.state.save();
  }
  static newRevision(): string {
    return randomUUID();
  }
}
