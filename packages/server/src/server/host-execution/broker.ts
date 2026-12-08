import { classifyCommand, type CommandClass, type CommandPolicy } from "./command-policy.js";

/**
 * B16 读写身份分离 —— 执行决策 broker。
 *
 * 接纳时冻结可信真人 principal 与 policy revision；dispatch 前重核 identity 与规则，
 * 后来的消息不得替换 actor。分类结果映射为 machine/actor/deny：read 可由宿主机器身份
 * 执行，write 需要 actor 授权，unknown/deny 一律拒绝。凭据只向受控 executor child
 * 注入，不进 Agent prompt/env/log（本层只做决策，不含凭据）。
 */

export type ExecutionDecision = "machine" | "actor" | "deny";

export interface FrozenExecutionPrincipal {
  principal: string;
  unionId: string | null;
  openId: string | null;
}

export interface HostExecutionRequest {
  executable: string;
  args: readonly string[];
  policy: CommandPolicy;
  /** 接纳时冻结的 policy revision。 */
  policyVersion: number;
  /** 接纳时冻结的可信真人 principal。 */
  actor: FrozenExecutionPrincipal;
}

export interface ExecutionDecisionResult {
  decision: ExecutionDecision;
  class: CommandClass;
  reason: string | null;
}

export function resolveExecutionDecision(input: HostExecutionRequest): ExecutionDecisionResult {
  if (!input.actor.principal.trim()) {
    return { decision: "deny", class: "deny", reason: "missing actor principal" };
  }
  if (input.policy.version !== input.policyVersion) {
    return { decision: "deny", class: "deny", reason: "policy revision mismatch" };
  }
  const cls = classifyCommand({
    executable: input.executable,
    args: input.args,
    policy: input.policy,
  });
  switch (cls) {
    case "deny":
      return { decision: "deny", class: cls, reason: "denied by policy" };
    case "read":
      return { decision: "machine", class: cls, reason: null };
    case "write":
      return { decision: "actor", class: cls, reason: null };
    case "unknown":
      return { decision: "deny", class: cls, reason: "unclassified command" };
  }
}
