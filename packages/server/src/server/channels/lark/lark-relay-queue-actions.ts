import { randomUUID } from "node:crypto";
import { LARK_RELAY_DISPATCH_TIMEOUT_MS } from "@getpaseo/client";
import { PromptAdmission } from "../../agent/prompt-admission.js";
import type {
  LarkRelayQueueAction,
  LarkRelayQueueMessageTarget,
} from "@getpaseo/protocol/messages";

interface QueuedRelay {
  agentId: string;
  botId: string;
  event: { messageId: string; text: string };
}

export interface LarkQueueClock {
  now(): number;
  schedule(callback: () => void, delayMs: number): () => void;
}

interface EditLease {
  token: string;
  expiresAt: number;
  cancelTimer(): void;
}

interface EditReservation {
  editToken?: string;
  expiresAt?: string;
}

interface QueueOptions<T extends QueuedRelay> {
  queues: Map<string, T[]>;
  serialize<R>(agentId: string, body: () => Promise<R>): Promise<R>;
  dispatch(relay: T, steer: boolean, admission?: PromptAdmission): Promise<void | "revoked">;
  isBusy(agentId: string): boolean;
  changed(): void;
  onRemoved?(relay: T): void | Promise<void>;
  clock?: LarkQueueClock;
  leaseTtlMs?: number;
}

export class LarkRelayQueueActionError extends Error {}

export class LarkRelayQueueActions<T extends QueuedRelay> {
  private readonly leases = new Map<T, EditLease>();
  private readonly expiredTokens = new Map<string, string>();
  private readonly removedMessages = new Set<string>();
  private readonly failedAdmissions = new WeakSet<T>();
  private readonly clock: LarkQueueClock;
  private readonly ttl: number;

