import type pino from "pino";
import { randomUUID } from "node:crypto";
import { drainTasks } from "../async-storage.js";
import {
  LarkReminderCreateInputSchema,
  LarkReminderUpdateInputSchema,
  type LarkReminder,
  type LarkReminderCreateInput,
  type LarkReminderReply,
  type LarkReminderUpdateInput,
} from "@getpaseo/protocol/messages";
import {
  assertLarkReminderAudience,
  larkReminderIdentity,
} from "@getpaseo/protocol/channel/lark/reminder-types";
import { larkTaskIdentityKey } from "@getpaseo/protocol/channel/lark/task-identity";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { LarkChannelStore } from "./lark-channel-store.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { LarkReminderStore } from "./lark-reminder-store.js";
import { LarkReminderIdentityAdapter } from "./lark-reminder-identity.js";
import type { LarkUserRuntime, PersonalMessageObservation } from "./user-session/runtime.js";
import { personalTaskEvent } from "./lark-task-identity-adapter.js";

const MAX_TIMER_DELAY_MS = 2_147_000_000;
const OPERATION_TIMEOUT_MS = 60_000;

async function withReminderTimeout<T>(operation: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(label + "超时")), OPERATION_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
type LarkReminderAdapter = Pick<
  LarkChannelClientAdapter,
  "sendText" | "sendTextWithResult" | "listChatMessages"
