import { randomUUID } from "node:crypto";
import {
  isSameProcessIdentity,
  isValidProcessIdentity,
  normalizeProcessIdentity,
  type ProcessIdentity,
  type ProcessSnapshot,
} from "./external-session-discovery.js";

/**
 * B15 外部实时接管 —— attach/send/detach 状态机。
 *
 * 外部会话永远是 Paseo 非受管进程（owned=false）：detach/daemon stop 只解除绑定，不 kill
 * 原进程，不加入 owned process reaper。共享输入无法保证输入互斥，strict 要求下拒绝
 * attach，非 strict 下允许观察但受控输入一律拒绝（shared-input-conflict）。send 前用
 * 最新进程快照重核 (pid, startTime)，旧 send 不得进入 PID 复用后的新进程。
 */

export interface ExternalSessionBinding {
  bindingId: string;
  pid: number;
  startTime: number;
  executable: string;
  uid: number | null;
  sourceEndpoint: string | null;
  nativeSession: string | null;
  exclusiveLease: boolean;
  shared: boolean;
  /** 输入 generation（互斥递增，仅独占 lease 绑定可推进）。 */
  generation: number;
  /** 有界历史游标。 */
  cursor: number;
  maxCursor: number;
  leasedUntil: number;
  attachedAt: number;
}

export interface AttachRequest {
  identity: ProcessIdentity;
  exclusiveLease: boolean;
  /** strict startup isolation：无法证明独占 lease 时拒绝 attach。 */
  requireIsolation: boolean;
  maxCursor?: number;
  leaseTtlMs?: number;
}

export type AttachRejectReason =
  | "invalid-identity"
  | "invalid-options"
  | "isolation-refused"
  | "limit";

export type AttachOutcome =
  | { ok: true; binding: ExternalSessionBinding }
  | { ok: false; reason: AttachRejectReason };

export interface SendRequest {
  bindingId: string;
  input: string;
  /** 调用者观察到的 generation，不匹配拒绝（stale generation）。 */
  expectedGeneration: number;
  /** 调用者观察到的历史游标，不匹配拒绝（stale cursor）。 */
  expectedCursor: number;
  /** 目标进程最新快照，用于重核身份（PID 复用/退出）。 */
  snapshot: ProcessIdentity;
}

export type SendRejectReason =
  | "not-found"
  | "empty-input"
  | "shared-input-conflict"
  | "lease-expired"
  | "stale-identity"
  | "executable-replaced"
  | "endpoint-replaced"
  | "stale-generation"
  | "stale-cursor";

export type SendOutcome =
  | { ok: true; binding: ExternalSessionBinding }
  | { ok: false; reason: SendRejectReason };

export type BindingStatus =
  | "alive"
  | "reused"
  | "exited"
  | "executable-replaced"
  | "endpoint-replaced";

export interface ExternalSessionManagerOptions {
  maxBindings?: number;
  defaultLeaseTtlMs?: number;
  defaultMaxCursor?: number;
  now?: () => number;
}

export interface ExternalSessionManager {
  attach(request: AttachRequest): AttachOutcome;
  send(request: SendRequest): SendOutcome;
  detach(bindingId: string): boolean;
  /** daemon stop：解除全部 binding，不 kill 原进程、不入 reaper。 */
  stop(): void;
  reconcile(processes: readonly ProcessSnapshot[]): Map<string, BindingStatus>;
  get(bindingId: string): ExternalSessionBinding | undefined;
  list(): ExternalSessionBinding[];
}

