import { randomBytes, randomUUID } from "node:crypto";

/**
 * B16 读写身份分离 —— Host custody 的短期凭据租约（credential lease）。
 *
 * Host custody 只向受控 executor child 注入短期 credentials。凭据 secret 只在内存中，
 * 通过受控接口 `materializeSecret` 暴露给 execute 层注入 child；Agent 的 prompt/env/log、
 * 不受限的文件访问均无权取得凭据——secret 不进任何元数据、日志、文件路径，`get`/`list`
 * 只返回脱敏元数据（不含 secret）。
 *
 * 租约约束：短期 TTL + `maxLeases` 数量上限 + 审计字段脱敏（FrozenCredentialLease 不含
 * secret）。生命周期：acquire 签发 issued → release 回收（清除 secret）→ reconcile 把过期
 * issued 惰性转 expired（清除 secret）。
 *
 * 边界：
 * - 本文件只管凭据租约与受控 secret 暴露，不含实际 spawn；broker 的 execute 属后续接线。
 * - secret 的 child 注入方式（fd/stdin）由 execute 层决定，本文件只提供受控取数。
 * - 凭据未核验（authority.verify 未通过）前上层不应 acquire，本层不反向依赖 authority，
 *   保持单测独立。
 */

export interface CredentialLeaseOptions {
  /** 租约数量上限，默认不限制。 */
  maxLeases?: number;
  /** 默认租约有效期（毫秒）。 */
  defaultTtlMs?: number;
  /** 时间源，测试可注入。 */
  now?: () => number;
  /** 随机 secret 源，测试可注入以获得可预测值。 */
  randomSecret?: () => string;
}

export type LeaseStatus = "issued" | "released" | "expired";

/** 脱敏元数据：绝不含 secret。 */
export interface FrozenCredentialLease {
  leaseId: string;
  grantId: string;
  status: LeaseStatus;
  issuedAt: number;
  expiresAt: number;
}

export type AcquireResult =
  | { ok: true; lease: FrozenCredentialLease }
  | { ok: false; reason: "empty-grant-id" | "limit" | "invalid-ttl" };

export type MaterializeResult =
  | { ok: true; secret: string }
  | { ok: false; reason: "not-found" | "released" | "expired" };

export interface CredentialLeaseManager {
  acquire(grantId: string, ttlMs?: number): AcquireResult;
  release(leaseId: string): boolean;
  reconcile(): number;
  get(leaseId: string): FrozenCredentialLease | undefined;
  list(): FrozenCredentialLease[];
  /**
   * 唯一暴露 secret 的受控接口：仅供 execute 层向受控 executor child 注入，不落日志。
   * 禁止将返回值写入日志/审计/响应。
   */
  materializeSecret(leaseId: string): MaterializeResult;
}

/** 默认租约有效期：5 分钟。 */
const DEFAULT_LEASE_TTL_MS = 5 * 60_000;

/** 默认随机 secret：32 字节十六进制，与同仓库 randomUUID 风格一致的密码学随机源。 */
function defaultRandomSecret(): string {
  return randomBytes(32).toString("hex");
}

/** 内部记录：lease 脱敏元数据 + 仅内存的 secret，二者分离存储保证脱敏接口拿不到 secret。 */
interface LeaseRecord {
  lease: FrozenCredentialLease;
  /** released/expired 时清除为 null。 */
  secret: string | null;
}

export function createCredentialLeaseManager(
  options: CredentialLeaseOptions = {},
): CredentialLeaseManager {
  const maxLeases = options.maxLeases ?? Number.POSITIVE_INFINITY;
  const defaultTtlMs = options.defaultTtlMs ?? DEFAULT_LEASE_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const randomSecret = options.randomSecret ?? defaultRandomSecret;
  const records = new Map<string, LeaseRecord>();

  /** 脱敏元数据浅拷贝：不含 secret。 */
  function cloneLease(lease: FrozenCredentialLease): FrozenCredentialLease {
    return { ...lease };
  }

  return {
    acquire(grantId, ttlMs) {
      if (!grantId.trim()) {
        return { ok: false, reason: "empty-grant-id" };
      }
      if (ttlMs !== undefined && ttlMs <= 0) {
        return { ok: false, reason: "invalid-ttl" };
      }
      if (records.size >= maxLeases) {
        return { ok: false, reason: "limit" };
      }
      const issuedAt = now();
      const effectiveTtlMs = ttlMs ?? defaultTtlMs;
      const lease: FrozenCredentialLease = {
        leaseId: randomUUID(),
        grantId,
        status: "issued",
        issuedAt,
        expiresAt: issuedAt + effectiveTtlMs,
      };
      // secret 只存内部 Map，不在返回结构里。
      records.set(lease.leaseId, { lease, secret: randomSecret() });
      return { ok: true, lease: cloneLease(lease) };
    },

    release(leaseId) {
      const record = records.get(leaseId);
      if (!record) return false;
      // 仅 issued 可回收；已 released/expired 再 release 返回 false。
      if (record.lease.status !== "issued") return false;
      record.lease.status = "released";
      record.secret = null;
      return true;
    },

    reconcile() {
      let changed = 0;
      for (const record of records.values()) {
        if (record.lease.status !== "issued") continue;
        if (now() <= record.lease.expiresAt) continue;
        record.lease.status = "expired";
        record.secret = null;
        changed += 1;
      }
      return changed;
    },

    get(leaseId) {
      const record = records.get(leaseId);
      return record ? cloneLease(record.lease) : undefined;
    },

    list() {
      return [...records.values()].map((record) => cloneLease(record.lease));
    },

    materializeSecret(leaseId) {
      const record = records.get(leaseId);
      if (!record) return { ok: false, reason: "not-found" };
      if (record.lease.status === "released") return { ok: false, reason: "released" };
      if (record.lease.status === "expired") return { ok: false, reason: "expired" };
      // status === "issued"：惰性过期并清除 secret，未过期才返回 secret。
      if (now() > record.lease.expiresAt) {
        record.lease.status = "expired";
        record.secret = null;
        return { ok: false, reason: "expired" };
      }
      return { ok: true, secret: record.secret ?? "" };
    },
  };
}
