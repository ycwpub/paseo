import type { Logger } from "pino";
import {
  MODEL_COORDINATION_CONCURRENCY_PATH,
  MODEL_COORDINATION_HEALTH_PATH,
  MODEL_COORDINATION_LOCK_ACQUIRE_PATH,
  MODEL_COORDINATION_LOCK_RENEW_PATH,
  MODEL_COORDINATION_LOCK_RELEASE_PATH,
  MODEL_COORDINATION_QUOTA_ACQUIRE_PATH,
  MODEL_COORDINATION_QUOTA_RELEASE_PATH,
  MODEL_COORDINATION_QUOTA_SETTLE_PATH,
  type ModelCoordinationConcurrencyGrant,
} from "@getpaseo/protocol/model-coordination";
import { LocalModelCoordinator } from "./local-coordinator.js";
import {
  MODEL_LOCK_ATTEMPT_TIMEOUT_MS,
  MODEL_LOCK_MAX_RETRY_ROUNDS,
  MODEL_LOCK_RENEW_INTERVAL_MS,
  MODEL_LOCK_RETRY_INTERVAL_MS,
  MODEL_LOCK_TTL_MS,
} from "./lock-policy.js";
import {
  getModelCoordinationService,
  type ModelCoordinationClientSettings,
  type ModelCoordinationService,
} from "./service.js";

const REMOTE_SLICE_MS = 60_000;
const MAX_SLICE_MS = 300_000;
const RENEW_REQUEST_TIMEOUT_MS = 5000;

class ModelCoordinationHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ModelCoordinationHttpError";
  }
}

export class ModelCoordinationTimeoutError extends Error {
  constructor(readonly key: string) {
    super(`Timed out waiting for model concurrency lock "${key}"`);
    this.name = "ModelCoordinationTimeoutError";
  }
}

class ModelCoordinationAbortError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "ModelCoordinationAbortError";
  }
}

export class ModelCoordinationUnavailableError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "ModelCoordinationUnavailableError";
  }
}

export interface ModelConcurrencyLease {
  key: string;
  token: string;
  expiresAt: number;
  release: () => Promise<void>;
}

export interface ModelQuotaLease {
  groupId: string;
  leaseId: string;
  remote: boolean;
  settle: (actualTokens?: number) => Promise<void>;
  release: () => Promise<void>;
}

export interface AcquireModelQuotaInput {
  groupId: string;
  limitTokens: number;
  tokens: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface AcquireModelLockInput {
  key: string;
  limit: number;
  ttlMs?: number;
  waitTimeoutMs?: number;
  priority?: number;
  signal?: AbortSignal;
}

function remoteLockAcquirePayload(
  input: AcquireModelLockInput,
  ttlMs: number,
  slice: number,
): Record<string, unknown> {
  return {
    key: input.key,
    limit: input.limit,
    ttlMs,
    timeoutMs: slice,
    priority: input.priority ?? 0,
  };
}

function isRetryableLockError(error: unknown): boolean {
  return (
    error instanceof ModelCoordinationTimeoutError ||
    error instanceof ModelCoordinationUnavailableError
  );
}

export interface AcquireModelLockWithRetryInput extends AcquireModelLockInput {
  /** 单次获取尝试的等待上限；默认 60 秒。 */
  attemptTimeoutMs?: number;
  /** 一轮模型均未获取到锁后的重试间隔；默认 60 秒。 */
  retryIntervalMs?: number;
  /** 单个模型允许等待的总上限；默认使用协调服务配置的 lockWaitMs，0 表示一直等待。 */
  maxWaitMs?: number;
  /** 最多尝试轮数；默认 5 轮，到达上限后放弃并抛出超时错误。 */
  maxRounds?: number;
}

export interface ModelCoordinationClientOptions {
  home?: string;
  service?: ModelCoordinationService;
  local?: LocalModelCoordinator;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  sliceMs?: number;
  logger?: Pick<Logger, "warn" | "info" | "debug">;
  settingsProvider?: () => Promise<ModelCoordinationClientSettings>;
}

type RemoteQuotaAttempt =
  | { kind: "lease"; lease: ModelQuotaLease }
  | { kind: "result"; result: { status: "timeout" | "cancelled" } }
  | { kind: "unavailable"; error: unknown };

type RemoteLockAttempt =
  | { kind: "lease"; lease: ModelConcurrencyLease }
  | { kind: "unavailable"; error: unknown };

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as unknown as { unref?: () => void }).unref?.();
  });
}

