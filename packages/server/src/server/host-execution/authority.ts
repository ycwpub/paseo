import { randomUUID } from "node:crypto";
import type { FrozenExecutionPrincipal } from "./broker.js";

/**
 * B16 读写身份分离 —— 可信真人 principal 的授权 grant 状态机与 auth recovery。
 *
 * write 类命令需要 actor 授权。授权以 grant 记录表达：接纳时冻结可信真人 principal 与
 * Agent/session/turn/policy revision，dequeue 与实际 dispatch 前再走 `verify` 重核身份、
 * 策略 revision 与 grant 有效期。grant 初始为 pending 且未核验，凭据/身份未通过 `verify`
 * 前 `active` 不得成立；缺 grant 或未核验时进入受控 pending，由 `startRecovery` 触发 auth
 * recovery，绝不回退为 machine-write。
 *
 * 边界：本文件只负责授权 grant 状态机，不含凭据。credential-lease.ts 的凭据租约与 broker
 * 的 execute 属后续接线，此处不实现凭据注入与 spawn。身份以冻结的 principal 为准，后来的
 * 消息不得替换 actor。
 */

export type GrantStatus = "pending" | "active" | "expired" | "revoked";

export interface AuthorityOptions {
  /** grant 数量上限，默认不限制。 */
  maxGrants?: number;
  /** 默认授权有效期（毫秒）。 */
  defaultGrantTtlMs?: number;
  /** 时间源，测试可注入。 */
  now?: () => number;
}

export interface FrozenActorGrant {
  grantId: string;
  /** 接纳时冻结的可信真人 principal。 */
  principal: FrozenExecutionPrincipal;
  /** 接纳时冻结的 Agent/session/turn 与 policy revision。 */
  agentId: string;
  sessionId: string;
  turnId: string;
  policyRevision: number;
  status: GrantStatus;
  /** 凭据/身份是否已核验。 */
  verified: boolean;
  grantedAt: number;
  expiresAt: number;
}

export type GrantResult =
  | { ok: true; grant: FrozenActorGrant }
  | { ok: false; reason: "missing-principal" | "limit" };

export type RecoveryResult =
  | { ok: true; grant: FrozenActorGrant }
  | { ok: false; reason: "not-found" | "already-active" | "revoked" };

export type VerifyResult =
  | { ok: true; grant: FrozenActorGrant }
  | {
      ok: false;
      reason:
        | "not-found"
        | "identity-mismatch"
        | "policy-revision-mismatch"
        | "expired"
        | "revoked";
    };

export interface ExecutionAuthority {
  grant(input: {
    principal: FrozenExecutionPrincipal;
    agentId: string;
    sessionId: string;
    turnId: string;
    policyRevision: number;
    ttlMs?: number;
  }): GrantResult;

  startRecovery(grantId: string): RecoveryResult;

  verify(
    grantId: string,
    input: { principal: FrozenExecutionPrincipal; policyRevision: number },
  ): VerifyResult;

  revoke(grantId: string): boolean;

  get(grantId: string): FrozenActorGrant | undefined;

  /** 过期 grant 惰性转 expired（供 reconcile），返回被标记 expired 的数量。 */
  reconcile(): number;
}

/** 默认授权有效期：5 分钟。 */
const DEFAULT_GRANT_TTL_MS = 5 * 60_000;

export function createExecutionAuthority(options: AuthorityOptions = {}): ExecutionAuthority {
  const maxGrants = options.maxGrants ?? Number.POSITIVE_INFINITY;
  const defaultGrantTtlMs = options.defaultGrantTtlMs ?? DEFAULT_GRANT_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const grants = new Map<string, FrozenActorGrant>();

  /**
   * 身份匹配：principal.principal 必须相等；unionId/openId 仅在双方都非空时参与比较，
   * 一方为空视为未提供，不作限制。
   */
  function principalsMatch(a: FrozenExecutionPrincipal, b: FrozenExecutionPrincipal): boolean {
    if (a.principal !== b.principal) return false;
    if (a.unionId && b.unionId && a.unionId !== b.unionId) return false;
    if (a.openId && b.openId && a.openId !== b.openId) return false;
    return true;
  }

  /** 惰性过期：active/pending 且已过有效期则转 expired，返回是否发生转换。 */
  function expireIfNeeded(grant: FrozenActorGrant): boolean {
    if (grant.status !== "active" && grant.status !== "pending") return false;
    if (now() <= grant.expiresAt) return false;
    grant.status = "expired";
    return true;
  }

  function cloneGrant(grant: FrozenActorGrant): FrozenActorGrant {
    return { ...grant, principal: { ...grant.principal } };
  }

  return {
    grant(input) {
      if (!input.principal.principal.trim()) {
        return { ok: false, reason: "missing-principal" };
      }
      if (grants.size >= maxGrants) {
        return { ok: false, reason: "limit" };
      }
      const grantedAt = now();
      const ttlMs = input.ttlMs ?? defaultGrantTtlMs;
      const grant: FrozenActorGrant = {
        grantId: randomUUID(),
        principal: { ...input.principal },
        agentId: input.agentId,
        sessionId: input.sessionId,
        turnId: input.turnId,
        policyRevision: input.policyRevision,
        status: "pending",
        verified: false,
        grantedAt,
        expiresAt: grantedAt + ttlMs,
      };
      grants.set(grant.grantId, grant);
      return { ok: true, grant: cloneGrant(grant) };
    },

    startRecovery(grantId) {
      const grant = grants.get(grantId);
      if (!grant) return { ok: false, reason: "not-found" };
      if (grant.status === "active") return { ok: false, reason: "already-active" };
      if (grant.status === "revoked") return { ok: false, reason: "revoked" };
      // 自动触发 auth recovery：重置为受控 pending，保留冻结身份；re-auth 成功后由上层
      // 重新授发有效期（credential-lease 接线，本文件不实现）。
      grant.status = "pending";
      grant.verified = false;
      return { ok: true, grant: cloneGrant(grant) };
    },

    verify(grantId, input) {
      const grant = grants.get(grantId);
      if (!grant) return { ok: false, reason: "not-found" };
      if (grant.status === "revoked") return { ok: false, reason: "revoked" };
      // 未过期判定：先惰性转 expired 再判，已 expired 的 grant 也在此拒绝。
      if (expireIfNeeded(grant) || grant.status === "expired") {
        return { ok: false, reason: "expired" };
      }
      if (!principalsMatch(grant.principal, input.principal)) {
        return { ok: false, reason: "identity-mismatch" };
      }
      if (grant.policyRevision !== input.policyRevision) {
        return { ok: false, reason: "policy-revision-mismatch" };
      }
      grant.status = "active";
      grant.verified = true;
      return { ok: true, grant: cloneGrant(grant) };
    },

    revoke(grantId) {
      const grant = grants.get(grantId);
      if (!grant) return false;
      // 任意状态可撤销；撤销后 verify 恒拒绝。
      grant.status = "revoked";
      return true;
    },

    get(grantId) {
      const grant = grants.get(grantId);
      return grant ? cloneGrant(grant) : undefined;
    },

    reconcile() {
      let changed = 0;
      for (const grant of grants.values()) {
        if (expireIfNeeded(grant)) changed += 1;
      }
      return changed;
    },
  };
}
