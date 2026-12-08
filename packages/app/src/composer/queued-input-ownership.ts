/**
 * Owned queue ownership/receipt model for the composer.
 *
 * Once a host advertises `daemonQueuedInput`, the daemon's acceptance/receipt is
 * the sole delivery truth. The App may cache but must never assert queued or
 * delivered independently: daemon-owned items are excluded from the legacy local
 * auto-drain and from the manual send-now remove/reinsert path so a lost ack can
 * never double-send. Legacy provably-undelivered local entries migrate once
 * through a stable input id (the original local message id) with a frozen host
 * identity and a CAS revision; a lost enqueue reply is reconciled by that same id
 * and never retried with a fresh id.
 *
 * This module is pure and side-effect free; the daemon R3 store/service are the
 * source of truth, and this only classifies/migrates, never re-implements them.
 */

export interface QueuedInputHostIdentity {
  serverId: string;
  connectionGeneration: string;
}

export function hostIdentityKey(host: QueuedInputHostIdentity): string {
  return `${host.serverId}:${host.connectionGeneration}`;
}

export function sameHostIdentity(a: QueuedInputHostIdentity, b: QueuedInputHostIdentity): boolean {
  return a.serverId === b.serverId && a.connectionGeneration === b.connectionGeneration;
}

/** The stable daemon input id reuses the original local queue message id. */
export function stableQueuedInputId(localMessageId: string): string {
  return localMessageId;
}

export type DaemonQueuedInputStatus =
  | "queued"
  | "delivering"
  | "delivered"
  | "unknown"
  | "deleted"
  | "expired";

export type QueuedInputOwnership =
  | { kind: "local" }
  | {
      kind: "daemon";
      inputId: string;
      revision: number;
      status: DaemonQueuedInputStatus;
      host: QueuedInputHostIdentity;
    };

export function daemonOwned(input: {
  inputId: string;
  revision: number;
  status: DaemonQueuedInputStatus;
  host: QueuedInputHostIdentity;
}): QueuedInputOwnership {
  return { kind: "daemon", ...input };
}

/**
 * The sole delivery-truth boundary: a daemon-owned item must never be touched by
 * the local auto-drain or the manual send-now remove/reinsert path.
 */
export function isExcludedFromLocalDispatch(ownership: QueuedInputOwnership): boolean {
  return ownership.kind === "daemon";
}

/** Local auto-drain decision, checked once at the owning host entry. */
export function shouldAutoDrainLocally(input: {
  supportsDaemonQueuedInput: boolean;
  hasQueuedMessage: boolean;
  headIsEditing: boolean;
}): boolean {
  // A daemon-queue-capable host owns delivery; never silently fall back to local
  // auto-drain even when disconnected.
  if (input.supportsDaemonQueuedInput) return false;
  if (!input.hasQueuedMessage) return false;
  if (input.headIsEditing) return false;
  return true;
}

export type MigrationIntentState = "intended" | "accepted" | "unknown";

export interface MigrationIntent {
  localMessageId: string;
  inputId: string;
  host: QueuedInputHostIdentity;
  revision: number;
  state: MigrationIntentState;
  writtenAt: number;
}

export interface MigrationLedgerOptions {
  now?: () => number;
  maxEntries?: number;
  ttlMs?: number;
}

export type RecordIntentResult =
  | { ok: true; intent: MigrationIntent }
  | { ok: false; reason: "host-conflict" }
  | { ok: false; reason: "duplicate" };

/**
 * Bounded, TTL-pruned record of local→daemon migration intents. An intent is
 * persisted BEFORE enqueue; it becomes `accepted` only after actual daemon
 * acceptance, and a lost enqueue reply is reconciled by the SAME id (never a
 * fresh-id retry). The host identity is frozen per record so a stale response
 * from a previous host can never move another host's queue.
 */
export class MigrationLedger {
  private readonly records = new Map<string, MigrationIntent>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: MigrationLedgerOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.maxEntries = options.maxEntries ?? 256;
    this.ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1000;
  }

  recordIntent(input: {
    localMessageId: string;
    inputId: string;
    host: QueuedInputHostIdentity;
    revision: number;
  }): RecordIntentResult {
    this.prune();
    const existing = this.records.get(input.inputId);
    if (existing) {
      if (sameHostIdentity(existing.host, input.host)) return { ok: false, reason: "duplicate" };
      return { ok: false, reason: "host-conflict" };
    }
    const intent: MigrationIntent = {
      localMessageId: input.localMessageId,
      inputId: input.inputId,
      host: input.host,
      revision: input.revision,
      state: "intended",
      writtenAt: this.now(),
    };
    this.records.set(input.inputId, intent);
    this.prune();
    return { ok: true, intent };
  }

  /** Same-id reconciliation for a lost enqueue response; never a fresh-id retry. */
  reconcile(inputId: string): MigrationIntent | null {
    this.prune();
    return this.records.get(inputId) ?? null;
  }

  /** Mark migrated only after actual daemon acceptance, frozen to the host. */
  markAccepted(inputId: string, host: QueuedInputHostIdentity): void {
    const record = this.records.get(inputId);
    if (!record || !sameHostIdentity(record.host, host)) return;
    record.state = "accepted";
  }

  markUnknown(inputId: string, host: QueuedInputHostIdentity): void {
    const record = this.records.get(inputId);
    if (!record || !sameHostIdentity(record.host, host)) return;
    record.state = "unknown";
  }

  /** Drop every record for a host on host change/unmount; returns the count. */
  teardown(host: QueuedInputHostIdentity): number {
    let removed = 0;
    for (const [inputId, record] of this.records) {
      if (sameHostIdentity(record.host, host)) {
        this.records.delete(inputId);
        removed += 1;
      }
    }
    return removed;
  }

  /** Bounded count and TTL prune. */
  prune(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [inputId, record] of this.records) {
      if (record.writtenAt < cutoff) this.records.delete(inputId);
    }
    while (this.records.size > this.maxEntries) {
      const oldest = [...this.records.values()].sort((a, b) => a.writtenAt - b.writtenAt)[0];
      if (!oldest) break;
      this.records.delete(oldest.inputId);
    }
  }

  entries(): MigrationIntent[] {
    this.prune();
    return [...this.records.values()];
  }

  size(): number {
    return this.records.size;
  }
}
