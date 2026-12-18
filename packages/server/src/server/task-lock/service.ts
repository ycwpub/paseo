import { randomUUID } from "node:crypto";
import { DEFAULT_TASK_LOCK_TTL_SECONDS } from "@getpaseo/protocol/task-lock";

export interface TaskLockRecord {
  key: string;
  token: string;
  owner: string | null;
  ttlMs: number;
  acquiredAt: number;
  expiresAt: number;
}

export interface PublicTaskLockRecord {
  key: string;
  owner: string | null;
  ttlMs: number;
  acquiredAt: number;
  expiresAt: number;
}

export interface AcquireTaskLockInput {
  key: string;
  ttlMs?: number;
  owner?: string | null;
}

export type AcquireTaskLockResult =
  | { acquired: true; lock: TaskLockRecord }
  | { acquired: false; lock: PublicTaskLockRecord | null };

export interface TaskLockServiceOptions {
  now?: () => number;
}

const DEFAULT_TTL_MS = DEFAULT_TASK_LOCK_TTL_SECONDS * 1000;

export class TaskLockService {
  private readonly locks = new Map<string, TaskLockRecord>();
  private readonly now: () => number;

  constructor(options: TaskLockServiceOptions = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  acquire(input: AcquireTaskLockInput): AcquireTaskLockResult {
    const key = input.key.trim();
    if (!key) {
      throw new Error("Task lock key is required");
    }
    const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS;
    if (!Number.isInteger(ttlMs) || ttlMs <= 0) {
      throw new Error("Task lock ttlMs must be a positive integer");
    }
    const now = this.now();
    const existing = this.locks.get(key);
    if (existing && existing.expiresAt > now) {
      return { acquired: false, lock: toPublicLock(existing) };
    }
    if (existing) {
      this.locks.delete(key);
    }
    const lock: TaskLockRecord = {
      key,
      token: randomUUID(),
      owner: input.owner?.trim() || null,
      ttlMs,
      acquiredAt: now,
      expiresAt: now + ttlMs,
    };
    this.locks.set(key, lock);
    return { acquired: true, lock };
  }

  renew(key: string, token: string, ttlMs?: number): TaskLockRecord | null {
    const existing = this.locks.get(key.trim());
    const now = this.now();
    if (!existing || existing.expiresAt <= now || existing.token !== token) {
      return null;
    }
    const nextTtlMs = ttlMs ?? existing.ttlMs;
    if (!Number.isInteger(nextTtlMs) || nextTtlMs <= 0) {
      throw new Error("Task lock ttlMs must be a positive integer");
    }
    const updated: TaskLockRecord = {
      ...existing,
      ttlMs: nextTtlMs,
      expiresAt: now + nextTtlMs,
    };
    this.locks.set(updated.key, updated);
    return updated;
  }

  release(key: string, token: string): boolean {
    const trimmedKey = key.trim();
    const existing = this.locks.get(trimmedKey);
    if (!existing || existing.token !== token) {
      return false;
    }
    this.locks.delete(trimmedKey);
    return true;
  }

  /** 强制取消指定 Key 的锁，不校验持有者 token。 */
  cancel(key: string): boolean {
    const trimmedKey = key.trim();
    const existing = this.locks.get(trimmedKey);
    if (!existing) {
      return false;
    }
    this.locks.delete(trimmedKey);
    return true;
  }

  list(): PublicTaskLockRecord[] {
    this.clearExpired();
    return [...this.locks.values()]
      .map(toPublicLock)
      .sort((left, right) => left.expiresAt - right.expiresAt);
  }

  private clearExpired(): void {
    const now = this.now();
    for (const [key, lock] of this.locks) {
      if (lock.expiresAt <= now) {
        this.locks.delete(key);
      }
    }
  }
}

function toPublicLock(lock: TaskLockRecord): PublicTaskLockRecord {
  return {
    key: lock.key,
    owner: lock.owner,
    ttlMs: lock.ttlMs,
    acquiredAt: lock.acquiredAt,
    expiresAt: lock.expiresAt,
  };
}
