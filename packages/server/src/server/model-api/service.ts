/**
 * B17 loopback 模型 API —— 调用状态机。
 *
 * client+route+digest 绑定 idempotency：同一 id 不因失败改 id，重复 start 返回 duplicate-id，
 * 由调用方走 reconcile；cancel/reconcile 同 id 幂等。bounded concurrency 与容量上限，
 * deadline 到期由 reconcile 判定为 failed（不静默成功）。实际 native no-tool 进程 spawn 与
 * cleanup 属接线层，本层只维护可持久查询的调用状态。
 */

export type InvocationStatus = "running" | "completed" | "failed" | "cancelled";

export interface ModelInvocation {
  id: string;
  model: string;
  status: InvocationStatus;
  createdAt: number;
  deadlineAt: number;
  result: string | null;
  error: string | null;
}

export interface StartInvocationRequest {
  id: string;
  model: string;
  deadlineMs?: number;
  /** 按请求生效的并发上限，缺省使用服务创建时的 maxConcurrency。 */
  maxConcurrency?: number;
}

export type StartRejectReason =
  | "invalid-id"
  | "duplicate-id"
  | "concurrency-limit"
  | "capacity-limit";

export type StartOutcome =
  | { ok: true; invocation: ModelInvocation }
  | { ok: false; reason: StartRejectReason };

export interface ModelInvocationServiceOptions {
  maxConcurrency: number;
  maxInvocations?: number;
  defaultDeadlineMs: number;
  /** deadline 上限：请求方 deadlineMs 超过则 clamp 到该值。 */
  maxDeadlineMs?: number;
  now?: () => number;
}

export interface ModelInvocationService {
  /** 推理在 close 前占用并发槽；绑定取消端口，返回资源回收后的解绑函数。 */
  bindAbort(id: string, abort: () => void): () => void;
  start(request: StartInvocationRequest): StartOutcome;
  complete(id: string, result: string): ModelInvocation | null;
  fail(id: string, error: string): ModelInvocation | null;
  cancel(id: string): ModelInvocation | null;
  /** 返回当前状态；running 且已过 deadline 则转为 failed。 */
  reconcile(id: string): ModelInvocation | null;
  get(id: string): ModelInvocation | undefined;
  list(): ModelInvocation[];
  runningCount(): number;
}

export function createModelInvocationService(
  options: ModelInvocationServiceOptions,
): ModelInvocationService {
  const maxConcurrency = options.maxConcurrency;
  const maxInvocations = options.maxInvocations ?? 1000;
  const defaultDeadlineMs = options.defaultDeadlineMs;
  const maxDeadlineMs = options.maxDeadlineMs ?? defaultDeadlineMs;
  const now = options.now ?? (() => Date.now());

  const invocations = new Map<string, ModelInvocation>();
  const aborters = new Map<string, () => void>();

  function bindAbort(id: string, abort: () => void): () => void {
    const invocation = invocations.get(id);
    if (!invocation) throw new Error("unknown model invocation");
    if (aborters.has(id)) throw new Error("model invocation already bound");
    aborters.set(id, abort);
    if (invocation.status === "failed" || invocation.status === "cancelled") abort();
    return () => {
      if (aborters.get(id) === abort) aborters.delete(id);
    };
  }

  function start(request: StartInvocationRequest): StartOutcome {
    if (!request.id.trim()) {
      return { ok: false, reason: "invalid-id" };
    }
    if (invocations.has(request.id)) {
      return { ok: false, reason: "duplicate-id" };
    }
    const concurrencyLimit = request.maxConcurrency ?? maxConcurrency;
    if (runningCount() >= concurrencyLimit) {
      return { ok: false, reason: "concurrency-limit" };
    }
    if (invocations.size >= maxInvocations) {
      return { ok: false, reason: "capacity-limit" };
    }

    const createdAt = now();
    const requestedDeadline = request.deadlineMs ?? defaultDeadlineMs;
    const deadlineMs = Math.min(requestedDeadline, maxDeadlineMs);
    const invocation: ModelInvocation = {
      id: request.id,
      model: request.model,
      status: "running",
      createdAt,
      deadlineAt: createdAt + deadlineMs,
      result: null,
      error: null,
    };
    invocations.set(invocation.id, invocation);
    return { ok: true, invocation };
  }

  function complete(id: string, result: string): ModelInvocation | null {
    const invocation = reconcile(id);
    if (!invocation || invocation.status !== "running") return null;
    invocation.status = "completed";
    invocation.result = result;
    return invocation;
  }

  function fail(id: string, error: string): ModelInvocation | null {
    const invocation = invocations.get(id);
    if (!invocation || invocation.status !== "running") return null;
    invocation.status = "failed";
    invocation.error = error;
    aborters.get(id)?.();
    return invocation;
  }

  function cancel(id: string): ModelInvocation | null {
    const invocation = invocations.get(id);
    if (!invocation) return null;
    if (invocation.status === "running") {
      invocation.status = "cancelled";
      aborters.get(id)?.();
    }
    return invocation;
  }

  function reconcile(id: string): ModelInvocation | null {
    const invocation = invocations.get(id);
    if (!invocation) return null;
    if (invocation.status === "running" && now() > invocation.deadlineAt) {
      fail(id, "deadline exceeded");
    }
    return invocation;
  }

  function runningCount(): number {
    let count = 0;
    for (const invocation of invocations.values()) {
      if (invocation.status === "running" || aborters.has(invocation.id)) count += 1;
    }
    return count;
  }

  return {
    bindAbort,
    start,
    complete,
    fail,
    cancel,
    reconcile,
    get: (id) => invocations.get(id),
    list: () => Array.from(invocations.values()),
    runningCount,
  };
}