  constructor(private readonly options: QueueOptions<T>) {
    this.ttl = options.leaseTtlMs ?? 60_000;
    this.clock = options.clock ?? {
      now: Date.now,
      schedule: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        timer.unref();
        return () => clearTimeout(timer);
      },
    };
  }

  isEditing(agentId: string, relay: T): boolean {
    return relay.agentId === agentId && this.leases.has(relay);
  }

  async mutate(agentId: string, action: LarkRelayQueueAction): Promise<EditReservation> {
    const admission = new PromptAdmission(LARK_RELAY_DISPATCH_TIMEOUT_MS);
    let saved = false;
    try {
      return await admission.wait(
        this.options.serialize(agentId, async () => {
          admission.assertActive();
          if (action.type === "reorder") {
            this.reorder(agentId, action.order);
            await this.drainLocked(agentId, admission);
            return {};
          }
          const candidate = this.options.queues
            .get(agentId)
            ?.find(
              (item) => item.botId === action.botId && item.event.messageId === action.messageId,
            );
          if (candidate) this.expireLease(candidate);
          if (
            action.type === "remove" &&
            !candidate &&
            this.removedMessages.has(this.identity(agentId, action))
          )
            return {};
          if (
            action.type === "cancel" &&
            this.expiredTokens.get(action.token) === this.identity(agentId, action)
          ) {
            await this.drainLocked(agentId, admission);
            return {};
          }
          const relay = this.find(agentId, action);
          if (!["edit", "renew"].includes(action.type)) this.failedAdmissions.delete(relay);
          this.expireLease(relay);
          if (action.type === "edit") {
            if (this.leases.has(relay))
              throw new LarkRelayQueueActionError("Message is being edited");
            return this.reserve(relay, randomUUID());
          }
          if (action.type === "remove" || action.type === "steer") {
            await this.removeOrSteerLocked(relay, action.type === "steer", admission);
            await this.drainLocked(agentId, admission);
            return {};
          }
          const lease = this.leases.get(relay);
          if (!lease || lease.token !== action.token)
            throw new LarkRelayQueueActionError("Invalid or expired edit lease");
          if (action.type === "renew") return this.reserve(relay, lease.token);
          if (action.type === "save") {
            if (!action.text.trim())
              throw new LarkRelayQueueActionError("Message text cannot be empty");
            relay.event = { ...relay.event, text: action.text };
            saved = true;
          }
          this.release(relay);
          this.options.changed();
          // The edit is saved even if starting its turn fails; the updated row remains retryable.
          if (action.type === "save") await this.drainLocked(agentId, admission).catch(() => {});
          else await this.drainLocked(agentId, admission);
          return {};
        }),
      );
    } catch (error) {
      if (saved) return {};
      throw error;
    } finally {
      admission.dispose();
    }
  }

  private async removeOrSteerLocked(
    relay: T,
    steer: boolean,
    admission: PromptAdmission,
  ): Promise<void> {
    if (this.leases.has(relay)) throw new LarkRelayQueueActionError("Message is being edited");
    if (!steer || (await this.dispatch(relay, true, admission)) === "revoked")
      await this.recordRemoval(relay);
    this.remove(relay);
  }

  private reserve(relay: T, token: string): EditReservation {
    this.release(relay);
    const expiresAt = this.clock.now() + this.ttl;
    const cancelTimer = this.clock.schedule(() => {
      void this.options
        .serialize(relay.agentId, async () => {
          if (!this.expireLease(relay)) return;
          await this.drainLocked(relay.agentId);
        })
        .catch(() => {});
    }, this.ttl);
    this.leases.set(relay, { token, expiresAt, cancelTimer });
    this.options.changed();
    return { editToken: token, expiresAt: new Date(expiresAt).toISOString() };
  }

  private async recordRemoval(relay: T): Promise<void> {
    await this.options.onRemoved?.(relay);
    this.removedMessages.add(
      this.identity(relay.agentId, {
        botId: relay.botId,
        messageId: relay.event.messageId,
      }),
    );
    if (this.removedMessages.size > 512)
      this.removedMessages.delete(this.removedMessages.values().next().value!);
  }

  private release(relay: T): void {
    this.leases.get(relay)?.cancelTimer();
    this.leases.delete(relay);
  }

  private expireLease(relay: T): boolean {
    const lease = this.leases.get(relay);
    if (!lease || lease.expiresAt > this.clock.now()) return false;
    this.expiredTokens.set(
      lease.token,
      this.identity(relay.agentId, {
        botId: relay.botId,
        messageId: relay.event.messageId,
      }),
    );
    if (this.expiredTokens.size > 512)
      this.expiredTokens.delete(this.expiredTokens.keys().next().value!);
    this.release(relay);
    this.options.changed();
    return true;
  }

  private identity(agentId: string, target: LarkRelayQueueMessageTarget): string {
    return JSON.stringify([agentId, target.botId, target.messageId]);
  }

  async drain(agentId: string): Promise<void> {
    return this.options.serialize(agentId, async () => this.drainLocked(agentId));
  }

  async resumeAfterCompletedTurn(agentId: string): Promise<void> {
    // Rollback replay may observe completion before dispatch records its failure.
    // Clear that failure and resume only after the owning mutation has settled.
    return this.options.serialize(agentId, async () => {
      const head = this.options.queues.get(agentId)?.[0];
      if (head) this.failedAdmissions.delete(head);
      await this.drainLocked(agentId);
    });
  }

  private async drainLocked(agentId: string, admission?: PromptAdmission): Promise<void> {
    while (true) {
      const relay = this.options.queues.get(agentId)?.[0];
      if (!relay) return;
      this.expireLease(relay);
      if (
        this.options.isBusy(agentId) ||
        this.isEditing(agentId, relay) ||
        this.failedAdmissions.has(relay)
      )
        return;
      admission?.assertActive();
      const result = await this.dispatch(relay, false, admission);
      if (result === "revoked") await this.recordRemoval(relay);
      this.remove(relay);
      if (result !== "revoked") return;
    }
  }

  private async dispatch(
    relay: T,
    steer: boolean,
    admission?: PromptAdmission,
  ): Promise<void | "revoked"> {
    try {
      return await this.options.dispatch(relay, steer, admission);
    } catch (error) {
      this.failedAdmissions.add(relay);
      throw error;
    }
  }

  private remove(relay: T): void {
    const queue = this.options.queues.get(relay.agentId)!;
    const index = queue.indexOf(relay);
    if (index < 0) return;
    queue.splice(index, 1);
    if (!queue.length) this.options.queues.delete(relay.agentId);
    this.release(relay);
    this.options.changed();
  }

  private find(agentId: string, target: LarkRelayQueueMessageTarget): T {
    const relay = this.options.queues
      .get(agentId)
      ?.find((item) => item.botId === target.botId && item.event.messageId === target.messageId);
    if (!relay) throw new LarkRelayQueueActionError("Message is not queued for this Agent");
    return relay;
  }

  private reorder(agentId: string, order: LarkRelayQueueMessageTarget[]): void {
    const seen = new Set<string>();
    for (const target of order) {
      const key = JSON.stringify([target.botId, target.messageId]);
      if (seen.has(key)) throw new LarkRelayQueueActionError("Duplicate message identity");
      seen.add(key);
    }
    const queue = this.options.queues.get(agentId) ?? [];
    const reordered: T[] = [];
    for (const target of order) {
      const relay = queue.find(
        (item) => item.botId === target.botId && item.event.messageId === target.messageId,
      );
      if (relay) reordered.push(relay);
    }
    for (const relay of queue) {
      if (!reordered.includes(relay)) reordered.push(relay);
    }
    if (reordered.length) this.options.queues.set(agentId, reordered);
    this.options.changed();
  }

  stop(): void {
    for (const lease of this.leases.values()) lease.cancelTimer();
    this.leases.clear();
    this.expiredTokens.clear();
    this.removedMessages.clear();
  }
}