export class ModelCoordinationClient {
  private readonly service: ModelCoordinationService;
  private readonly local: LocalModelCoordinator;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly now: () => number;
  private readonly sliceMs: number;
  private readonly logger: Pick<Logger, "warn" | "info" | "debug"> | undefined;
  private readonly settingsProvider: () => Promise<ModelCoordinationClientSettings>;
  private concurrencyCache: {
    models: ModelCoordinationConcurrencyGrant[];
    expiresAt: number;
  } | null = null;
  private concurrencyInFlight: Promise<ModelCoordinationConcurrencyGrant[]> | null = null;

  constructor(options: ModelCoordinationClientOptions = {}) {
    this.service = options.service ?? getModelCoordinationService(options.home);
    this.local = options.local ?? new LocalModelCoordinator(options.logger);
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? (() => Date.now());
    this.sliceMs = Math.max(1, Math.min(MAX_SLICE_MS, options.sliceMs ?? REMOTE_SLICE_MS));
    this.logger = options.logger;
    this.settingsProvider = options.settingsProvider ?? (() => this.service.clientSettings());
  }

  settings(): Promise<ModelCoordinationClientSettings> {
    return this.settingsProvider();
  }

  /**
   * Fetch model-level concurrency grants delivered by the aggregator. Remote
   * failures are reported instead of silently falling back to local state.
   */
  async listModelConcurrency(): Promise<ModelCoordinationConcurrencyGrant[]> {
    const cached = this.concurrencyCache;
    if (cached && cached.expiresAt > this.now()) return cached.models;
    if (this.concurrencyInFlight) return this.concurrencyInFlight;
    const load = (async () => {
      const settings = await this.settings();
      if (!settings.url || !settings.secret) {
        const models: ModelCoordinationConcurrencyGrant[] = [];
        this.concurrencyCache = { models, expiresAt: this.now() + 30_000 };
        return models;
      }
      try {
        const response = await this.getRemote({
          url: settings.url,
          secret: settings.secret,
          requestPath: MODEL_COORDINATION_CONCURRENCY_PATH,
          timeoutMs: 5000,
        });
        const raw = Array.isArray(response.models) ? response.models : [];
        const models = raw
          .map((entry) => {
            if (!entry || typeof entry !== "object") return null;
            const record = entry as Record<string, unknown>;
            const limit = Number(record.limit);
            const key = typeof record.key === "string" ? record.key : "";
            const aliases = Array.isArray(record.models)
              ? record.models.filter((item): item is string => typeof item === "string")
              : [];
            if (!key || aliases.length === 0 || !Number.isFinite(limit) || limit <= 0) return null;
            return { key, limit: Math.floor(limit), models: aliases };
          })
          .filter((entry): entry is ModelCoordinationConcurrencyGrant => entry !== null);
        this.concurrencyCache = { models, expiresAt: this.now() + 30_000 };
        return models;
      } catch (error) {
        if (error instanceof ModelCoordinationHttpError && error.status === 404) {
          // A legacy aggregator without the grants endpoint still enforces its
          // own request-level concurrency lock, so no client-side grants are needed.
          const models: ModelCoordinationConcurrencyGrant[] = [];
          this.concurrencyCache = { models, expiresAt: this.now() + 30_000 };
          return models;
        }
        throw new ModelCoordinationUnavailableError(
          `模型并发令牌配置不可用：${(error as Error)?.message ?? "未知错误"}`,
          error,
        );
      }
    })();
    this.concurrencyInFlight = load;
    try {
      return await load;
    } finally {
      if (this.concurrencyInFlight === load) this.concurrencyInFlight = null;
    }
  }

