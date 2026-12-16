import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  originalSnapshotPage,
  originalVersion,
  requireChannelOriginalPermission,
  type ChannelOriginalsBinding,
  type ChannelOriginalsPort,
} from "../../persona-parity/channel-originals.js";
import type pino from "pino";
import type {
  WecomApplicationOptions,
  WecomBotApplication,
  WecomChannelStatus,
} from "@getpaseo/protocol/messages";
import { wecomAbortable } from "./wecom-async.js";
import { wecomApplicationErrorMessage } from "./wecom-application-errors.js";
import {
  WecomChannelStore,
  WecomUserIdSchema,
  type ConfigureWecomChannelInput,
  type WecomChannelPublicConfig,
} from "./wecom-channel-store.js";
import {
  WecomDraftStore,
  wecomApplicationSnapshot,
  type WecomApplicationJob,
} from "./wecom-drafts.js";
import type { WecomExecutionPort } from "./wecom-execution-port.js";
import type { WecomCardEvent, WecomMessage } from "./wecom-messages.js";
import {
  createWecomQrAuthorization,
  type WecomQrAuthorization,
  type WecomQrOptions,
} from "./wecom-qr-auth.js";
import { WecomRuntime } from "./wecom-runtime.js";
import { WecomTransport, type WecomTransportOptions } from "./wecom-transport.js";
import { wecomStreamExceedsLimit } from "./wecom-protocol.js";

