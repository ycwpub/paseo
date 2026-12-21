import type { Logger } from "pino";
import { MODEL_COORDINATION_MAX_TPM_WAIT_MS } from "@getpaseo/protocol/model-coordination";

const QUOTA_WINDOW_MS = 60_000;
const QUOTA_LEASE_TTL_MS = 600_000;

export interface LocalQuotaResult {
  status: "granted" | "timeout" | "cancelled";
  leaseId?: string;
  waitedMs?: number;
}

export interface LocalLockResult {
  status: "granted" | "timeout" | "cancelled";
  token?: string;
  expiresAt?: number;
}

interface QuotaEntry {
  tokens: number;
  expiresAt: number;
}

interface QuotaWaiter {
  tokens: number;
  limit: number;
  startedAt: number;
  deadline: number;
  settled: boolean;
  cleanup?: () => void;
  finish: (result: LocalQuotaResult) => void;
}

interface QuotaGroup {
  entries: Map<string, QuotaEntry>;
  waiters: QuotaWaiter[];
}

interface LockLease {
  key: string;
  expiresAt: number;
}

interface LockWaiter {
  key: string;
  limit: number;
  ttlMs: number;
  priority: number;
  seq: number;
  startedAt: number;
  deadline: number;
  settled: boolean;
  cleanup?: () => void;
  finish: (result: LocalLockResult) => void;
}

interface LockState {
  leases: Map<string, LockLease>;
  waiters: LockWaiter[];
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  (timer as unknown as { unref?: () => void }).unref?.();
}

/** In-process quota bucket and counted concurrency lock fallback. */
export class LocalModelCoordinator {
  private readonly quotaGroups = new Map<string, QuotaGroup>();
  private readonly quotaIndex = new Map<string, { groupId: string; entry: QuotaEntry }>();
  private readonly lockStates = new Map<string, LockState>();
  private readonly lockIndex = new Map<string, LockLease>();
  private quotaTimer: ReturnType<typeof setTimeout> | null = null;
  private lockTimer: ReturnType<typeof setTimeout> | null = null;
  private quotaCounter = 0;
  private lockCounter = 0;
  private closed = false;

  constructor(private readonly logger?: Pick<Logger, "warn" | "info" | "debug">) {}

  private quotaGroup(groupId: string): QuotaGroup {
    let group = this.quotaGroups.get(groupId);
    if (!group) {
      group = { entries: new Map(), waiters: [] };
      this.quotaGroups.set(groupId, group);
    }
    return group;
  }

  private lockState(key: string): LockState {
    let state = this.lockStates.get(key);
    if (!state) {
      state = { leases: new Map(), waiters: [] };
      this.lockStates.set(key, state);
    }
    return state;
  }

  private pruneQuota(group: QuotaGroup, now: number): void {
    for (const [leaseId, entry] of group.entries) {
      if (entry.expiresAt <= now) {
        group.entries.delete(leaseId);
        this.quotaIndex.delete(leaseId);
      }
    }
  }

  private pruneLock(state: LockState, now: number): void {
    for (const [token, lease] of state.leases) {
      if (lease.expiresAt <= now) {
        state.leases.delete(token);
        this.lockIndex.delete(token);
      }
    }
  }

  private quotaUsed(group: QuotaGroup): number {
    let used = 0;
    for (const entry of group.entries.values()) used += entry.tokens;
    return used;
  }

  private grantQuota(groupId: string, group: QuotaGroup, tokens: number, now: number): string {
    this.quotaCounter += 1;
    const leaseId = `lq_${Date.now().toString(36)}_${this.quotaCounter}_${Math.random().toString(36).slice(2, 8)}`;
    const entry = { tokens, expiresAt: now + QUOTA_LEASE_TTL_MS };
    group.entries.set(leaseId, entry);
    this.quotaIndex.set(leaseId, { groupId, entry });
    return leaseId;
  }