  async acquireQuota(
    input: AcquireModelQuotaInput,
  ): Promise<ModelQuotaLease | { status: "timeout" | "cancelled" }> {
    const settings = await this.settings();
    const timeoutMs = Math.max(0, Math.floor(input.timeoutMs ?? settings.tpmWaitMs));
    const deadline = this.now() + timeoutMs;
    if (input.signal?.aborted) return { status: "cancelled" };
    const remoteReady = Boolean(settings.url && settings.secret);
    if (remoteReady) {
      const attempt = await this.tryAcquireRemoteQuota(settings, input, deadline);
      if (attempt.kind === "lease") return attempt.lease;
      if (attempt.kind === "result") return attempt.result;
      this.logger?.warn(
        { err: attempt.error, groupId: input.groupId, fallbackLocal: settings.fallbackLocal },
        "Model quota coordinator unavailable",
      );
      if (!settings.fallbackLocal) return { status: "timeout" };
    } else if (settings.url && !settings.fallbackLocal) {
      this.logger?.warn(
        { groupId: input.groupId },
        "Model quota coordinator secret missing and local fallback disabled",
      );
      return { status: "timeout" };
    }
    return this.acquireLocalQuota(input, deadline);
  }

  async acquireLock(input: AcquireModelLockInput): Promise<ModelConcurrencyLease> {
    const settings = await this.settings();
    const ttlMs = input.ttlMs ?? MODEL_LOCK_TTL_MS;
    const configuredWaitMs = Math.max(0, Math.floor(settings.lockWaitMs));
    const requestedWaitMs =
      input.waitTimeoutMs === undefined ? undefined : Math.max(0, Math.floor(input.waitTimeoutMs));
    // 显式传入的等待时间作为上限：配置了 lockWaitMs 时取两者较小值，配置为 0（一直等待）时按上限等待。
    let waitTimeoutMs = configuredWaitMs;
    if (requestedWaitMs !== undefined) {
      waitTimeoutMs =
        configuredWaitMs > 0 ? Math.min(configuredWaitMs, requestedWaitMs) : requestedWaitMs;
    }
    const deadline = waitTimeoutMs > 0 ? this.now() + waitTimeoutMs : Infinity;
    if (input.signal?.aborted) throw this.abortLock(input.key);
    if (settings.url && settings.secret) {
      const attempt = await this.tryAcquireRemoteLock(settings, input, ttlMs, deadline);
      if (attempt.kind === "lease") return attempt.lease;
      this.logger?.warn(
        { err: attempt.error, key: input.key },
        "Model lock coordinator unavailable; refusing local fallback",
      );
      // A local lock would only serialize this host and silently break the
      // cross-host model concurrency guarantee, so never degrade to it.
      throw new ModelCoordinationUnavailableError(
        `模型协调服务不可达：${(attempt.error as Error)?.message ?? "未知错误"}`,
        attempt.error,
      );
    } else if (settings.url) {
      throw new ModelCoordinationUnavailableError("模型协调服务缺少共享密钥");
    }
    return this.acquireLocalLock(input, ttlMs, deadline);
  }

  /**
   * 单模型任务的并发锁获取策略：每次最多等待 60 秒，失败后每隔 60 秒重新申请，
   * 最多 5 轮或直到超过配置的最大等待时间；期间可由 signal 取消。
   */
  // oxlint-disable-next-line complexity -- Retry loop coordinates deadline, round limit, abort and retry wait.
  async acquireLockWithRetry(
    input: AcquireModelLockWithRetryInput,
  ): Promise<ModelConcurrencyLease> {
    const settings = await this.settings();
    const attemptTimeoutMs = Math.max(
      1,
      Math.floor(input.attemptTimeoutMs ?? MODEL_LOCK_ATTEMPT_TIMEOUT_MS),
    );
    const retryIntervalMs = Math.max(
      0,
      Math.floor(input.retryIntervalMs ?? MODEL_LOCK_RETRY_INTERVAL_MS),
    );
    const maxRounds = Math.max(1, Math.floor(input.maxRounds ?? MODEL_LOCK_MAX_RETRY_ROUNDS));
    const maxWaitMs = Math.max(0, Math.floor(input.maxWaitMs ?? settings.lockWaitMs));
    const deadline = maxWaitMs > 0 ? this.now() + maxWaitMs : Infinity;
    let attempt = 0;
    for (;;) {
      if (input.signal?.aborted) throw this.abortLock(input.key);
      const remaining = deadline === Infinity ? Infinity : deadline - this.now();
      if (remaining <= 0) throw new ModelCoordinationTimeoutError(input.key);
      const waitTimeoutMs = Math.min(attemptTimeoutMs, remaining);
      try {
        return await this.acquireLock({
          key: input.key,
          limit: input.limit,
          ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
          waitTimeoutMs,
          priority: input.priority ?? 0,
          ...(input.signal ? { signal: input.signal } : {}),
        });
      } catch (error) {
        if (!isRetryableLockError(error)) throw error;
        attempt += 1;
        const now = this.now();
        if (deadline !== Infinity && now >= deadline) throw error;
        if (attempt >= maxRounds) throw error;
        const retryWaitMs =
          deadline === Infinity ? retryIntervalMs : Math.min(retryIntervalMs, deadline - now);
        this.logger?.debug(
          { key: input.key, attempt, attemptTimeoutMs: waitTimeoutMs, retryWaitMs },
          "Model concurrency lock busy; retrying",
        );
        if (retryWaitMs > 0) await this.waitForLockRetry(retryWaitMs, input.key, input.signal);
      }
    }
  }

