import path from "node:path";
import type { DaemonTarget } from "../../utils/daemon-target.js";

export function selfControlBlockReason(
  action: "stop" | "restart",
  target: DaemonTarget,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const agentId = env.PASEO_AGENT_ID?.trim();
  if (!agentId || /^(1|true|yes)$/i.test(env.PASEO_ALLOW_SELF_RESTART?.trim() ?? "")) return;
  const ownHome = env.PASEO_AGENT_DAEMON_HOME;
  if (target.kind === "instance" && ownHome && path.resolve(target.home) !== path.resolve(ownHome))
    return;
  return `Agent ${agentId} 正在此 daemon 中运行，${action === "stop" ? "停止" : "重启"}可能中断当前任务。请使用 paseo dev 隔离验证；如已获用户授权，可设置 PASEO_ALLOW_SELF_RESTART=1。`;
}

export function assertDaemonControlAllowed(action: "stop" | "restart", target: DaemonTarget): void {
  const message = selfControlBlockReason(action, target);
  if (message) throw Object.assign(new Error(message), { code: "SELF_DAEMON_CONTROL_BLOCKED" });
}
