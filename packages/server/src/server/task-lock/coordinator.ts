import type { Logger } from "pino";
import {
  DEFAULT_TASK_LOCK_TTL_SECONDS,
  TASK_LOCK_ACQUIRE_PATH,
  TASK_LOCK_CANCEL_PATH,
  TASK_LOCK_RELEASE_PATH,
  TASK_LOCK_RENEW_PATH,
  TaskLockConfigSchema,
  isLocalTaskLockServer,
  normalizeTaskLockServer,
  type TaskLockConfig,
  type TaskLockConfigInput,
} from "@getpaseo/protocol/task-lock";
import type { TaskLockService } from "./service.js";

export const DEFAULT_TASK_LOCK_WAIT_TIMEOUT_MS = 30 * 60 * 1000;
export const DEFAULT_TASK_LOCK_RETRY_INTERVAL_MS = 1000;

export interface TaskLockLease {
  key: string;
  token: string;
  expiresAt: number;
  release: () => Promise<void>;
}

export interface TaskLockCoordinatorOptions {
  localService?: TaskLockService;
  /** 判断某个 server 地址是否指向当前 daemon 进程（此时直接使用进程内锁）。 */
  isLocalServer?: (server: string) => boolean;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  logger?: Pick<Logger, "warn" | "info" | "debug">;
  waitTimeoutMs?: number;
  retryIntervalMs?: number;
  authorizationToken?: () => string | null | undefined;
}

export interface AcquireTaskLockOptions {
  owner?: string;
  signal?: AbortSignal;
  waitTimeoutMs?: number;
}

export class TaskLockTimeoutError extends Error {
  constructor(
    readonly key: string,
    readonly server: string,
    readonly waitTimeoutMs: number,
  ) {
    super(`Timed out after ${waitTimeoutMs}ms waiting for task lock "${key}" on ${server}`);
    this.name = "TaskLockTimeoutError";
  }
}

class TaskLockRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "TaskLockRequestError";
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as unknown as { unref?: () => void }).unref?.();
  });
}

export function isLoopbackTaskLockHost(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/gu, "");
  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "127.0.0.1" ||
    normalized.startsWith("127.")
  );
}

export function isLocalTaskLockServerTarget(server: string): boolean {
  return isLocalTaskLockServer(server);
}

export class TaskLockCoordinator {
  private readonly localService: TaskLockService | undefined;
  private readonly isLocalServer: (server: string) => boolean;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly logger: Pick<Logger, "warn" | "info" | "debug"> | undefined;
  private readonly waitTimeoutMs: number;
  private readonly retryIntervalMs: number;
  private readonly authorizationToken: () => string | null | undefined;

  constructor(options: TaskLockCoordinatorOptions = {}) {
    this.localService = options.localService;
    this.isLocalServer = options.isLocalServer ?? isLocalTaskLockServerTarget;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
    this.logger = options.logger;
    this.waitTimeoutMs = options.waitTimeoutMs ?? DEFAULT_TASK_LOCK_WAIT_TIMEOUT_MS;
    this.retryIntervalMs = options.retryIntervalMs ?? DEFAULT_TASK_LOCK_RETRY_INTERVAL_MS;
    this.authorizationToken =
      options.authorizationToken ?? (() => process.env.PASEO_TASK_LOCK_TOKEN);
  }

  /**
   * 获取任务锁；配置为空或未启用时返回 null（调用方无需加锁）。
   * 锁被占用时会排队等待直到可用或超时。
   */
  async acquire(
    rawConfig: TaskLockConfig | TaskLockConfigInput | null | undefined,
    options: AcquireTaskLockOptions = {},
  ): Promise<TaskLockLease | null> {
    if (rawConfig == null) {
      return null;
    }
    const config = TaskLockConfigSchema.parse(rawConfig);
    if (!config.enabled) {
      return null;
    }
    const ttlMs = config.ttlSeconds * 1000;
    const server = normalizeTaskLockServer(config.server);
    const waitTimeoutMs = options.waitTimeoutMs ?? this.waitTimeoutMs;
    const deadline = this.now() + waitTimeoutMs;
    const local = this.isLocalServer(server);

    if (local && !this.localService) {
      throw new Error("Local task lock service is not available");
    }

    let loggedBusy = false;
    let loggedNetworkError = false;
    for (;;) {
      if (options.signal?.aborted) {
        throw new Error(`Task lock acquisition aborted for "${config.key}"`);
      }

      let acquiredLease: TaskLockLease | null = null;
      try {
        acquiredLease = local
          ? this.acquireLocal(config.key, ttlMs, options.owner)
          : await this.acquireRemote(server, config.key, ttlMs, options.owner);
      } catch (error) {
        if (error instanceof TaskLockRequestError) {
          throw error;
        }
        if (!loggedNetworkError) {
          loggedNetworkError = true;
          this.logger?.warn(
            { err: error, key: config.key, server },
            "Failed to contact task lock server; retrying",
          );
        }
      }

      if (acquiredLease) {
        return acquiredLease;
      }

      if (!loggedBusy) {
        loggedBusy = true;
        this.logger?.info(
          { key: config.key, server, owner: options.owner ?? null },
          "Task lock is busy; waiting for it to become available",
        );
      }

      const remainingMs = deadline - this.now();
      if (remainingMs <= 0) {
        throw new TaskLockTimeoutError(config.key, server, waitTimeoutMs);
      }
      await this.sleep(Math.min(this.retryIntervalMs, remainingMs));
    }
  }