  private waitForLockRetry(ms: number, key: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(this.abortLock(key));
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        if (timer) clearTimeout(timer);
        reject(this.abortLock(key));
      };
      timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      (timer as unknown as { unref?: () => void }).unref?.();
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private abortLock(key: string, cause?: unknown): ModelCoordinationAbortError {
    return new ModelCoordinationAbortError(`Model concurrency lock aborted for "${key}"`, cause);
  }

  private async tryAcquireRemoteQuota(
    settings: ModelCoordinationClientSettings,
    input: AcquireModelQuotaInput,
    deadline: number,
  ): Promise<RemoteQuotaAttempt> {
    for (;;) {
      if (input.signal?.aborted) return { kind: "result", result: { status: "cancelled" } };
      const remaining = deadline - this.now();
      if (remaining <= 0) return { kind: "result", result: { status: "timeout" } };
      const slice = Math.max(0, Math.min(this.sliceMs, remaining));
      try {
        const response = await this.postRemote({
          url: settings.url!,
          secret: settings.secret!,
          requestPath: MODEL_COORDINATION_QUOTA_ACQUIRE_PATH,
          payload: {
            groupId: input.groupId,
            limitTokens: input.limitTokens,
            tokens: input.tokens,
            timeoutMs: slice,
          },
          timeoutMs: slice + 5000,
          signal: input.signal,
        });
        if (response.status === "granted" && typeof response.leaseId === "string") {
          return {
            kind: "lease",
            lease: this.remoteQuotaLease(settings, input.groupId, response.leaseId),
          };
        }
        if (response.status === "timeout" && this.now() >= deadline) {
          return { kind: "result", result: { status: "timeout" } };
        }
        if (response.status === "timeout") continue;
        if (response.status === "cancelled") {
          return { kind: "result", result: { status: "cancelled" } };
        }
        throw new Error("协调服务返回了无效的令牌响应");
      } catch (error) {
        if (input.signal?.aborted) return { kind: "result", result: { status: "cancelled" } };
        return { kind: "unavailable", error };
      }
    }
  }

  private async tryAcquireRemoteLock(
    settings: ModelCoordinationClientSettings,
    input: AcquireModelLockInput,
    ttlMs: number,
    deadline: number,
  ): Promise<RemoteLockAttempt> {
    for (;;) {
      if (input.signal?.aborted) throw this.abortLock(input.key);
      const remaining = deadline === Infinity ? Infinity : deadline - this.now();
      if (remaining <= 0) throw new ModelCoordinationTimeoutError(input.key);
      const slice =
        remaining === Infinity ? this.sliceMs : Math.max(0, Math.min(this.sliceMs, remaining));
      try {
        const response = await this.postRemote({
          url: settings.url!,
          secret: settings.secret!,
          requestPath: MODEL_COORDINATION_LOCK_ACQUIRE_PATH,
          payload: remoteLockAcquirePayload(input, ttlMs, slice),
          timeoutMs: slice + 5000,
          signal: input.signal,
        });
        if (
          response.status === "granted" &&
          typeof response.token === "string" &&
          typeof response.expiresAt === "number"
        ) {
          return {
            kind: "lease",
            lease: this.remoteLockLease(
              settings,
              input.key,
              response.token,
              response.expiresAt,
              ttlMs,
            ),
          };
        }
        if (response.status === "timeout" && deadline !== Infinity && this.now() >= deadline) {
          throw new ModelCoordinationTimeoutError(input.key);
        }
        if (response.status === "timeout") continue;
        if (response.status === "cancelled") throw this.abortLock(input.key);
        throw new Error("协调服务返回了无效的模型锁响应");
      } catch (error) {
        if (
          error instanceof ModelCoordinationTimeoutError ||
          error instanceof ModelCoordinationAbortError
        ) {
          throw error;
        }
        if (input.signal?.aborted) throw this.abortLock(input.key, error);
        return { kind: "unavailable", error };
      }
    }
  }