>;
interface ReminderMessage {
  messageId: string;
  openId: string | null;
  senderType: string | null;
  displayName: string;
  text: string;
  createTime: number | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringValue(record: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

function parseMessageText(value: unknown): string {
  if (typeof value !== "string") return "";
  try {
    const parsed = asRecord(JSON.parse(value) as unknown);
    return parsed ? (stringValue(parsed, "text")?.trim() ?? "") : "";
  } catch {
    return value.trim();
  }
}

function parseApiMessage(value: unknown): ReminderMessage | null {
  const record = asRecord(value);
  if (!record) return null;
  const sender = asRecord(record.sender) ?? {};
  const senderId = asRecord(sender.sender_id) ?? asRecord(sender.senderId) ?? {};
  const senderIdType = stringValue(sender, "id_type", "idType");
  const directSenderId = stringValue(sender, "id");
  const messageId = stringValue(record, "message_id", "messageId");
  if (!messageId) return null;
  const rawCreateTime = record.create_time ?? record.createTime;
  let createTime = NaN;
  if (typeof rawCreateTime === "number") {
    createTime = rawCreateTime;
  } else if (typeof rawCreateTime === "string") {
    createTime = Number(rawCreateTime);
  }
  if (Number.isFinite(createTime) && createTime < 1e12) createTime *= 1000;
  return {
    messageId,
    openId:
      stringValue(senderId, "open_id", "openId") ??
      (senderIdType === "open_id" ? directSenderId : null),
    senderType: stringValue(sender, "sender_type", "senderType"),
    displayName:
      stringValue(record, "sender_name", "senderName") ??
      stringValue(sender, "sender_name", "senderName", "name") ??
      "Lark user",
    text: parseMessageText(record.body ? asRecord(record.body)?.content : record.content),
    createTime: Number.isFinite(createTime) ? createTime : null,
  };
}

function isHumanSender(senderType: string | null | undefined): boolean {
  return senderType?.toLowerCase() !== "app" && senderType?.toLowerCase() !== "bot";
}

export interface LarkReminderServiceOptions {
  paseoHome: string;
  channelStore: LarkChannelStore;
  adapter: LarkReminderAdapter;
  logger: pino.Logger;
  emitChanged: (reminders: LarkReminder[]) => void;
  now?: () => Date;
}

export class LarkReminderService {
  static async open(options: LarkReminderServiceOptions): Promise<LarkReminderService> {
    const service = new LarkReminderService(options);
    await service.initialize();
    return service;
  }

  async initialize(): Promise<void> {
    await this.store.initialize();
    for (const reminder of this.store.list()) {
      if (reminder.delivery?.status !== "sending" || this.running.has(reminder.id)) continue;
      await this.store.update(reminder.id, (current) => ({
        ...current,
        status: current.status === "active" ? "error" : current.status,
        nextRunAt: null,
        delivery: { ...current.delivery!, status: "unknown" },
        lastError: "投递结果未知：上次发送未完成，请核对后重新启用",
      }));
    }
  }

  private readonly store: LarkReminderStore;
  private readonly identities: LarkReminderIdentityAdapter;
  private readonly adapter: LarkReminderAdapter;
  private readonly logger: pino.Logger;
  private readonly emitChanged: (reminders: LarkReminder[]) => void;
  private readonly now: () => Date;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly running = new Map<string, Promise<void>>();
  private started = false;

  constructor(options: LarkReminderServiceOptions) {
    this.store = new LarkReminderStore(options.paseoHome);
    this.adapter = options.adapter;
    this.identities = new LarkReminderIdentityAdapter(options.channelStore, options.adapter);
    this.logger = options.logger.child({ module: "lark-reminder-service" });
    this.emitChanged = options.emitChanged;
    this.now = options.now ?? (() => new Date());
  }

  setUserRuntime(runtime: Pick<LarkUserRuntime, "requireConnection">): void {
    this.identities.setRuntime(runtime);
  }

  list(): LarkReminder[] {
    return this.store.list();
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const reminder of this.store.list()) this.schedule(reminder);
  }

  async stop(): Promise<void> {
    this.started = false;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    await drainTasks(this.running.values());
  }

  async create(input: LarkReminderCreateInput): Promise<LarkReminder> {
    const parsed = LarkReminderCreateInputSchema.parse(input);
    assertLarkReminderAudience(parsed);
    const revision = randomUUID();
    const identity = this.identities.capture(parsed, revision);
    const reminder = await this.store.create(parsed, this.now().toISOString(), {
      revision,
      identity,
    });
    this.schedule(reminder);
    this.emit();
    return reminder;
  }

  async update(id: string, input: LarkReminderUpdateInput): Promise<LarkReminder> {
    if (!this.store.get(id)) throw new Error("Lark reminder not found");
    const parsed = LarkReminderUpdateInputSchema.parse(input);
    assertLarkReminderAudience(parsed);
    const revision = randomUUID();
    const identity = this.identities.capture(parsed, revision);
    this.cancelTimer(id);
    const now = this.now().toISOString();
    const updated = await this.store.update(id, (current) => ({
      ...current,
      name: parsed.name?.trim() || parsed.message.slice(0, 80),
      botId: parsed.sender.type === "user" ? "" : (parsed.sender.botId ?? parsed.botId),
      chatId: parsed.chatId,
      targetOpenIds: Array.from(new Set(parsed.targetOpenIds)),
      message: parsed.message,
      frequencySeconds: parsed.frequencySeconds,
      sender: parsed.sender,
      identityBindings: parsed.identityBindings,
      identity,
      revision,
      startedAt: current.status === "active" ? now : current.startedAt,
      nextRunAt: current.status === "active" ? now : current.nextRunAt,
      lastError: current.delivery?.status === "unknown" ? current.lastError : null,
      updatedAt: now,
    }));
    if (!updated) throw new Error("Lark reminder not found");
    this.schedule(updated);
    this.emit();
    return updated;
  }

  async setEnabled(id: string, enabled: boolean): Promise<LarkReminder> {
    const current = this.store.get(id);
    if (!current) throw new Error("Lark reminder not found");
    if (enabled && this.running.has(id)) throw new Error("提醒执行尚未结束，请稍后重新启用");
    const revision = randomUUID();
    const identity = enabled ? this.identities.capture(current, revision) : current.identity;
    this.cancelTimer(id);
    const now = this.now().toISOString();
    const updated = await this.store.update(id, (reminder) => ({
      ...reminder,
      status: enabled ? "active" : "paused",
      updatedAt: now,
      identity,
      revision,
      startedAt: enabled ? now : reminder.startedAt,
      completedAt: enabled ? null : reminder.completedAt,
      nextRunAt: enabled ? now : null,
      lastError: enabled ? null : reminder.lastError,
      delivery: enabled ? undefined : reminder.delivery,
      reply: enabled ? null : reminder.reply,
    }));
    if (!updated) throw new Error("Lark reminder not found");
    this.schedule(updated);
    this.emit();
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    this.cancelTimer(id);
    const deleted = await this.store.delete(id);
    if (deleted) this.emit();
    return deleted;
  }

  async handleBotDeleted(botId: string): Promise<void> {
    for (const reminder of this.store.list()) {
      const identity = larkReminderIdentity(reminder);
      if (reminder.status !== "active" || identity.type !== "bot" || identity.botId !== botId)
        continue;
      await this.fail(reminder, "Lark bot not found: " + botId);
    }
  }

  async handleIncomingEvent(botId: string, event: NormalizedLarkMessageEvent): Promise<void> {
    await this.handleEvent("bot:" + botId, event);
  }

  async handlePersonalMessage(input: PersonalMessageObservation): Promise<void> {
    const event = personalTaskEvent(input.message);
    for (const reminder of this.store.list()) {
      const identity = reminder.identity;
      if (
        !identity ||
        identity.read.type !== "user" ||
        identity.read.accountId !== input.accountId ||
        identity.readAccountVersion !== input.version ||
        event.openId === identity.readUserId
      )
        continue;
      if (this.matches(reminder, event)) {
        try {
          this.identities.assert(identity);
        } catch (error) {
          await this.fail(reminder, error instanceof Error ? error.message : String(error));
          continue;
        }
        await this.completeFromReply(reminder, this.reply(event));
      }
    }
  }

  private async handleEvent(key: string, event: NormalizedLarkMessageEvent): Promise<void> {
    for (const reminder of this.store.list()) {
      if (
        larkTaskIdentityKey(larkReminderIdentity(reminder)) !== key ||
        !this.matches(reminder, event)
      )
        continue;
      if (reminder.identity) {
        try {
          this.identities.assert(reminder.identity);
        } catch (error) {
          await this.fail(reminder, error instanceof Error ? error.message : String(error));
          continue;
        }
      }
      await this.completeFromReply(reminder, this.reply(event));
    }
  }

  private matches(reminder: LarkReminder, event: NormalizedLarkMessageEvent): boolean {
    return (
      reminder.status === "active" &&
      event.chatId === reminder.chatId &&
      !!event.openId &&
      reminder.targetOpenIds.includes(event.openId) &&
      isHumanSender(event.senderType) &&
      !!event.text.trim() &&
      event.openId !== reminder.identity?.readUserId &&
      event.messageId !== reminder.delivery?.messageId &&
      event.rawMessage?.isDeleted !== true &&
      this.isAfterStart(reminder, event.createTime ?? 0)
    );
  }

  private reply(event: NormalizedLarkMessageEvent): LarkReminderReply {
    return {
      messageId: event.messageId,
      openId: event.openId!,
      displayName: event.displayName,
      text: event.text,
      repliedAt: new Date(event.createTime ?? this.now().getTime()).toISOString(),
    };
  }

  private schedule(reminder: LarkReminder): void {
    if (!this.started || reminder.status !== "active") return;
    this.cancelTimer(reminder.id);
    const target = reminder.nextRunAt ? Date.parse(reminder.nextRunAt) : this.now().getTime();
    const delay = Math.max(0, Math.min(target - this.now().getTime(), MAX_TIMER_DELAY_MS));
    this.timers.set(
      reminder.id,
      setTimeout(() => {
        this.timers.delete(reminder.id);
        void this.run(reminder.id).catch((err) =>
          this.logger.error({ err, reminderId: reminder.id }, "Reminder task failed"),
        );
      }, delay),
    );
  }

  private run(id: string): Promise<void> {
    const previous = this.running.get(id);
    if (previous) return previous;
    const task = this.runInternal(id);
    this.running.set(id, task);
    const cleanup = () => {
      this.running.delete(id);
      const current = this.store.get(id);
      if (current) this.schedule(current);
    };
    void task.then(cleanup, cleanup);
    return task;
  }

  private isCurrent(reminder: LarkReminder, current = this.store.get(reminder.id)): boolean {
    return !!current && current.status === "active" && current.revision === reminder.revision;
  }

  private async runInternal(id: string): Promise<void> {
    let reminder = this.store.get(id);
    if (!reminder || reminder.status !== "active" || !this.started) return;
    let sending = false;
    try {
      if (reminder.delivery?.status === "unknown" || reminder.delivery?.status === "sending")
        throw new Error("投递结果未知，请核对后重新启用");
      if (!reminder.identity) {
        const identity = this.identities.capture(reminder, reminder.revision ?? randomUUID());
        reminder = (await this.store.update(id, (current) =>
          this.isCurrent(reminder!, current)
            ? { ...current, identity, revision: identity.configUpdatedAt }
            : current,
        ))!;
      }
      if (!this.isCurrent(reminder)) return;
      this.identities.assert(reminder.identity!);
      const remoteReply = await withReminderTimeout(this.findRemoteReply(reminder), "提醒回复读取");
      if (!this.isCurrent(reminder) || !this.started) return;
      if (remoteReply) {
        await this.completeFromReply(reminder, remoteReply);
        return;
      }
      this.identities.assertCanSend(reminder);
      const now = this.now().toISOString();
      const candidate = await this.store.update(id, (current) =>
        this.isCurrent(reminder!, current)
          ? {
              ...current,
              nextRunAt: new Date(
                this.now().getTime() + current.frequencySeconds * 1000,
              ).toISOString(),
              updatedAt: now,
              lastError: null,
              delivery: { requestId: randomUUID(), status: "sending", messageId: null },
            }
          : current,
      );
      if (!candidate || !this.isCurrent(reminder) || !this.started) return;
      reminder = candidate;
      this.identities.assert(reminder.identity!);
      sending = true;
      const messageId = await withReminderTimeout(this.identities.send(reminder), "提醒发送");
      await this.store.update(id, (current) => {
        // 在途发送已得到远端回执，保留暂停或完成状态，且不能覆盖编辑后的绑定。
        if (current.delivery?.requestId !== reminder!.delivery?.requestId) return current;
        return {
          ...current,
          sendCount: current.sendCount + 1,
          lastSentAt: now,
          delivery: { ...current.delivery!, status: "sent", messageId },
          updatedAt: now,
        };
      });
      sending = false;
      if (this.isCurrent(reminder)) {
        this.identities.assert(reminder.identity!);
      }
      this.emit();
    } catch (error) {
      await this.handleRunFailure(reminder, error, sending);
      this.logger.warn({ err: error, reminderId: id }, "Lark reminder run failed");
    }
  }

  private async handleRunFailure(
    reminder: LarkReminder,
    error: unknown,
    sending: boolean,
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    if (sending) {
      await this.store.update(reminder.id, (current) =>
        current.delivery?.requestId === reminder.delivery?.requestId
          ? {
              ...current,
              status: current.status === "active" ? "error" : current.status,
              nextRunAt: null,
              delivery: { ...current.delivery!, status: "unknown" },
              lastError: "投递结果未知：" + message + "；请核对后重新启用",
            }
          : current,
      );
      this.emit();
    } else if (this.isCurrent(reminder)) {
      await this.fail(reminder, message);
    }
  }

  private async findRemoteReply(reminder: LarkReminder): Promise<LarkReminderReply | null> {
    const identity = larkReminderIdentity(reminder);
    if (identity.type === "user") {
      for (const event of await this.identities.personalHistory(reminder))
        if (this.matches(reminder, event)) return this.reply(event);
      return null;
    }
    if (!this.adapter.listChatMessages) throw new Error("机器人连接不支持提醒历史读取");
    const messages = await this.adapter.listChatMessages(
      this.identities.bot(identity.botId),
      reminder.chatId,
      {
        startTime: Math.floor(Date.parse(reminder.startedAt ?? reminder.createdAt) / 1000),
        pageSize: 0,
      },
    );
    this.identities.assert(reminder.identity!);
    for (const raw of messages) {
      const message = parseApiMessage(raw);
      if (
        !message?.openId ||
        !isHumanSender(message.senderType) ||
        !message.text ||
        !reminder.targetOpenIds.includes(message.openId) ||
        message.messageId === reminder.delivery?.messageId ||
        !this.isAfterStart(reminder, message.createTime ?? 0)
      )
        continue;
      return {
        messageId: message.messageId,
        openId: message.openId,
        displayName: message.displayName,
        text: message.text,
        repliedAt: new Date(message.createTime!).toISOString(),
      };
    }
    return null;
  }

  private async completeFromReply(reminder: LarkReminder, reply: LarkReminderReply): Promise<void> {
    this.cancelTimer(reminder.id);
    await this.store.update(reminder.id, (current) =>
      this.isCurrent(reminder, current)
        ? {
            ...current,
            status: "completed",
            completedAt: reply.repliedAt,
            nextRunAt: null,
            reply,
            lastError: null,
            updatedAt: this.now().toISOString(),
          }
        : current,
    );
    this.emit();
  }

  private async fail(reminder: LarkReminder, message: string): Promise<void> {
    this.cancelTimer(reminder.id);
    await this.store.update(reminder.id, (current) =>
      this.isCurrent(reminder, current)
        ? {
            ...current,
            status: "error",
            nextRunAt: null,
            lastError: message,
            updatedAt: this.now().toISOString(),
          }
        : current,
    );
    this.emit();
  }

  private isAfterStart(reminder: LarkReminder, timestamp: number): boolean {
    const start = Date.parse(reminder.startedAt ?? reminder.createdAt);
    return Number.isFinite(start) && timestamp >= start;
  }

  private cancelTimer(id: string): void {
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
  }

  private emit(): void {
    this.emitChanged(this.store.list());
  }
}
