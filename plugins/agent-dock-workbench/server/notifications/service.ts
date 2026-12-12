import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import type {
  PluginHookAgent,
  PluginNotifications,
  PluginNativeBridge,
} from "@getpaseo/plugin/server";
import { DurableStore } from "../store.js";
import {
  deliverySchema,
  KEEP_SECRET,
  notificationConfigSchema,
  notificationConfigPatchSchema,
  type DeliveryStatus,
  type NotificationConfig,
  type NotificationEvent,
  type NotificationSnapshot,
} from "../../shared/notifications.js";
import {
  checkCommandTrust,
  commandConfirmationPath,
  commandFingerprint,
  deliverCommand,
  deliverWebhook,
} from "./delivery.js";

export function notificationOrigin(agent: PluginHookAgent): NotificationEvent["origin"] {
  const origin = agent.metadata["agent-dock-workbench.origin"] ?? agent.metadata.origin;
  if (
    agent.background ||
    ["injected", "maintenance", "handoff", "internal"].includes(String(origin))
  )
    return "internal";
  if (origin === "scheduled" || typeof agent.metadata.scheduleId === "string") return "scheduled";
  return agent.parentAgentId ? "subtask" : "normal";
}
export function evaluateRule(event: NotificationEvent, config: NotificationConfig): string {
  if (!config.enabled) return "disabled";
  if (event.kind === "canceled") return "user_stopped";
  if (event.origin === "internal") return "internal_origin";
  const enabled = {
    completed: config.completed,
    failed: config.failed,
    waiting_approval: config.waitingApproval,
    notify: true,
  };
  if (!enabled[event.kind]) return "event_disabled";
  if (
    event.kind === "completed" &&
    event.durationMs !== undefined &&
    event.durationMs < config.minDurationMs
  )
    return "below_min_duration";
  if (event.origin === "normal" && !config.normal) return "normal_off";
  if (event.origin === "subtask" && !config.subtasks) return "subtask_off";
  if (event.origin === "scheduled" && config.scheduled === "off") return "scheduled_off";
  if (event.origin === "scheduled" && config.scheduled === "failed_only" && event.kind !== "failed")
    return "scheduled_failed_only";
  return "deliver";
}
const stateSchema = z.object({
  config: notificationConfigSchema,
  deliveries: z.array(deliverySchema),
  cooldowns: z.record(z.string(), z.number()),
});
type NativeSend = PluginNotifications["send"];
export class NotificationEngine {
  private readonly store;
  private readonly directory: string;
  private readonly abort = new AbortController();
  private readonly listeners = new Set<(state: NotificationSnapshot) => void>();
  private readonly clients = new Map<string, { focused: boolean; at: number }>();
  private readonly queue: NotificationEvent[] = [];
  private readonly inflight = new Set<Promise<unknown>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(
    file: string,
    private readonly nativeSend?: NativeSend,
    private readonly native?: PluginNativeBridge,
  ) {
    this.directory = path.dirname(file);
    this.store = new DurableStore(file, stateSchema, () => ({
      config: notificationConfigSchema.parse({}),
      deliveries: [],
      cooldowns: {},
    }));
  }
  subscribe(listener: (state: NotificationSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private async changed(): Promise<void> {
    const state = await this.snapshot();
    for (const listener of this.listeners) listener(state);
  }
  async snapshot(): Promise<NotificationSnapshot> {
    const state = await this.store.read();
    const config = structuredClone(state.config);
    for (const hook of config.webhooks) {
      hook.url = `${new URL(hook.url).origin}/${KEEP_SECRET}`;
      hook.secret = hook.secret ? KEEP_SECRET : "";
      for (const key of Object.keys(hook.headers)) hook.headers[key] = KEEP_SECRET;
    }
    return {
      config,
      deliveries: state.deliveries,
      pending: this.queue.length,
      commandFingerprint: commandFingerprint(state.config.command),
      commandConfirmationPath: commandConfirmationPath(this.directory, state.config.command),
      limitations: [
        ...(this.native ? [] : ["当前宿主没有飞书原生通知桥接。"]),
        "离开门控依赖客户端上报焦点；未上报的客户端无法判断。",
        "原生通知返回的是 Paseo 接收状态，不证明操作系统或手机实际展示。",
      ],
    };
  }
  async updateConfig(patch: Partial<NotificationConfig> | unknown): Promise<void> {
    const input = notificationConfigPatchSchema.parse(patch);
    await this.store.update(async (state) => {
      const webhooks =
        input.webhooks?.map((hook) => {
          const previous = state.config.webhooks.find((item) => item.id === hook.id);
          return {
            ...hook,
            secret: hook.secret ?? previous?.secret ?? "",
            headers: hook.headers ?? previous?.headers ?? {},
          };
        }) ?? state.config.webhooks;
      const next = notificationConfigSchema.parse({
        ...state.config,
        ...input,
        webhooks,
      });
      const ids = new Set<string>();
      for (const hook of next.webhooks) {
        if (ids.has(hook.id)) throw new Error("Webhook ID 不得重复");
        ids.add(hook.id);
        const previous = state.config.webhooks.find((item) => item.id === hook.id);
        if (hook.url.includes(KEEP_SECRET)) {
          if (!previous) throw new Error("请填写完整 Webhook 地址");
          hook.url = previous.url;
        }
        if (hook.secret === KEEP_SECRET) {
          if (!previous) throw new Error("缺少已有密钥");
          hook.secret = previous.secret;
        }
        for (const key of Object.keys(hook.headers)) {
          if (hook.headers[key] === KEEP_SECRET) {
            if (!previous || previous.headers[key] === undefined) throw new Error("缺少已有请求头");
            hook.headers[key] = previous.headers[key];
          }
          if (/^(host|content-length|connection|transfer-encoding)$/i.test(key))
            throw new Error("禁止覆盖传输控制请求头");
        }
      }
      if (next.command.enabled) await checkCommandTrust(this.directory, next.command);
      state.config = next;
    });
    await this.changed();
  }
  presence(clientId: string, focused: boolean): void {
    const now = Date.now();
    for (const [id, client] of this.clients) if (now - client.at > 3600000) this.clients.delete(id);
    if (this.clients.size < 1000 || this.clients.has(clientId))
      this.clients.set(clientId, { focused, at: now });
  }
  private active(config: NotificationConfig): boolean {
    return [...this.clients.values()].some(
      (client) => client.focused && Date.now() - client.at < config.awayAfterMs,
    );
  }
  private track<T>(operation: Promise<T>): Promise<T> {
    this.inflight.add(operation);
    operation.then(
      () => this.inflight.delete(operation),
      () => this.inflight.delete(operation),
    );
    return operation;
  }
  emit(event: NotificationEvent): Promise<string> {
    return this.track(this.emitEvent(event));
  }
  private async emitEvent(event: NotificationEvent): Promise<string> {
    if (this.abort.signal.aborted) return "closed";
    const state = await this.store.read();
    const decision = evaluateRule(event, state.config);
    if (decision !== "deliver") return decision;
    const immediate = event.urgent || event.ask || event.kind === "waiting_approval";
    const semanticKey =
      event.kind === "completed" || event.kind === "failed"
        ? [event.agentId, event.turnId, event.kind]
        : [
            event.agentId,
            event.kind,
            event.text.replace(/\s+/g, " ").trim(),
            event.ask,
            event.urgent,
          ];
    const fingerprint = createHash("sha256").update(JSON.stringify(semanticKey)).digest("hex");
    const duplicate = await this.store.update((draft) => {
      const now = Date.now();
      const cooldown =
        event.kind === "waiting_approval"
          ? draft.config.approvalCooldownMs
          : draft.config.cooldownMs;
      if (
        !event.urgent &&
        draft.cooldowns[fingerprint] !== undefined &&
        now - draft.cooldowns[fingerprint]! < cooldown
      )
        return true;
      for (const [key, at] of Object.entries(draft.cooldowns))
        if (now - at > 3600000) delete draft.cooldowns[key];
      draft.cooldowns[fingerprint] = now;
      return false;
    });
    if (duplicate) return "cooldown";
    if (this.abort.signal.aborted) return "closed";
    if (immediate || event.kind === "notify" || state.config.batchWindowMs === 0) {
      const reports = await this.dispatch(event, state.config, event.urgent || event.ask);
      return reports.some((report) => report.ok) ? "delivered" : "not_delivered";
    }
    if (state.config.native) await this.persist([await this.deliverNative(event)]);
    if (this.abort.signal.aborted) return "closed";
    this.queue.push(event);
    if (!this.timer)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.track(this.flush()).catch(() => {});
      }, state.config.batchWindowMs);
    await this.changed();
    return "queued";
  }
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const items = this.queue.splice(0);
    const config = (await this.store.read()).config;
    const buckets = new Map<string, NotificationEvent[]>();
    for (const item of items) {
      const key = `${item.agentId}:${item.kind}:${item.origin}`;
      const bucket = buckets.get(key) ?? [];
      bucket.push(item);
      buckets.set(key, bucket);
    }
    for (const bucket of buckets.values()) {
      const first = bucket[0]!;
      const event = {
        ...first,
        batchCount: bucket.length,
        text: bucket
          .map((item) => item.text)
          .join("\n")
          .slice(0, 10000),
      };
      if (evaluateRule(event, config) === "deliver")
        await this.track(this.dispatch(event, config, false, false));
    }
    await this.changed();
  }
  private async persist(reports: DeliveryStatus[]): Promise<void> {
    await this.store.update((state) => {
      state.deliveries = [...reports, ...state.deliveries].slice(0, 100);
    });
    await this.changed();
  }
  private async dispatch(
    event: NotificationEvent,
    config: NotificationConfig,
    bypassAway: boolean,
    includeNative = true,
  ): Promise<DeliveryStatus[]> {
    if (this.abort.signal.aborted) return [];
    const jobs: Promise<DeliveryStatus>[] = [];
    if (config.native && includeNative) jobs.push(this.deliverNative(event));
    if (config.remoteOnlyWhenAway && !bypassAway && this.active(config)) {
      jobs.push(
        Promise.resolve({
          channel: "remote",
          eventId: event.id,
          ok: false,
          at: Date.now(),
          attempts: 0,
          durationMs: 0,
          detail: "客户端仍活跃，远端通知已抑制",
        }),
      );
    } else {
      if (config.lark.enabled) jobs.push(this.deliverLark(event, config));
      for (const hook of config.webhooks)
        if (hook.enabled && hook.events.includes(event.kind))
          jobs.push(deliverWebhook(hook, event, this.abort.signal));
    }
    if (config.command.enabled)
      jobs.push(deliverCommand(this.directory, config.command, event, this.abort.signal));
    const reports = await Promise.all(jobs);
    await this.persist(reports);
    return reports;
  }
  private async deliverLark(
    event: NotificationEvent,
    config: NotificationConfig,
  ): Promise<DeliveryStatus> {
    const start = Date.now();
    const base = { channel: "lark", eventId: event.id, at: start, attempts: 1, durationMs: 0 };
    if (!this.native) return { ...base, ok: false, error: "当前主机不支持飞书原生通知" };
    try {
      return {
        ...base,
        ...(await this.native.notifyLark(config.lark, event)),
        durationMs: Date.now() - start,
      };
    } catch {
      return {
        ...base,
        ok: false,
        error: "飞书原生通知失败或回执不确定",
        durationMs: Date.now() - start,
      };
    }
  }
  private async deliverNative(event: NotificationEvent): Promise<DeliveryStatus> {
    const base = {
      channel: "native",
      eventId: event.id,
      at: Date.now(),
      attempts: 1,
      durationMs: 0,
    };
    if (this.abort.signal.aborted) return { ...base, attempts: 0, ok: false, error: "插件已停止" };
    if (!this.nativeSend) return { ...base, ok: false, error: "当前主机不支持原生通知" };
    try {
      const result = await this.nativeSend({
        title: event.title || "Paseo 通知",
        body: event.text.slice(0, 1000),
        key: event.id,
        ...(event.agentId ? { open: { type: "agent", agentId: event.agentId } as const } : {}),
      });
      return { ...base, ok: result.status === "sent", detail: result.status };
    } catch {
      return { ...base, ok: false, error: "Paseo 原生通知请求失败" };
    }
  }
  test(channel: string): Promise<DeliveryStatus> {
    return this.track(this.testChannel(channel));
  }
  private async testChannel(channel: string): Promise<DeliveryStatus> {
    const config = (await this.store.read()).config;
    const event: NotificationEvent = {
      id: randomUUID(),
      agentId: "",
      turnId: null,
      title: "Paseo 通知测试",
      text: "这是一条手动测试通知。",
      kind: "notify",
      origin: "normal",
      at: Date.now(),
      urgent: false,
      ask: false,
      batchCount: 1,
    };
    let report: DeliveryStatus;
    if (channel === "native") report = await this.deliverNative(event);
    else if (channel === "lark") report = await this.deliverLark(event, config);
    else if (channel === "command")
      report = await deliverCommand(this.directory, config.command, event, this.abort.signal);
    else {
      const hook = config.webhooks.find((item) => item.id === channel);
      if (!hook) throw new Error("通知通道不存在");
      report = await deliverWebhook(hook, event, this.abort.signal);
    }
    await this.persist([report]);
    return report;
  }
  async close(): Promise<void> {
    this.abort.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.queue.splice(0);
    this.listeners.clear();
    this.clients.clear();
    await Promise.allSettled(this.inflight);
  }
}