  acquireQuota(input: {
    groupId: string;
    limitTokens: number;
    tokens: number;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<LocalQuotaResult> {
    const groupId = String(input.groupId || "");
    const limit = Math.max(1, Math.floor(Number(input.limitTokens) || 0));
    const tokens = Math.min(limit, Math.max(1, Math.ceil(Number(input.tokens) || 0)));
    const timeoutMs = Math.max(
      0,
      Math.min(MODEL_COORDINATION_MAX_TPM_WAIT_MS, Math.floor(Number(input.timeoutMs) || 0)),
    );
    if (!groupId) return Promise.resolve({ status: "timeout", waitedMs: 0 });
    if (input.signal?.aborted) return Promise.resolve({ status: "cancelled" });
    if (this.closed) return Promise.resolve({ status: "cancelled" });
    const group = this.quotaGroup(groupId);
    const now = Date.now();
    this.pruneQuota(group, now);
    if (tokens <= Math.max(0, limit - this.quotaUsed(group))) {
      return Promise.resolve({
        status: "granted",
        leaseId: this.grantQuota(groupId, group, tokens, now),
        waitedMs: 0,
      });
    }
    if (timeoutMs <= 0) return Promise.resolve({ status: "timeout", waitedMs: 0 });
    return new Promise((resolve) => {
      const waiter: QuotaWaiter = {
        tokens,
        limit,
        startedAt: now,
        deadline: now + timeoutMs,
        settled: false,
        finish: (result) => {
          if (waiter.settled) return;
          waiter.settled = true;
          waiter.cleanup?.();
          const index = group.waiters.indexOf(waiter);
          if (index >= 0) group.waiters.splice(index, 1);
          resolve(result);
        },
      };
      if (input.signal) {
        const onAbort = () =>
          waiter.finish({ status: "cancelled", waitedMs: Date.now() - waiter.startedAt });
        input.signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanup = () => input.signal?.removeEventListener("abort", onAbort);
      }
      group.waiters.push(waiter);
      this.logger?.info({ groupId, tokens, limitTokens: limit, timeoutMs }, "Local quota wait");
      this.refreshQuota();
    });
  }

  settleQuota(leaseId: string, actualTokens?: number): boolean {
    const record = this.quotaIndex.get(leaseId);
    if (!record) return false;
    const now = Date.now();
    if (typeof actualTokens === "number" && Number.isFinite(actualTokens)) {
      record.entry.tokens = Math.max(0, Math.ceil(actualTokens));
    }
    record.entry.expiresAt = now + QUOTA_WINDOW_MS;
    const group = this.quotaGroups.get(record.groupId);
    if (group && record.entry.tokens === 0) {
      group.entries.delete(leaseId);
      this.quotaIndex.delete(leaseId);
    }
    this.refreshQuota();
    return true;
  }

  releaseQuota(leaseId: string): boolean {
    const record = this.quotaIndex.get(leaseId);
    if (!record) return false;
    this.quotaGroups.get(record.groupId)?.entries.delete(leaseId);
    this.quotaIndex.delete(leaseId);
    this.refreshQuota();
    return true;
  }

  private refreshQuota(): void {
    if (this.closed) return;
    const now = Date.now();
    for (const [groupId, group] of this.quotaGroups) {
      this.pruneQuota(group, now);
      for (let i = 0; i < group.waiters.length; ) {
        const waiter = group.waiters[i];
        if (waiter.deadline <= now) {
          group.waiters.splice(i, 1);
          waiter.finish({ status: "timeout", waitedMs: now - waiter.startedAt });
          continue;
        }
        i += 1;
      }
      let used = this.quotaUsed(group);
      for (let i = 0; i < group.waiters.length; ) {
        const waiter = group.waiters[i];
        if (waiter.tokens <= Math.max(0, waiter.limit - used)) {
          group.waiters.splice(i, 1);
          const leaseId = this.grantQuota(groupId, group, waiter.tokens, now);
          used += waiter.tokens;
          waiter.finish({ status: "granted", leaseId, waitedMs: now - waiter.startedAt });
          continue;
        }
        i += 1;
      }
    }
    this.scheduleQuota(now);
  }

  private scheduleQuota(now: number): void {
    let next = Infinity;
    for (const group of this.quotaGroups.values()) {
      if (!group.waiters.length) continue;
      for (const entry of group.entries.values())
        if (entry.expiresAt < next) next = entry.expiresAt;
      for (const waiter of group.waiters) if (waiter.deadline < next) next = waiter.deadline;
    }
    if (this.quotaTimer) {
      clearTimeout(this.quotaTimer);
      this.quotaTimer = null;
    }
    if (next === Infinity) return;
    this.quotaTimer = setTimeout(
      () => {
        this.quotaTimer = null;
        this.refreshQuota();
      },
      Math.max(0, Math.min(next - now, 2_147_483_647)),
    );
    unrefTimer(this.quotaTimer);
  }

  private grantLock(state: LockState, key: string, ttlMs: number, now: number): LocalLockResult {
    this.lockCounter += 1;
    const token = `ll_${Date.now().toString(36)}_${this.lockCounter}_${Math.random().toString(36).slice(2, 10)}`;
    const lease = { key, expiresAt: now + ttlMs };
    state.leases.set(token, lease);
    this.lockIndex.set(token, lease);
    return { status: "granted", token, expiresAt: lease.expiresAt };
  }

  acquireLock(input: {
    key: string;
    limit: number;
    ttlMs: number;
    timeoutMs: number;
    priority?: number;
    signal?: AbortSignal;
  }): Promise<LocalLockResult> {
    const key = String(input.key || "");
    const limit = Math.max(1, Math.floor(Number(input.limit) || 0));
    const ttlMs = Math.max(1000, Math.floor(Number(input.ttlMs) || 600_000));
    const timeoutMs = Math.max(0, Math.floor(Number(input.timeoutMs) || 0));
    const priority = Math.max(0, Math.floor(Number(input.priority) || 0));
    if (!key) return Promise.resolve({ status: "timeout" });
    if (input.signal?.aborted) return Promise.resolve({ status: "cancelled" });
    if (this.closed) return Promise.resolve({ status: "cancelled" });
    const state = this.lockState(key);
    const now = Date.now();
    this.pruneLock(state, now);
    if (state.leases.size < limit) {
      return Promise.resolve(this.grantLock(state, key, ttlMs, now));
    }
    return new Promise((resolve) => {
      this.lockCounter += 1;
      const waiter: LockWaiter = {
        key,
        limit,
        ttlMs,
        priority,
        seq: this.lockCounter,
        startedAt: now,
        deadline: timeoutMs > 0 ? now + timeoutMs : Infinity,
        settled: false,
        finish: (result) => {
          if (waiter.settled) return;
          waiter.settled = true;
          waiter.cleanup?.();
          const index = state.waiters.indexOf(waiter);
          if (index >= 0) state.waiters.splice(index, 1);
          resolve(result);
        },
      };
      if (input.signal) {
        const onAbort = () => waiter.finish({ status: "cancelled" });
        input.signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanup = () => input.signal?.removeEventListener("abort", onAbort);
      }
      state.waiters.push(waiter);
      state.waiters.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
      this.logger?.info({ key, limit, timeoutMs }, "Local model concurrency lock wait");
      this.refreshLocks();
    });
  }

  renewLock(key: string, token: string, ttlMs: number): number | undefined {
    const lease = this.lockIndex.get(token);
    if (!lease || lease.key !== key) return undefined;
    lease.expiresAt = Date.now() + Math.max(1000, Math.floor(ttlMs));
    this.refreshLocks();
    return lease.expiresAt;
  }

  releaseLock(key: string, token: string): boolean {
    const lease = this.lockIndex.get(token);
    if (!lease || lease.key !== key) return false;
    this.lockStates.get(key)?.leases.delete(token);
    this.lockIndex.delete(token);
    this.refreshLocks();
    return true;
  }

  private refreshLocks(): void {
    if (this.closed) return;
    const now = Date.now();
    for (const [key, state] of this.lockStates) {
      this.pruneLock(state, now);
      for (let i = 0; i < state.waiters.length; ) {
        const waiter = state.waiters[i];
        if (waiter.deadline <= now) {
          state.waiters.splice(i, 1);
          waiter.finish({ status: "timeout" });
          continue;
        }
        i += 1;
      }
      for (let i = 0; i < state.waiters.length; ) {
        const waiter = state.waiters[i];
        if (state.leases.size < waiter.limit) {
          state.waiters.splice(i, 1);
          waiter.finish(this.grantLock(state, key, waiter.ttlMs, now));
          continue;
        }
        i += 1;
      }
    }
    this.scheduleLocks(now);
  }

  private scheduleLocks(now: number): void {
    let next = Infinity;
    for (const state of this.lockStates.values()) {
      if (!state.waiters.length) continue;
      for (const lease of state.leases.values()) if (lease.expiresAt < next) next = lease.expiresAt;
      for (const waiter of state.waiters) if (waiter.deadline < next) next = waiter.deadline;
    }
    if (this.lockTimer) {
      clearTimeout(this.lockTimer);
      this.lockTimer = null;
    }
    if (next === Infinity) return;
    this.lockTimer = setTimeout(
      () => {
        this.lockTimer = null;
        this.refreshLocks();
      },
      Math.max(0, Math.min(next - now, 2_147_483_647)),
    );
    unrefTimer(this.lockTimer);
  }

  close(): void {
    this.closed = true;
    if (this.quotaTimer) clearTimeout(this.quotaTimer);
    if (this.lockTimer) clearTimeout(this.lockTimer);
    this.quotaTimer = null;
    this.lockTimer = null;
    for (const group of this.quotaGroups.values()) {
      for (const waiter of group.waiters) waiter.finish({ status: "cancelled" });
    }
    for (const state of this.lockStates.values()) {
      for (const waiter of state.waiters) waiter.finish({ status: "cancelled" });
    }
  }
}