  /** 强制取消指定 Key 的锁（管理/排障接口对应的客户端方法）。 */
  async cancel(
    rawConfig: Pick<TaskLockConfig, "server" | "key">,
    options: { signal?: AbortSignal } = {},
  ): Promise<boolean> {
    const server = normalizeTaskLockServer(rawConfig.server);
    const key = rawConfig.key.trim();
    if (this.isLocalServer(server)) {
      if (!this.localService) {
        throw new Error("Local task lock service is not available");
      }
      return this.localService.cancel(key);
    }
    const response = await this.fetchImpl(`${server}${TASK_LOCK_CANCEL_PATH}`, {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify({ key }),
      signal: options.signal,
    });
    if (!response.ok) {
      throw new TaskLockRequestError(
        `Task lock cancel failed (${response.status}) on ${server}`,
        response.status,
      );
    }
    const payload = (await response.json()) as { cancelled?: boolean };
    return payload.cancelled === true;
  }

  private acquireLocal(key: string, ttlMs: number, owner?: string): TaskLockLease | null {
    const result = this.localService!.acquire({ key, ttlMs, owner });
    if (!result.acquired) {
      return null;
    }
    const token = result.lock.token;
    return this.createLease(key, token, result.lock.expiresAt, ttlMs, {
      renew: (nextTtlMs) => {
        const renewed = this.localService!.renew(key, token, nextTtlMs);
        return renewed ? renewed.expiresAt : null;
      },
      release: async () => {
        this.localService!.release(key, token);
      },
    });
  }

  private async acquireRemote(
    server: string,
    key: string,
    ttlMs: number,
    owner?: string,
  ): Promise<TaskLockLease | null> {
    const response = await this.fetchImpl(`${server}${TASK_LOCK_ACQUIRE_PATH}`, {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify({ key, ttlMs, ...(owner ? { owner } : {}) }),
    });
    if (response.status === 409) {
      return null;
    }
    if (!response.ok) {
      throw new TaskLockRequestError(
        `Task lock acquire failed (${response.status}) on ${server}`,
        response.status,
      );
    }
    const payload = (await response.json()) as {
      acquired?: boolean;
      token?: string;
      expiresAt?: number;
    };
    if (!payload.acquired || !payload.token || typeof payload.expiresAt !== "number") {
      throw new TaskLockRequestError(`Invalid task lock response from ${server}`, 502);
    }
    const token = payload.token;
    return this.createLease(key, token, payload.expiresAt, ttlMs, {
      renew: async (nextTtlMs) => {
        const renewResponse = await this.fetchImpl(`${server}${TASK_LOCK_RENEW_PATH}`, {
          method: "POST",
          headers: this.buildHeaders(),
          body: JSON.stringify({ key, token, ttlMs: nextTtlMs }),
        });
        if (!renewResponse.ok) {
          return null;
        }
        const body = (await renewResponse.json()) as { renewed?: boolean; expiresAt?: number };
        return body.renewed && typeof body.expiresAt === "number" ? body.expiresAt : null;
      },
      release: async () => {
        await this.fetchImpl(`${server}${TASK_LOCK_RELEASE_PATH}`, {
          method: "POST",
          headers: this.buildHeaders(),
          body: JSON.stringify({ key, token }),
        });
      },
    });
  }

  private createLease(
    key: string,
    token: string,
    expiresAt: number,
    ttlMs: number,
    backend: {
      renew: (ttlMs: number) => Promise<number | null> | number | null;
      release: () => Promise<void>;
    },
  ): TaskLockLease {
    let released = false;
    const renewIntervalMs = Math.max(50, Math.floor(ttlMs / 3));
    const timer = setInterval(() => {
      if (released) {
        return;
      }
      void (async () => {
        try {
          const nextExpiresAt = await backend.renew(ttlMs);
          if (nextExpiresAt === null && !released) {
            this.logger?.warn({ key }, "Failed to renew task lock; stopping renewal");
            clearInterval(timer);
          }
        } catch (error) {
          this.logger?.warn({ err: error, key }, "Failed to renew task lock");
        }
      })();
    }, renewIntervalMs);
    (timer as unknown as { unref?: () => void }).unref?.();

    return {
      key,
      token,
      expiresAt,
      release: async () => {
        if (released) {
          return;
        }
        released = true;
        clearInterval(timer);
        try {
          await backend.release();
        } catch (error) {
          this.logger?.warn({ err: error, key }, "Failed to release task lock");
        }
      },
    };
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const token = this.authorizationToken()?.trim();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }
}

// Keep the default TTL exported alongside the config default for server-side callers.
export const TASK_LOCK_DEFAULT_TTL_MS = DEFAULT_TASK_LOCK_TTL_SECONDS * 1000;
