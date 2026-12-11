import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { WecomApplicationOptions } from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";
import { wecomAbortable } from "./wecom-async.js";
import type { WecomChannelStore } from "./wecom-channel-store.js";
import type { WecomExecutionIdentity, WecomExecutionPort } from "./wecom-execution-port.js";
import type { WecomCardEvent, WecomMessage } from "./wecom-messages.js";
import type { WecomTransport } from "./wecom-transport.js";
import { wecomStreamExceedsLimit } from "./wecom-protocol.js";

const identitySchema = z.object({
  botId: z.string(),
  userId: z.string(),
  conversationId: z.string(),
  chatType: z.enum(["single", "group"]),
});
const StateSchema = z.object({
  version: z.literal(1),
  bindings: z.record(z.string(), z.string()),
  messages: z.record(
    z.string(),
    z.object({
      at: z.number(),
      state: z.enum(["pairing", "claimed", "running", "completed", "rejected", "uncertain"]),
    }),
  ),
  permissions: z.record(
    z.string(),
    identitySchema.extend({
      agentId: z.string(),
      requestId: z.string(),
      allowKey: z.string(),
      denyKey: z.string(),
      expiresAt: z.number(),
      used: z.boolean(),
    }),
  ),
});
type RuntimeState = z.infer<typeof StateSchema>;
const key = (who: WecomExecutionIdentity) =>
  JSON.stringify([who.botId, who.chatType, who.conversationId, who.userId]);