function configRevision(config: WecomChannelPublicConfig | null): string {
  return JSON.stringify(
    config && Object.fromEntries(Object.entries(config).sort(([a], [b]) => a.localeCompare(b))),
  );
}
function executionFields(input: WecomApplicationOptions): WecomApplicationOptions {
  return Object.fromEntries(
    Object.entries(input).filter(
      ([key, value]) =>
        ["name", "projectId", "provider", "model", "modeId", "thinkingOptionId", "cwd"].includes(
          key,
        ) && value !== undefined,
    ),
  );
}
export interface WecomChannelServiceOptions {
  store: WecomChannelStore;
  paseoHome: string;
  logger: pino.Logger;
  execution: WecomExecutionPort;
  onChanged?: () => void;
  routeMessage?: (
    message: WecomMessage,
    transport: WecomTransport,
    isCurrent: () => boolean,
  ) => Promise<boolean>;
  routeCard?: (event: WecomCardEvent, transport: WecomTransport) => Promise<void>;
  now?: () => number;
  authorize?: (options: WecomQrOptions) => Promise<WecomQrAuthorization>;
  transportOptions?: Partial<
    Omit<
      WecomTransportOptions,
      "botId" | "secret" | "onMessage" | "onCardEvent" | "onState" | "onTerminal"
    >
  >;
  createTransport?: (options: WecomTransportOptions) => WecomTransport;
  pairingTimeoutMs?: number;
  permissionTimeoutMs?: number;
}
/** Backend-only orchestration. The caller authenticates actor and supplies live management authority. */
export class WecomChannelService {
  onChanged?: () => void;
  routeMessage?: WecomChannelServiceOptions["routeMessage"];
  routeCard?: WecomChannelServiceOptions["routeCard"];
  onExecutionChanged?: () => Promise<void>;
  private readonly drafts: WecomDraftStore;
  private readonly runtime: WecomRuntime;
  private readonly jobs = new Map<string, WecomApplicationJob>();
  private readonly temporary = new Map<string, WecomTransport>();
  private connection?: WecomTransport;
  private readonly originals = new Map<
    string,
    {
      message: WecomMessage;
      transport: WecomTransport;
      revision: string;
      at: number;
    }
  >();
  private initialization: Promise<void> = Promise.resolve();
  private storageInitialization?: Promise<void>;
  private readonly lifecycle = new AbortController();
  private stopped = false;
  private status: WecomChannelStatus = {
    state: "unconfigured",
    message: "WeCom is not configured.",
    error: null,
    botId: null,
  };
  constructor(private readonly options: WecomChannelServiceOptions) {
    this.onChanged = options.onChanged;
    this.routeMessage = options.routeMessage;
    this.routeCard = options.routeCard;
    this.drafts = new WecomDraftStore(options.paseoHome);
    this.runtime = new WecomRuntime({
      ...options,
      now: () => this.now(),
      isCurrent: (transport) => this.connection === transport,
      onDeliveryError: (code) => {
        this.status = {
          ...this.status,
          error: code,
          message: "WeCom reply delivery is unknown; it will not be resent.",
        };
        this.changed();
      },
    });
  }
  private now(): number {
    return (this.options.now ?? Date.now)();
  }
  async sendScheduledText(input: {
    chatId: string;
    text: string;
    requestId: string;
  }): Promise<{ messageId: null }> {
    const config = this.options.store.getConfig();
    if (this.stopped || !config?.enabled) throw new Error("企业微信机器人未启用");
    const connection = this.connection;
    if (!connection?.isConnected) throw new Error("企业微信机器人未连接");
    await connection.sendMessage(input.requestId, input.chatId, input.text);
    return { messageId: null };
  }
  private changed(): void {
    try {
      this.onChanged?.();
    } catch {
      /* Observers have no authority. */
    }
  }
  private setStatus(
    state: WecomChannelStatus["state"],
    message: string,
    error: string | null = null,
  ): void {
    this.status = { state, message, error, botId: this.options.store.getConfig()?.botId ?? null };
    this.changed();
  }
  getStatus(): WecomChannelStatus {
    return { ...this.status };
  }
  /** Callback originals only. This native bot transport does not provide remote history or arbitrary-chat send. */
  createOriginalsPort(input: {
    binding: ChannelOriginalsBinding;
    conversationId: string;
  }): ChannelOriginalsPort {
    const { binding, conversationId } = input;
    const revision = this.revision();
    const secret = this.options.store.getSecret();
    const assertCurrent = () => {
      const config = this.options.store.getConfig();
      if (
        this.stopped ||
        !binding.allows("daemon.read") ||
        !conversationId ||
        !binding.credentialRef ||
        !config?.enabled ||
        config.botId !== binding.account ||
        config.ownerUserId !== binding.actorId ||
        config.verifiedAt === undefined ||
        !config.allowedUsers?.includes(binding.actorId) ||
        revision !== this.revision() ||
        !secret ||
        secret !== this.options.store.getSecret() ||
        !this.connection?.isConnected
      )
        throw new Error("Original WeCom live owner authority is required");
    };
    const current = (entry: { transport: WecomTransport; revision: string; at: number }) =>
      entry.transport === this.connection &&
      entry.revision === revision &&
      this.now() - entry.at < 300000;
    assertCurrent();
    return {
      kind: "wecom",
      account: binding.account,
      actorId: binding.actorId,
      senderId: `wecom-bot:${binding.account}`,
      assertCurrent,
      capabilities: ["read"],
      readOriginals: async (request) => {
        assertCurrent();
        const originals = [...this.originals.values()]
          .filter((entry) => current(entry) && entry.message.conversationId === conversationId)
          .map(({ message, at }) => {
            const raw = z.record(z.string(), z.json()).parse(message.rawMessage);
            return {
              id: message.messageId,
              version: originalVersion(raw),
              changedAt: at,
              body: message.text,
              raw,
              sourceUrl: `wecom://message/${encodeURIComponent(message.messageId)}?conversationId=${encodeURIComponent(conversationId)}`,
              sender: message.userId,
              threadId: message.conversationId,
              attachments: [],
            };
          });
        return originalSnapshotPage(
          originals,
          request,
          JSON.stringify([binding.account, binding.actorId, conversationId]),
        );
      },
      prepare: async (request) => {
        assertCurrent();
        const source = this.originals.get(request.item.source.item);
        if (
          !source ||
          !current(source) ||
          source.message.conversationId !== conversationId ||
          originalVersion(source.message.rawMessage) !== request.expectedVersion
        )
          throw new Error("Original WeCom source is stale");
        const target =
          request.kind === "reply"
            ? source
            : [...this.originals.values()].findLast(
                (entry) =>
                  current(entry) &&
                  entry.message.conversationId === request.destination &&
                  entry.message.userId === binding.actorId,
              );
        if (!target || wecomStreamExceedsLimit(request.body))
          throw new Error("Original WeCom callback target is unavailable");
        return {
          dispatch: async (guard) => {
            const assertPermission = await requireChannelOriginalPermission(
              binding,
              { kind: "wecom", senderId: `wecom-bot:${binding.account}` },
              request,
              assertCurrent,
            );
            assertPermission();
            if (
              !binding.allows("daemon.manage") ||
              !current(source) ||
              !current(target) ||
              this.originals.get(source.message.messageId) !== source ||
              this.originals.get(target.message.messageId) !== target
            )
              throw new Error("Original WeCom send authority or callback is stale");
            guard();
            await target.transport.reply(target.message.requestId, request.body);
            // Native ACKs identify the original callback, not a fabricated remote message ID.
            return `wecom-ack:${target.message.requestId}`;
          },
        };
      },
    };
  }
  private captureOriginal(message: WecomMessage, transport: WecomTransport): void {
    const config = this.options.store.getConfig();
    if (
      this.stopped ||
      !transport.isConnected ||
      !config?.enabled ||
      config.botId !== message.botId ||
      !this.isOwned(config) ||
      !config.allowedUsers?.includes(message.userId) ||
      !message.rawMessage
    )
      return;
    const prior = this.originals.get(message.messageId);
    if (
      prior &&
      prior.transport === transport &&
      originalVersion(prior.message.rawMessage) === originalVersion(message.rawMessage)
    )
      return;
    if (!prior && this.originals.size >= 1000)
      this.originals.delete(this.originals.keys().next().value!);
    this.originals.set(message.messageId, {
      message: { ...message, rawMessage: structuredClone(message.rawMessage) },
      transport,
      revision: this.revision(),
      at: this.now(),
    });
  }
  private async dispatchMessage(message: WecomMessage, transport: WecomTransport): Promise<void> {
    if (this.connection !== transport) return;
    this.captureOriginal(message, transport);
    if (await this.routeMessage?.(message, transport, () => this.connection === transport)) return;
    if (this.connection === transport) await this.runtime.message(message, transport);
  }
  private async dispatchCard(event: WecomCardEvent, transport: WecomTransport): Promise<void> {
    if (this.connection !== transport) return;
    await this.routeCard?.(event, transport);
    if (this.connection === transport) await this.runtime.card(event, transport);
  }
  private revision(): string {
    return configRevision(this.options.store.getConfig());
  }
  private isOwned(config: WecomChannelPublicConfig): boolean {
    return Boolean(config.ownerUserId && config.verifiedAt !== undefined);
  }
  private createTransport(
    botId: string,
    secret: string,
    onMessage: (message: WecomMessage) => void | Promise<void>,
    onCardEvent: (event: WecomCardEvent) => void | Promise<void>,
    isLive: () => boolean,
    onTerminal?: (code: string) => void,
  ): WecomTransport {
    return (this.options.createTransport ?? ((options) => new WecomTransport(options)))({
      ...this.options.transportOptions,
      botId,
      secret,
      now: () => this.now(),
      onMessage,
      onCardEvent,
      onState: (state) => {
        if (!isLive()) return;
        if (state !== "connected") this.originals.clear();
        if (state === "connected") this.setStatus("connected", "WeCom is connected.");
        else if (state === "reconnecting") this.setStatus("reconnecting", "WeCom is reconnecting.");
        else if (state === "connecting") this.setStatus("connecting", "Connecting to WeCom.");
      },
      onTerminal: (code) => {
        if (isLive()) this.setStatus("failed", "WeCom connection failed.", code);
        onTerminal?.(code);
      },
    });
  }
  initialize(): Promise<void> {
    const pending = this.initialization.then(() => this.initializeConnection());
    this.initialization = pending.catch(() => {});
    return pending;
  }
  private initializeStorage(): Promise<void> {
    return (this.storageInitialization ??= this.loadStorage());
  }
  private async loadStorage(): Promise<void> {
    await Promise.all([this.drafts.initialize(), this.runtime.initialize()]);
    for (const receipt of this.drafts.list()) {
      if (this.stopped) return;
      if (!["failed", "cancelled", "expired", "completed"].includes(receipt.snapshot.status)) {
        const old = receipt.generation++;
        receipt.snapshot = {
          ...receipt.snapshot,
          status: "failed",
          error: "wecom_application_interrupted",
          message: "Application interrupted. Retry to continue this bot.",
          qrUrl: null,
          pairingCode: null,
          expiresAt: null,
          retryable: true,
        };
        await this.drafts.write(receipt, old, () => {
          if (this.stopped) throw new Error("wecom_stale_generation");
        });
      }
      const job = { receipt, abort: new AbortController(), canManage: () => false };
      this.jobs.set(receipt.snapshot.id, job);
      this.armExpiry(job);
      this.expire(job);
      await this.reconcile(job);
    }
  }
  private ownsInitializedConnection(transport: WecomTransport, revision: string): boolean {
    return !this.stopped && revision === this.revision() && this.connection === transport;
  }
  private canInitializeConnection(revision: string): boolean {
    return (
      !this.stopped && revision === this.revision() && !this.connection && !this.temporary.size
    );
  }
  private async initializeConnection(): Promise<void> {
    if (this.stopped) return;
    await this.initializeStorage();
    if (this.stopped) return;
    const config = this.options.store.getConfig();
    if (!config) {
      this.setStatus("unconfigured", "WeCom is not configured.");
      return;
    }
    if (!config.enabled) {
      this.setStatus("disabled", "WeCom is disabled.");
      return;
    }
    if (!this.isOwned(config)) {
      this.setStatus("needs_pairing", "Pair the existing bot before using it.");
      return;
    }
    if (this.connection || this.temporary.size) return;
    const revision = this.revision();
    let owned: WecomTransport | undefined;
    try {
      await wecomAbortable(this.options.execution.validate(config), this.lifecycle.signal);
      if (!this.canInitializeConnection(revision)) return;
      const secret = this.options.store.getSecret();
      if (!secret) throw new Error("wecom_secret_required");
      const transport = this.createTransport(
        config.botId,
        secret,
        (message) => this.dispatchMessage(message, transport),
        (event) => this.dispatchCard(event, transport),
        () => this.connection === transport,
        () => {
          if (this.connection !== transport) return;
          this.connection = undefined;
          this.runtime.abortTurns();
        },
      );
      owned = transport;
      this.connection = transport;
      this.setStatus("connecting", "Connecting to WeCom.");
      await transport.start();
      if (!this.ownsInitializedConnection(transport, revision)) {
        if (this.connection === transport) this.connection = undefined;
        await transport.stop();
        return;
      }
      this.setStatus("connected", "WeCom is connected.");
    } catch {
      if (!this.stopped && revision === this.revision() && (!owned || this.connection === owned))
        this.setStatus("failed", "WeCom could not connect.", "wecom_connection_failed");
      if (owned) {
        if (this.connection === owned) this.connection = undefined;
        await owned.stop();
      }
    }
  }
  private validateConfiguration(
    input: ConfigureWecomChannelInput,
    current: WecomChannelPublicConfig | null,
  ): void {
    if (
      (input.ownerUserId !== undefined && input.ownerUserId !== current?.ownerUserId) ||
      (input.verifiedAt !== undefined && input.verifiedAt !== current?.verifiedAt)
    ) {
      throw new Error("wecom_owner_proof_required");
    }
    // Validate before invalidating any owned connection or active draft.
    if (
      input.botId?.trim() &&
      current?.botId &&
      input.botId.trim() !== current.botId &&
      !input.secret?.trim()
    ) {
      throw new Error("wecom_new_secret_required");
    }
    if (input.allowedUsers)
      for (const user of input.allowedUsers) {
        if (!WecomUserIdSchema.safeParse(user).success)
          throw new Error("wecom_invalid_allowed_users");
      }
  }
  async configure(
    input: ConfigureWecomChannelInput,
    canManage: () => boolean = () => true,
  ): Promise<WecomChannelPublicConfig> {
    const check = () => {
      let permitted = false;
      try {
        permitted = canManage();
      } catch {
        /* A broken authority source denies management. */
      }
      if (this.stopped || !permitted) throw new Error("wecom_management_required");
    };
    check();
    const current = this.options.store.getConfig();
    this.validateConfiguration(input, current);
    for (const job of this.jobs.values()) {
      if (job.running) {
        await this.cancelApplication(job.receipt.snapshot.id, job.receipt.actor);
        check();
      }
    }
    check();
    const config = this.options.store.configure(input);
    this.changed();
    if (configRevision(current) !== configRevision(config)) {
      this.runtime.invalidateBindings();
      await this.onExecutionChanged?.();
      check();
    }
    if (JSON.stringify(current?.allowedUsers ?? []) !== JSON.stringify(config.allowedUsers ?? []))
      this.runtime.abortTurns();
    const reconnect =
      current?.botId !== config.botId || input.secret !== undefined || !config.enabled;
    if (reconnect) {
      this.runtime.abortTurns();
      const connection = this.connection;
      this.connection = undefined;
      await connection?.stop();
      check();
    }
    await this.initialize();
    check();
    return config;
  }
  async remove(canManage: () => boolean): Promise<void> {
    if (!canManage()) throw new Error("wecom_management_required");
    for (const job of this.jobs.values()) {
      if (job.receipt.snapshot.status === "completed") continue;
      await this.cancelApplication(job.receipt.snapshot.id, job.receipt.actor);
      if (!canManage()) throw new Error("wecom_management_required");
    }
    await this.configure({ enabled: false }, canManage);
    if (!canManage()) throw new Error("wecom_management_required");
    this.runtime.invalidateBindings();
    this.options.store.clear();
    await this.initialize();
  }
  private load(id: string, actor: string): WecomApplicationJob {
    const job = this.jobs.get(id);
    if (!job || job.receipt.actor !== actor) throw new Error("wecom_application_not_found");
    this.expire(job);
    return job;
  }
  private async reconcile(job: WecomApplicationJob): Promise<void> {
    const receipt = job.receipt;
    if (
      receipt.snapshot.saved ||
      !receipt.plannedConfig ||
      !receipt.credentials ||
      !receipt.proof ||
      receipt.plannedConfig !== this.revision() ||
      receipt.credentials.secret !== this.options.store.getSecret() ||
      ["cancelled", "expired", "completed"].includes(receipt.snapshot.status)
    )
      return;
    receipt.committedConfig = receipt.plannedConfig;
    await this.patch(job, { saved: true, ownerUserId: receipt.proof.userId }, false);
  }
  private armExpiry(job: WecomApplicationJob): void {
    clearTimeout(job.expiration);
    job.expiration = setTimeout(
      () => this.expire(job),
      Math.max(1, job.receipt.resumeUntil - this.now()),
    );
    job.expiration.unref();
  }
  private expire(job: WecomApplicationJob): void {
    if (
      this.now() < job.receipt.resumeUntil ||
      ["completed", "cancelled", "expired"].includes(job.receipt.snapshot.status)
    )
      return;
    job.abort.abort();
    job.receipt.generation++;
    job.receipt.snapshot = {
      ...job.receipt.snapshot,
      status: "expired",
      retryable: false,
      pairingCode: null,
      qrUrl: null,
      expiresAt: null,
      error: "wecom_application_expired",
      message: "WeCom application expired.",
    };
    delete job.receipt.credentials;
    delete job.receipt.proof;
    void this.drafts.remove(job.receipt.snapshot.id).catch(() => {});
    clearTimeout(job.expiration);
    const transport = this.temporary.get(job.receipt.snapshot.id);
    this.temporary.delete(job.receipt.snapshot.id);
    void transport?.stop();
    this.changed();
  }
  getApplication(id: string, actor: string): WecomBotApplication {
    const snapshot = wecomApplicationSnapshot(this.load(id, actor));
    return snapshot.error
      ? { ...snapshot, message: wecomApplicationErrorMessage(snapshot.error) }
      : snapshot;
  }
  private checkManagement(actor: string, canManage: () => boolean): void {
    let permitted = false;
    try {
      permitted = canManage();
    } catch {
      /* Broken authority sources deny management. */
    }
    if (this.stopped || !actor || !permitted) throw new Error("wecom_management_required");
  }
  async apply(
    input: WecomApplicationOptions,
    actor: string,
    canManage: () => boolean = () => true,
  ): Promise<WecomBotApplication> {
    this.checkManagement(actor, canManage);
    await this.initializeStorage();
    this.checkManagement(actor, canManage);
    const config = this.options.store.getConfig();
    if (config && !input.existing) throw new Error("wecom_bot_already_configured");
    if (input.existing && (!config?.botId || !this.options.store.getSecret()))
      throw new Error("wecom_existing_bot_required");
    if (config && input.existing && this.isOwned(config))
      throw new Error("wecom_bot_already_owned");
    // Resume this administrator's durable application; retained credentials skip QR creation.
    const pending = this.drafts
      .list()
      .find(
        (receipt) =>
          receipt.resumeUntil > this.now() &&
          !["completed", "cancelled", "expired"].includes(receipt.snapshot.status),
      );
    if (pending) {
      if (pending.actor !== actor) throw new Error("wecom_application_resume_required");
      return this.resumeApplication(pending.snapshot.id, actor, canManage);
    }
    if (
      [...this.jobs.values()].some(
        (job) => job.running || job.receipt.snapshot.status === "starting",
      )
    )
      throw new Error("wecom_application_busy");
    const id = `wecom-${randomUUID()}`;
    const job: WecomApplicationJob = {
      abort: new AbortController(),
      canManage,
      receipt: {
        version: 1,
        actor,
        generation: 1,
        resumeUntil: this.now() + 86400000,
        input: { ...input },
        baseConfig: this.revision(),
        snapshot: {
          id,
          status: "starting",
          qrUrl: null,
          expiresAt: null,
          pairingCode: null,
          botId: config?.botId ?? null,
          ownerUserId: null,
          saved: false,
          retryable: false,
          message: "Validating local execution options.",
          error: null,
        },
        ...(input.existing && config
          ? { credentials: { botId: config.botId, secret: this.options.store.getSecret()! } }
          : {}),
      },
    };
    this.jobs.set(id, job);
    this.armExpiry(job);
    try {
      await this.drafts.write(job.receipt, undefined, () => this.checkLive(job, 1));
      this.check(job, 1);
    } catch (error) {
      clearTimeout(job.expiration);
      this.jobs.delete(id);
      await this.drafts.remove(id);
      throw error;
    }
    this.launch(job);
    return wecomApplicationSnapshot(job);
  }
  private async resumeApplication(
    id: string,
    actor: string,
    canManage: () => boolean,
  ): Promise<WecomBotApplication> {
    const snapshot = this.getApplication(id, actor);
    if (snapshot.status === "failed" && snapshot.retryable)
      return this.retryApplication(id, actor, canManage);
    return snapshot;
  }
  private check(job: WecomApplicationJob, generation: number): void {
    const receipt = this.drafts.read(job.receipt.snapshot.id);
    if (!receipt || receipt.generation !== generation || receipt.actor !== job.receipt.actor)
      throw new Error("wecom_stale_generation");
    this.checkLive(job, generation);
    if ((job.receipt.committedConfig ?? job.receipt.baseConfig) !== this.revision())
      throw new Error("wecom_configuration_changed");
  }
  private checkLive(job: WecomApplicationJob, generation: number): void {
    this.expire(job);
    if (this.stopped || job.abort.signal.aborted || job.receipt.generation !== generation)
      throw new Error("wecom_stale_generation");
    if (!this.canManage(job)) throw new Error("wecom_management_revoked");
  }
  private canManage(job: WecomApplicationJob): boolean {
    try {
      return job.canManage();
    } catch {
      return false;
    }
  }
  private async patch(
    job: WecomApplicationJob,
    patch: Partial<WecomBotApplication>,
    requireAuthority = true,
  ): Promise<void> {
    const generation = job.receipt.generation;
    const next = { ...job.receipt, snapshot: { ...job.receipt.snapshot, ...patch } };
    const check = () => {
      if (requireAuthority) this.checkLive(job, generation);
      else if (this.stopped || job.receipt.generation !== generation || job.abort.signal.aborted)
        throw new Error("wecom_stale_generation");
    };
    await this.drafts.write(next, generation, check);
    check();
    job.receipt = next;
    this.changed();
  }
  private launch(job: WecomApplicationJob): void {
    const generation = job.receipt.generation;
    const authorityTimer = setInterval(() => {
      if (
        job.receipt.generation === generation &&
        !job.abort.signal.aborted &&
        job.receipt.snapshot.status !== "completed" &&
        !this.canManage(job)
      ) {
        void this.cancelApplication(job.receipt.snapshot.id, job.receipt.actor).catch(() => {});
      }
    }, 250);
    authorityTimer.unref();
    job.running = this.run(job, generation)
      .catch(async (error: unknown) => {
        if (job.receipt.generation !== generation || job.abort.signal.aborted) return;
        if (!this.canManage(job)) {
          await this.cancelApplication(job.receipt.snapshot.id, job.receipt.actor);
          return;
        }
        const code =
          error instanceof Error && /^wecom_[a-z_]+$/.test(error.message)
            ? error.message
            : "wecom_application_failed";
        try {
          await this.patch(job, {
            status: code.includes("expired") ? "expired" : "failed",
            error: code,
            message: job.receipt.snapshot.saved
              ? "配置已保存，请重试此任务重新连接机器人"
              : wecomApplicationErrorMessage(code),
            retryable: !code.includes("expired"),
            qrUrl: null,
            pairingCode: null,
            expiresAt: null,
          });
          if (job.receipt.snapshot.saved)
            this.setStatus(
              "failed",
              "Configuration saved, but WeCom is not ready. Retry this bot.",
              code,
            );
        } catch {
          /* Preserve the last durable draft rather than overwriting a newer generation. */
        }
      })
      .finally(() => {
        clearInterval(authorityTimer);
        if (job.receipt.generation === generation) job.running = undefined;
      });
  }
  private async run(job: WecomApplicationJob, generation: number): Promise<void> {
    const check = () => this.check(job, generation);
    const signal = job.abort.signal;
    check();
    const validated = await wecomAbortable(
      this.options.execution.validate(job.receipt.input),
      signal,
    );
    check();
    job.receipt.input = validated;
    await this.patch(job, {});
    if (job.receipt.snapshot.saved && this.connection?.isConnected) {
      check();
      await this.patch(job, {
        status: "completed",
        error: null,
        retryable: false,
        message: "WeCom bot connected and ready.",
      });
      delete job.receipt.credentials;
      delete job.receipt.proof;
      await this.drafts.remove(job.receipt.snapshot.id);
      clearTimeout(job.expiration);
      return;
    }
    if (job.receipt.snapshot.saved && this.connection)
      throw new Error("wecom_connection_in_progress");
    if (!job.receipt.credentials) {
      const qr = await wecomAbortable(
        (this.options.authorize ?? createWecomQrAuthorization)({ signal, now: () => this.now() }),
        signal,
      );
      try {
        check();
        await this.patch(job, {
          status: "waiting_scan",
          qrUrl: qr.authUrl,
          expiresAt: qr.expiresAt,
          retryable: true,
          message: "Scan the official WeCom QR code.",
        });
        const credentials = await wecomAbortable(qr.waitForCredentials(), signal);
        check();
        job.receipt.credentials = credentials;
        await this.patch(job, {
          status: "verifying",
          botId: credentials.botId,
          qrUrl: null,
          expiresAt: null,
          retryable: true,
        });
      } finally {
        qr.cancel();
      }
    }
    check();
    const { botId, secret } = job.receipt.credentials!;
    let paired = job.receipt.snapshot.saved;
    let live = false;
    let resolveProof!: (userId: string) => void;
    let rejectProof!: (error: unknown) => void;
    const proof = new Promise<string>((resolve, reject) => {
      resolveProof = resolve;
      rejectProof = reject;
    });
    void proof.catch(() => {});
    let challenge: string | null = null;
    let deadline = 0;
    const transport = this.createTransport(
      botId,
      secret,
      async (message) => {
        if (live) {
          if (this.connection === transport) return this.dispatchMessage(message, transport);
          return;
        }
        try {
          check();
        } catch (error) {
          rejectProof(error);
          return;
        }
        if (
          paired ||
          !challenge ||
          this.now() >= deadline ||
          message.botId !== botId ||
          message.chatType !== "single" ||
          !message.pureText ||
          message.text !== challenge ||
          !WecomUserIdSchema.safeParse(message.userId).success
        )
          return;
        try {
          if (!(await this.runtime.consumePairing(message))) return;
          check();
          if (paired || !challenge || this.now() >= deadline || !transport.isConnected) return;
        } catch (error) {
          rejectProof(error);
          return;
        }
        paired = true;
        challenge = null;
        resolveProof(message.userId);
      },
      (event) => {
        if (live && this.connection === transport) return this.dispatchCard(event, transport);
      },
      () => live && this.connection === transport,
      (code) => {
        if (!live) rejectProof(new Error(code));
        else if (this.connection === transport) {
          this.connection = undefined;
          this.runtime.abortTurns();
        }
      },
    );
    this.temporary.set(job.receipt.snapshot.id, transport);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await this.patch(job, {
        status: job.receipt.snapshot.saved ? "connecting" : "verifying",
        pairingCode: null,
      });
      await wecomAbortable(transport.start(), signal);
      check();
      if (!job.receipt.snapshot.saved) {
        const timeout = Math.min(this.options.pairingTimeoutMs ?? 120000, 120000);
        deadline = this.now() + timeout;
        challenge = `PASEO-ID-${randomBytes(16).toString("hex").toUpperCase()}`;
        await this.patch(job, {
          status: "needs_pairing",
          pairingCode: challenge,
          expiresAt: deadline,
          message: "Send this exact code in a private text chat with the bot.",
        });
        const expired = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("wecom_pairing_timeout")), timeout);
        });
        const userId = await wecomAbortable(Promise.race([proof, expired]), signal);
        check();
        clearTimeout(timer);
        if (!transport.isConnected) throw new Error("wecom_disconnected");
        job.receipt.proof = { userId, verifiedAt: this.now() };
        await this.patch(job, {
          status: "saving",
          pairingCode: null,
          expiresAt: null,
          ownerUserId: userId,
          message: "Identity verified. Saving configuration.",
        });
        check();
        const fields = executionFields(job.receipt.input);
        const commit = {
          ...fields,
          botId,
          secret,
          enabled: true,
          ownerUserId: userId,
          allowedUsers: [userId],
          verifiedAt: job.receipt.proof.verifiedAt,
        };
        job.receipt.plannedConfig = configRevision({
          ...this.options.store.getConfig(),
          ...fields,
          botId,
          enabled: true,
          hasSecret: true,
          ownerUserId: userId,
          allowedUsers: [userId],
          verifiedAt: job.receipt.proof.verifiedAt,
        });
        await this.patch(job, {});
        check();
        this.options.store.configure(commit);
        job.receipt.committedConfig = this.revision();
        await this.patch(job, {
          saved: true,
          status: "connecting",
          message: "Configuration saved. Checking readiness.",
        });
      }
      check();
      await wecomAbortable(this.options.execution.validate(job.receipt.input), signal);
      check();
      if (!transport.isConnected) throw new Error("wecom_disconnected");
      if (this.connection && this.connection !== transport)
        throw new Error("wecom_connection_in_progress");
      this.connection = transport;
      live = true;
      this.temporary.delete(job.receipt.snapshot.id);
      this.setStatus("connected", "WeCom is connected.");
      await this.patch(job, {
        status: "completed",
        error: null,
        retryable: false,
        pairingCode: null,
        expiresAt: null,
        message: "WeCom bot connected and ready.",
      });
      delete job.receipt.credentials;
      delete job.receipt.proof;
      await this.drafts.remove(job.receipt.snapshot.id);
      clearTimeout(job.expiration);
    } catch (error) {
      live = false;
      if (this.connection === transport) this.connection = undefined;
      this.temporary.delete(job.receipt.snapshot.id);
      await transport.stop();
      throw error;
    } finally {
      clearTimeout(timer);
      challenge = null;
    }
  }
  async cancelApplication(id: string, actor: string): Promise<WecomBotApplication> {
    await this.initializeStorage();
    const job = this.load(id, actor);
    if (job.receipt.snapshot.status === "completed") throw new Error("wecom_application_completed");
    job.abort.abort();
    job.receipt.generation++;
    job.receipt.snapshot = {
      ...job.receipt.snapshot,
      status: "cancelled",
      pairingCode: null,
      qrUrl: null,
      expiresAt: null,
      retryable: false,
      message: "Local application cancelled. Any created platform bot is retained.",
      error: null,
    };
    delete job.receipt.credentials;
    delete job.receipt.proof;
    await this.drafts.remove(id);
    clearTimeout(job.expiration);
    const transport = this.temporary.get(id);
    this.temporary.delete(id);
    await transport?.stop();
    this.changed();
    return wecomApplicationSnapshot(job);
  }
  async retryApplication(
    id: string,
    actor: string,
    canManage: () => boolean = () => true,
  ): Promise<WecomBotApplication> {
    await this.initializeStorage();
    const job = this.load(id, actor);
    await this.reconcile(job);
    if (!canManage() || this.stopped) throw new Error("wecom_management_required");
    if (job.receipt.snapshot.status === "completed") throw new Error("wecom_application_completed");
    const refresh =
      job.receipt.snapshot.status === "waiting_scan" &&
      !job.receipt.credentials &&
      !job.receipt.snapshot.saved;
    if (!refresh && !job.receipt.snapshot.retryable)
      throw new Error("wecom_application_not_retryable");
    if ((job.running && !refresh) || job.receipt.snapshot.status === "starting")
      throw new Error("wecom_application_busy");
    job.abort.abort();
    const generation = job.receipt.generation++;
    job.abort = new AbortController();
    job.canManage = canManage;
    job.receipt.snapshot = {
      ...job.receipt.snapshot,
      status: "starting",
      message: "正在续办原申请并检查配置",
      retryable: false,
      error: null,
      pairingCode: null,
      qrUrl: null,
      expiresAt: null,
    };
    await this.persistRetry(job, generation);
    this.launch(job);
    return wecomApplicationSnapshot(job);
  }
  private async persistRetry(job: WecomApplicationJob, previousGeneration: number): Promise<void> {
    const generation = previousGeneration + 1;
    try {
      await this.drafts.write(job.receipt, previousGeneration, () =>
        this.checkLive(job, generation),
      );
      this.check(job, generation);
    } catch (error) {
      if (job.receipt.generation === generation && !this.canManage(job))
        await this.cancelApplication(job.receipt.snapshot.id, job.receipt.actor);
      throw error;
    }
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.originals.clear();
    this.lifecycle.abort();
    this.runtime.stop();
    for (const job of this.jobs.values()) {
      job.abort.abort();
      clearTimeout(job.expiration);
    }
    const owned = [...this.temporary.values(), ...(this.connection ? [this.connection] : [])];
    this.connection = undefined;
    this.temporary.clear();
    await Promise.all(owned.map((transport) => transport.stop()));
    await Promise.allSettled([...this.jobs.values()].flatMap((job) => job.running ?? []));
    await Promise.allSettled([this.storageInitialization, this.initialization]);
    await Promise.all([this.drafts.flush(), this.runtime.flush()]);
  }
}