export function createExternalSessionManager(
  options: ExternalSessionManagerOptions = {},
): ExternalSessionManager {
  const maxBindings = options.maxBindings ?? 100;
  const defaultLeaseTtlMs = options.defaultLeaseTtlMs ?? 60_000;
  const defaultMaxCursor = options.defaultMaxCursor ?? 10_000;
  const now = options.now ?? (() => Date.now());

  const bindings = new Map<string, ExternalSessionBinding>();

  function attach(request: AttachRequest): AttachOutcome {
    const identity = normalizeProcessIdentity(request.identity);
    if (!isValidProcessIdentity(identity)) {
      return { ok: false, reason: "invalid-identity" };
    }
    const maxCursor = request.maxCursor ?? defaultMaxCursor;
    const leaseTtlMs = request.leaseTtlMs ?? defaultLeaseTtlMs;
    if (maxCursor <= 0 || leaseTtlMs <= 0) {
      return { ok: false, reason: "invalid-options" };
    }
    if (request.requireIsolation && !request.exclusiveLease) {
      return { ok: false, reason: "isolation-refused" };
    }
    if (bindings.size >= maxBindings) {
      return { ok: false, reason: "limit" };
    }

    const attachedAt = now();
    const binding: ExternalSessionBinding = {
      bindingId: randomUUID(),
      pid: identity.pid,
      startTime: identity.startTime,
      executable: identity.executable,
      uid: identity.uid,
      sourceEndpoint: identity.sourceEndpoint,
      nativeSession: identity.nativeSession,
      exclusiveLease: request.exclusiveLease,
      shared: !request.exclusiveLease,
      generation: 1,
      cursor: 0,
      maxCursor,
      leasedUntil: attachedAt + leaseTtlMs,
      attachedAt,
    };
    bindings.set(binding.bindingId, binding);
    return { ok: true, binding };
  }

  function send(request: SendRequest): SendOutcome {
    const binding = bindings.get(request.bindingId);
    if (!binding) {
      return { ok: false, reason: "not-found" };
    }
    if (request.input.trim().length === 0) {
      return { ok: false, reason: "empty-input" };
    }
    if (binding.shared) {
      return { ok: false, reason: "shared-input-conflict" };
    }
    if (now() > binding.leasedUntil) {
      return { ok: false, reason: "lease-expired" };
    }
    if (!isSameProcessIdentity(binding, request.snapshot)) {
      return { ok: false, reason: "stale-identity" };
    }
    if (request.snapshot.executable !== binding.executable) {
      return { ok: false, reason: "executable-replaced" };
    }
    if (normalizeProcessIdentity(request.snapshot).sourceEndpoint !== binding.sourceEndpoint) {
      return { ok: false, reason: "endpoint-replaced" };
    }
    if (request.expectedGeneration !== binding.generation) {
      return { ok: false, reason: "stale-generation" };
    }
    if (request.expectedCursor !== binding.cursor) {
      return { ok: false, reason: "stale-cursor" };
    }

    binding.generation += 1;
    binding.cursor = Math.min(binding.cursor + 1, binding.maxCursor);
    return { ok: true, binding };
  }

  function detach(bindingId: string): boolean {
    return bindings.delete(bindingId);
  }

  function stop(): void {
    bindings.clear();
  }

  function reconcile(processes: readonly ProcessSnapshot[]): Map<string, BindingStatus> {
    const byPid = new Map<number, ProcessSnapshot[]>();
    for (const process of processes) {
      const normalized = normalizeProcessIdentity(process);
      const group = byPid.get(normalized.pid) ?? [];
      group.push(normalized);
      byPid.set(normalized.pid, group);
    }

    const result = new Map<string, BindingStatus>();
    for (const [bindingId, binding] of bindings) {
      const samePid = byPid.get(binding.pid) ?? [];
      if (samePid.length === 0) {
        result.set(bindingId, "exited");
        continue;
      }
      const sameIdentity = samePid.find((process) => process.startTime === binding.startTime);
      if (!sameIdentity) {
        result.set(bindingId, "reused");
        continue;
      }
      if (sameIdentity.executable !== binding.executable) {
        result.set(bindingId, "executable-replaced");
        continue;
      }
      if (sameIdentity.sourceEndpoint !== binding.sourceEndpoint) {
        result.set(bindingId, "endpoint-replaced");
        continue;
      }
      result.set(bindingId, "alive");
    }
    return result;
  }

  return {
    attach,
    send,
    detach,
    stop,
    reconcile,
    get: (bindingId) => bindings.get(bindingId),
    list: () => Array.from(bindings.values()),
  };
}
