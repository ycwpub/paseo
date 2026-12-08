import { resolveExecutionDecision, type HostExecutionRequest } from "./broker.js";
import type { ExecutionAuthority, VerifyResult } from "./authority.js";
import type { CredentialLeaseManager } from "./credential-lease.js";

/**
 * B16 读写身份分离 —— execute 执行接线（受控编排）。
 *
 * 把 broker 的执行决策、authority 的授权核验、credential-lease 的凭据租约与实际 spawn
 * 串成一条受控执行链：deny 拒绝、machine 直接以宿主机器身份执行（不涉及凭据）、actor 在
 * 授权核验通过后 acquire 短期凭据租约、materializeSecret 取出 secret 只注入 child env，
 * 并在 finally 中回收。secret 绝不写入 process.env / 日志 / 审计 / 返回结构。
 *
 * 边界：本层只做受控编排（决策→核验→凭据租约→spawn→回收），真实 child 的 sandbox 隔离、
 * OS 级权限边界属最终阶段另验，此处不实现真实进程 spawn，也不自称已过真实环境验证。
 * execute 不执行客户端 tools、不做 machine-write fallback：actor 缺 grant 或核验失败时
 * 直接拒绝，绝不降级为 machine 执行。
 */

export interface SpawnResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

/** 注入的 spawn 端口：execute 层唯一的子进程发起点，测试以 mock 替换。 */
export interface SpawnPort {
  (
    request: {
      executable: string;
      args: readonly string[];
      env: Record<string, string>;
    },
    signal: AbortSignal,
  ): Promise<SpawnResult>;
}

export interface HostCommandExecutorOptions {
  authority: ExecutionAuthority;
  credentialLease: CredentialLeaseManager;
  /** 注入的 spawn 端口；缺省时用占位实现（真实子进程属最终阶段另验）。 */
  spawn?: SpawnPort;
  /** 保留的时间源，供后续时间戳化审计使用；本层不依赖它做决策。 */
  now?: () => number;
}

export type ExecuteRejectReason =
  | "denied-by-policy"
  | "missing-grant"
  | "grant-invalid"
  | "grant-expired"
  | "grant-revoked"
  | "identity-mismatch"
  | "policy-revision-mismatch";

export type ExecuteOutcome =
  | { ok: true; decision: "machine" | "actor"; result: SpawnResult }
  | { ok: false; decision: "deny" | "actor"; reason: ExecuteRejectReason };

export interface HostCommandExecutor {
  execute(
    input: { request: HostExecutionRequest; grantId?: string },
    signal?: AbortSignal,
  ): Promise<ExecuteOutcome>;
}

/** authority.verify 的失败 reason。 */
type VerifyRejectReason = Extract<VerifyResult, { ok: false }>["reason"];

/**
 * authority.verify 失败 reason → ExecuteRejectReason。
 * not-found 视为 grant-invalid（grant 不存在/未核验），expired/revoked 单独成档，
 * identity/policy 不一致原样映射。
 */
function mapVerifyReason(reason: VerifyRejectReason): ExecuteRejectReason {
  switch (reason) {
    case "not-found":
      return "grant-invalid";
    case "expired":
      return "grant-expired";
    case "revoked":
      return "grant-revoked";
    case "identity-mismatch":
      return "identity-mismatch";
    case "policy-revision-mismatch":
      return "policy-revision-mismatch";
  }
}

/** 未注入真实 spawn 时的占位：真实子进程 sandbox 隔离属最终阶段另验，此处不接线。 */
function notWiredSpawn(
  _request: {
    executable: string;
    args: readonly string[];
    env: Record<string, string>;
  },
  _signal: AbortSignal,
): Promise<SpawnResult> {
  throw new Error("host command spawn 未接线：真实子进程 sandbox 隔离属最终阶段另验");
}

export function createHostCommandExecutor(
  options: HostCommandExecutorOptions,
): HostCommandExecutor {
  const { authority, credentialLease } = options;
  const spawn = options.spawn ?? notWiredSpawn;

  return {
    async execute(input, signal) {
      const { request, grantId } = input;
      const decision = resolveExecutionDecision(request);

      // 1. deny 决策：拒绝，不 spawn，不涉及凭据。
      if (decision.decision === "deny") {
        return { ok: false, decision: "deny", reason: "denied-by-policy" };
      }

      // 2. machine 决策：宿主机器身份直接执行，空 env，不涉及凭据。
      if (decision.decision === "machine") {
        const result = await spawn(
          { executable: request.executable, args: request.args, env: {} },
          signal ?? new AbortController().signal,
        );
        return { ok: true, decision: "machine", result };
      }

      // 3. actor 决策：必须有 grantId；缺 grantId 拒绝而非降级为 machine。
      if (!grantId) {
        return { ok: false, decision: "actor", reason: "missing-grant" };
      }

      const verified = authority.verify(grantId, {
        principal: request.actor,
        policyRevision: request.policyVersion,
      });
      if (!verified.ok) {
        return { ok: false, decision: "actor", reason: mapVerifyReason(verified.reason) };
      }

      const acquired = credentialLease.acquire(grantId);
      if (!acquired.ok) {
        return { ok: false, decision: "actor", reason: "grant-invalid" };
      }
      const leaseId = acquired.lease.leaseId;

      try {
        const materialized = credentialLease.materializeSecret(leaseId);
        if (!materialized.ok) {
          return { ok: false, decision: "actor", reason: "grant-invalid" };
        }
        // secret 只作为 child 的 env 注入，绝不写入 process.env / 日志 / 审计 / 返回结构。
        const result = await spawn(
          {
            executable: request.executable,
            args: request.args,
            env: { PASEO_ACTOR_CREDENTIAL: materialized.secret },
          },
          signal ?? new AbortController().signal,
        );
        return { ok: true, decision: "actor", result };
      } finally {
        // 无论 spawn 成功、materialize 失败还是 spawn 抛错（AbortError 等），都回收 secret；
        // 抛错向上传播，但绝不泄漏 secret。
        credentialLease.release(leaseId);
      }
    },
  };
}
