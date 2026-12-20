import type { LarkCommandExecution } from "@getpaseo/protocol/channel/lark/command-types";

export const COMMAND_RESTART_CANCELLED = "服务重启，执行已取消";
export const COMMAND_RESTART_WAITING = "服务重启，等待原 Agent 续跑结果";

export function commandRecoveryPending(execution: LarkCommandExecution): boolean {
  return Boolean(
    execution.agentId &&
    execution.identity &&
    !execution.identityDelivery &&
    !execution.replyMessageId &&
    ((execution.status === "running" && execution.error === COMMAND_RESTART_WAITING) ||
      (execution.status === "cancelled" && execution.error === COMMAND_RESTART_CANCELLED)),
  );
}