  private remoteLockLease(
    settings: ModelCoordinationClientSettings,
    key: string,
    token: string,
    expiresAt: number,
    ttlMs: number,
  ): ModelConcurrencyLease {
    return this.createLease(key, token, expiresAt, ttlMs, {
      renew: async (nextTtlMs) => {
        try {
          const renewed = await this.postRemote({
            url: settings.url!,
            secret: settings.secret!,
            requestPath: MODEL_COORDINATION_LOCK_RENEW_PATH,
            payload: { key, token, ttlMs: nextTtlMs },
            timeoutMs: RENEW_REQUEST_TIMEOUT_MS,
          });
          return renewed.renewed && typeof renewed.expiresAt === "number"
            ? renewed.expiresAt
            : null;
        } catch (error) {
          this.logger?.warn({ err: error, key }, "Failed to renew remote model lock");
          return undefined;
        }
      },
      release: async () => {
        await this.postRemote({
          url: settings.url!,
          secret: settings.secret!,
          requestPath: MODEL_COORDINATION_LOCK_RELEASE_PATH,
          payload: { key, token },
          timeoutMs: RENEW_REQUEST_TIMEOUT_MS,
        });
      },
    });
  }

  private async acquireLocalQuota(
    input: AcquireModelQuotaInput,
    deadline: number,
  ): Promise<ModelQuotaLease | { status: "timeout" | "cancelled" }> {
    const remaining = Math.max(0, deadline - this.now());
    const local = await this.local.acquireQuota({
      groupId: input.groupId,
      limitTokens: input.limitTokens,
      tokens: input.tokens,
      timeoutMs: remaining,
      signal: input.signal,
    });
    if (local.status !== "granted" || !local.leaseId) {
      return { status: local.status === "cancelled" ? "cancelled" : "timeout" };
    }
    return this.localQuotaLease(input.groupId, local.leaseId);
  }

  private async acquireLocalLock(
    input: AcquireModelLockInput,
    ttlMs: number,
    deadline: number,
  ): Promise<ModelConcurrencyLease> {
    const remaining = deadline === Infinity ? 0 : Math.max(0, deadline - this.now());
    const local = await this.local.acquireLock({
      key: input.key,
      limit: input.limit,
      ttlMs,
      timeoutMs: remaining,
      priority: input.priority ?? 0,
      signal: input.signal,
    });
    if (local.status === "cancelled") throw this.abortLock(input.key);
    if (local.status !== "granted" || !local.token || typeof local.expiresAt !== "number") {
      throw new ModelCoordinationTimeoutError(input.key);
    }
    return this.createLease(input.key, local.token, local.expiresAt, ttlMs, {
      renew: (nextTtlMs) => this.local.renewLock(input.key, local.token!, nextTtlMs) ?? null,
      release: async () => {
        this.local.releaseLock(input.key, local.token!);
      },
    });
  }

  private localQuotaLease(groupId: string, leaseId: string): ModelQuotaLease {
    let released = false;
    return {
      groupId,
      leaseId,
      remote: false,
      settle: async (actualTokens) => {
        if (released) return;
        this.local.settleQuota(leaseId, actualTokens);
      },
      release: async () => {
        if (released) return;
        released = true;
        this.local.releaseQuota(leaseId);
      },
    };
  }