/** Durable claims precede Agent side effects; lost turns/cards never replay automatically. */
export class WecomRuntime {
  private readonly file: string;
  private state: RuntimeState = { version: 1, bindings: {}, messages: {}, permissions: {} };
  private lanes = new Map<string, AbortController>();
  private livePermissions = new Set<string>();
  private permissionTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private stopped = false;
  private initialization?: Promise<void>;
  private writes: Promise<void> = Promise.resolve();
  private readonly active = new Set<Promise<void>>();
  private readonly queues = new Map<string, Promise<void>>();
  constructor(
    private readonly options: {
      paseoHome: string;
      store: WecomChannelStore;
      execution: WecomExecutionPort;
      now: () => number;
      isCurrent: (transport: WecomTransport) => boolean;
      permissionTimeoutMs?: number;
      onDeliveryError?: (code: string) => void;
      onAgent?: (message: WecomMessage, agentId: string) => Promise<void>;
      onFailure?: (message: WecomMessage, error: unknown) => Promise<void>;
    },
  ) {
    this.file = path.join(options.paseoHome, "channels", "wecom", "runtime.json");
  }
  initialize(): Promise<void> {
    return (this.initialization ??= this.load());
  }
  private async load(): Promise<void> {
    try {
      await ensurePrivateFileAsync(this.file);
      this.state = StateSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new Error("wecom_runtime_state_invalid", { cause: error });
    }
  }
  private save(): Promise<void> {
    const snapshot = JSON.stringify(this.state);
    const pending = this.writes.then(() => writePrivateFileAtomic(this.file, snapshot));
    this.writes = pending.catch(() => {});
    return pending;
  }
  async consumePairing(message: WecomMessage): Promise<boolean> {
    await this.initialize();
    if (this.stopped) throw new Error("wecom_cancelled");
    const id = JSON.stringify([message.botId, message.messageId]);
    if (Object.hasOwn(this.state.messages, id)) return false;
    if (Object.keys(this.state.messages).length >= 5000) throw new Error("wecom_message_limit");
    this.state.messages[id] = { at: this.options.now(), state: "pairing" };
    await this.save();
    return true;
  }
  private authorized(who: WecomExecutionIdentity, transport: WecomTransport): boolean {
    const config = this.options.store.getConfig();
    return (
      !this.stopped &&
      this.options.isCurrent(transport) &&
      transport.isConnected &&
      config?.enabled === true &&
      config.botId === who.botId &&
      Boolean(config.ownerUserId && config.verifiedAt !== undefined) &&
      Boolean(config.allowedUsers?.includes(who.userId))
    );
  }
  private assert(
    who: WecomExecutionIdentity,
    transport: WecomTransport,
    signal: AbortSignal,
  ): void {
    if (signal.aborted || !this.authorized(who, transport)) throw new Error("wecom_access_denied");
  }
  private async reply(
    transport: WecomTransport,
    requestId: string,
    text: string,
  ): Promise<boolean> {
    try {
      const content = wecomStreamExceedsLimit(text)
        ? "回答超过企业微信单条消息长度限制，请在 Paseo 对应会话中查看完整回答。"
        : text;
      await transport.reply(requestId, content);
      return true;
    } catch (error) {
      if (error instanceof Error && error.message === "wecom_delivery_uncertain")
        this.options.onDeliveryError?.("wecom_delivery_uncertain");
      return false;
    }
  }
  private pruneMessages(now: number): void {
    for (const [id, message] of Object.entries(this.state.messages)) {
      if (message.state !== "pairing" && message.at <= now - 7 * 86400000)
        delete this.state.messages[id];
    }
  }
  message(message: WecomMessage, transport: WecomTransport): Promise<void> {
    if (!this.authorized(message, transport))
      return this.track(
        this.reply(transport, message.requestId, "WeCom access denied.").then(() => undefined),
      );
    const chat = JSON.stringify([message.botId, message.chatType, message.conversationId]);
    const previous = this.queues.get(chat);
    if (!previous && this.queues.size >= 100)
      return this.track(
        this.reply(transport, message.requestId, "WeCom conversation limit reached.").then(
          () => undefined,
        ),
      );
    const work = (previous ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.handleMessage(message, transport));
    this.queues.set(chat, work);
    void work
      .finally(() => {
        if (this.queues.get(chat) === work) this.queues.delete(chat);
      })
      .catch(() => {});
    return this.track(work);
  }
  private track(work: Promise<void>): Promise<void> {
    this.active.add(work);
    void work.finally(() => this.active.delete(work)).catch(() => {});
    return work;
  }
  private async handleMessage(message: WecomMessage, transport: WecomTransport): Promise<void> {
    await this.initialize();
    if (!this.authorized(message, transport)) {
      await this.reply(transport, message.requestId, "WeCom access denied.");
      return;
    }
    const id = JSON.stringify([message.botId, message.messageId]);
    const now = this.options.now();
    this.pruneMessages(now);
    if (Object.hasOwn(this.state.messages, id)) return;
    if (Object.keys(this.state.messages).length >= 5000) {
      await this.reply(transport, message.requestId, "WeCom message limit reached.");
      return;
    }
    this.state.messages[id] = { at: now, state: "claimed" };
    const lane = key(message);
    const abort = new AbortController();
    this.lanes.set(lane, abort);
    let final: string | undefined;
    try {
      await this.save();
      this.assert(message, transport, abort.signal);
      let agentId: string | undefined = this.state.bindings[lane];
      if (agentId) {
        const exists = await wecomAbortable(this.options.execution.exists(agentId), abort.signal);
        this.assert(message, transport, abort.signal);
        if (!exists) agentId = undefined;
      }
      if (!agentId) {
        if (Object.keys(this.state.bindings).length >= 1000) throw new Error("wecom_binding_limit");
        const config = this.options.store.getConfig()!;
        let input: WecomApplicationOptions = {
          name: config.name,
          projectId: config.projectId,
          provider: config.provider,
          model: config.model,
          modeId: config.modeId,
          thinkingOptionId: config.thinkingOptionId,
          cwd: config.cwd,
        };
        this.assert(message, transport, abort.signal);
        input = await wecomAbortable(this.options.execution.validate(input), abort.signal);
        this.assert(message, transport, abort.signal);
        agentId = await wecomAbortable(this.options.execution.create(input, message), abort.signal);
        this.assert(message, transport, abort.signal);
        if (!agentId) throw new Error("wecom_agent_missing");
        this.state.bindings[lane] = agentId;
        await this.save();
      }
      this.assert(message, transport, abort.signal);
      this.state.messages[id]!.state = "running";
      await this.options.onAgent?.(message, agentId);
      await this.save();
      this.assert(message, transport, abort.signal);
      const activeAgent = agentId;
      final = await wecomAbortable(
        this.options.execution.run(
          agentId,
          message.text,
          async (request) => {
            this.assert(message, transport, abort.signal);
            for (const [task, permission] of Object.entries(this.state.permissions)) {
              if (permission.used || permission.expiresAt <= this.options.now())
                delete this.state.permissions[task];
            }
            if (Object.keys(this.state.permissions).length >= 100)
              throw new Error("wecom_permission_limit");
            const taskId = randomBytes(16).toString("hex");
            const permission = {
              botId: message.botId,
              userId: message.userId,
              conversationId: message.conversationId,
              chatType: message.chatType,
              agentId: activeAgent,
              requestId: request.id,
              allowKey: randomBytes(16).toString("hex"),
              denyKey: randomBytes(16).toString("hex"),
              expiresAt:
                this.options.now() + Math.min(this.options.permissionTimeoutMs ?? 120000, 120000),
              used: false,
            };
            this.state.permissions[taskId] = permission;
            await this.save();
            this.assert(message, transport, abort.signal);
            this.livePermissions.add(taskId);
            const timer = setTimeout(
              () => {
                this.permissionTimers.delete(taskId);
                if (permission.used) return;
                permission.used = true;
                this.livePermissions.delete(taskId);
                abort.abort();
                void this.save().catch(() => {});
              },
              Math.max(1, permission.expiresAt - this.options.now()),
            );
            timer.unref();
            this.permissionTimers.set(taskId, timer);
            this.assert(message, transport, abort.signal);
            try {
              await transport.card(message.requestId, {
                card_type: "button_interaction",
                task_id: taskId,
                main_title: {
                  title: "Paseo permission required",
                  desc: request.description.slice(0, 512),
                },
                button_list: [
                  { text: "Allow", key: permission.allowKey, style: 1 },
                  { text: "Deny", key: permission.denyKey, style: 2 },
                ],
              });
            } catch (error) {
              permission.used = true;
              this.livePermissions.delete(taskId);
              await this.save();
              throw error;
            }
          },
          abort.signal,
        ),
        abort.signal,
      );
      this.assert(message, transport, abort.signal);
      // Persist completion before delivery, so a crash or uncertain ACK cannot repeat the turn.
      this.state.messages[id]!.state = "completed";
      await this.save();
      this.assert(message, transport, abort.signal);
      if (!(await this.reply(transport, message.requestId, final))) {
        this.state.messages[id]!.state = "uncertain";
        await this.save();
      }
    } catch (error) {
      await this.options.onFailure?.(message, error);
      this.state.messages[id]!.state = "uncertain";
      await this.save();
      if (this.authorized(message, transport) && !abort.signal.aborted) {
        await this.reply(transport, message.requestId, "WeCom task failed.");
      }
    } finally {
      this.lanes.delete(lane);
      for (const task of this.livePermissions) {
        const permission = this.state.permissions[task];
        if (permission && key(permission) === lane) {
          permission.used = true;
          this.livePermissions.delete(task);
          clearTimeout(this.permissionTimers.get(task));
          this.permissionTimers.delete(task);
        }
      }
      await this.save();
    }
  }
  card(event: WecomCardEvent, transport: WecomTransport): Promise<void> {
    return this.track(this.handleCard(event, transport));
  }
  private assertCardDispatch(
    event: WecomCardEvent,
    transport: WecomTransport,
    expiresAt: number,
  ): void {
    const lane = this.lanes.get(key(event));
    if (
      !lane ||
      lane.signal.aborted ||
      !this.authorized(event, transport) ||
      expiresAt <= this.options.now() ||
      this.options.now() - event.receivedAt >= 5000
    )
      throw new Error("wecom_access_denied");
  }
  private async handleCard(event: WecomCardEvent, transport: WecomTransport): Promise<void> {
    await this.initialize();
    const permission = this.state.permissions[event.taskId];
    if (
      !permission ||
      !this.livePermissions.has(event.taskId) ||
      permission.used ||
      permission.expiresAt <= this.options.now() ||
      this.options.now() - event.receivedAt >= 5000 ||
      key(permission) !== key(event) ||
      !this.authorized(event, transport) ||
      this.state.bindings[key(event)] !== permission.agentId
    )
      return;
    let decision: "allow" | "deny" | null = null;
    if (event.eventKey === permission.allowKey) decision = "allow";
    else if (event.eventKey === permission.denyKey) decision = "deny";
    if (!decision) return;
    // Consume durably before calling the host, including failures with an unknown outcome.
    permission.used = true;
    this.livePermissions.delete(event.taskId);
    clearTimeout(this.permissionTimers.get(event.taskId));
    this.permissionTimers.delete(event.taskId);
    try {
      await this.save();
      this.assertCardDispatch(event, transport, permission.expiresAt);
      await transport.updateCard(event, {
        card_type: "text_notice",
        task_id: event.taskId,
        main_title: { title: decision === "allow" ? "Allowed" : "Denied" },
      });
      this.assertCardDispatch(event, transport, permission.expiresAt);
      await this.options.execution.respond(permission.agentId, permission.requestId, decision);
    } catch {
      this.lanes.get(key(event))?.abort();
    }
  }
  abortTurns(): void {
    for (const abort of this.lanes.values()) abort.abort();
    this.livePermissions.clear();
    for (const timer of this.permissionTimers.values()) clearTimeout(timer);
    this.permissionTimers.clear();
  }
  invalidateBindings(): void {
    this.abortTurns();
    this.state.bindings = {};
    void this.save().catch(() => {});
  }
  stop(): void {
    this.stopped = true;
    this.abortTurns();
  }
  async flush(): Promise<void> {
    await Promise.allSettled(this.active);
    await this.writes;
  }
}