  private remoteQuotaLease(
    settings: ModelCoordinationClientSettings,
    groupId: string,
    leaseId: string,
  ): ModelQuotaLease {
    let released = false;
    return {
      groupId,
      leaseId,
      remote: true,
      settle: async (actualTokens) => {
        if (released) return;
        try {
          await this.postRemote({
            url: settings.url!,
            secret: settings.secret!,
            requestPath: MODEL_COORDINATION_QUOTA_SETTLE_PATH,
            payload: { leaseId, tokens: actualTokens },
            timeoutMs: RENEW_REQUEST_TIMEOUT_MS,
          });
        } catch (error) {
          this.logger?.warn({ err: error, leaseId }, "Failed to settle remote model quota");
        }
      },
      release: async () => {
        if (released) return;
        released = true;
        try {
          await this.postRemote({
            url: settings.url!,
            secret: settings.secret!,
            requestPath: MODEL_COORDINATION_QUOTA_RELEASE_PATH,
            payload: { leaseId },
            timeoutMs: RENEW_REQUEST_TIMEOUT_MS,
          });
        } catch (error) {
          this.logger?.warn({ err: error, leaseId }, "Failed to release remote model quota");
        }
      },
    };
  }

  private createLease(
    key: string,
    token: string,
    expiresAt: number,
    ttlMs: number,
    backend: {
      renew: (ttlMs: number) => Promise<number | null | undefined> | number | null | undefined;
      release: () => Promise<void>;
    },
  ): ModelConcurrencyLease {
    let released = false;
    let currentExpiresAt = expiresAt;
    const timer = setInterval(() => {
      if (released) return;
      void (async () => {
        try {
          const next = await backend.renew(ttlMs);
          if (typeof next === "number") currentExpiresAt = next;
          else if (next === null && !released) {
            this.logger?.warn({ key }, "Remote model concurrency lock was lost");
            clearInterval(timer);
          }
        } catch (error) {
          this.logger?.warn({ err: error, key }, "Failed to renew model concurrency lock");
        }
      })();
    }, MODEL_LOCK_RENEW_INTERVAL_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    return {
      key,
      token,
      get expiresAt() {
        return currentExpiresAt;
      },
      release: async () => {
        if (released) return;
        released = true;
        clearInterval(timer);
        try {
          await backend.release();
        } catch (error) {
          this.logger?.warn({ err: error, key }, "Failed to release model concurrency lock");
        }
      },
    };
  }

  private async getRemote(input: {
    url: string;
    secret: string;
    requestPath: string;
    timeoutMs: number;
  }): Promise<Record<string, unknown>> {
    const url = `${input.url.replace(/\/+$/u, "")}${input.requestPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, input.timeoutMs));
    try {
      const response = await this.fetchImpl(url, {
        method: "GET",
        headers: { authorization: `Bearer ${input.secret}` },
        signal: controller.signal,
      });
      const text = await response.text();
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = {};
      }
      if (!response.ok) {
        throw new ModelCoordinationHttpError(
          response.status,
          `model coordination HTTP ${response.status}: ${text.slice(0, 200)}`,
        );
      }
      return json ?? {};
    } finally {
      clearTimeout(timer);
    }
  }

  private async postRemote(input: {
    url: string;
    secret: string;
    requestPath: string;
    payload: Record<string, unknown>;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<Record<string, unknown>> {
    const url = `${input.url.replace(/\/+$/u, "")}${input.requestPath}`;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(
      () => {
        timedOut = true;
        controller.abort();
      },
      Math.max(1000, input.timeoutMs),
    );
    const onAbort = () => controller.abort();
    if (input.signal) {
      if (input.signal.aborted) controller.abort();
      else input.signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${input.secret}`,
        },
        body: JSON.stringify(input.payload),
        signal: controller.signal,
      });
      const text = await response.text();
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = {};
      }
      if (!response.ok) {
        throw new Error(`model coordination HTTP ${response.status}: ${text.slice(0, 200)}`);
      }
      return json ?? {};
    } catch (error) {
      if (timedOut) {
        const timeoutError = new Error("model coordination request timed out", { cause: error });
        (timeoutError as Error & { code?: string }).code = "COORDINATOR_TIMEOUT";
        throw timeoutError;
      }
      throw error;
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
    }
  }

  async health(): Promise<boolean> {
    const settings = await this.settings();
    if (!settings.url || !settings.secret) return false;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      const response = await this.fetchImpl(
        `${settings.url.replace(/\/+$/u, "")}${MODEL_COORDINATION_HEALTH_PATH}`,
        { signal: controller.signal },
      );
      clearTimeout(timer);
      return response.ok;
    } catch {
      return false;
    }
  }

  close(): void {
    this.local.close();
  }
}

export { defaultSleep as sleep };
