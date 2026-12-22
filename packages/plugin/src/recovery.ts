/** 与 AgentManager 在 daemon 优雅停止时使用的取消原因保持一致。 */
export const DAEMON_SHUTDOWN_CANCEL_REASON = "daemon shutdown";

export type RecoveryOwner = "normal" | "internal";

const INTERNAL_RECOVERY_ORIGINS = new Set([
  "injected",
  "maintenance",
  "handoff",
  "internal",
  "scheduled",
  "schedule",
]);

export interface RecoveryOwnerInput {
  background?: boolean | null;
  internal?: boolean | null;
  owner?: unknown;
  parentAgentId?: string | null;
  metadata?: Readonly<Record<string, unknown>>;
  /** 当前轮次接受的请求是否来自注入消息。 */
  injectedMessage?: boolean;
}

/** 宿主侧捕获与插件侧审计共用的恢复归属判定。 */
export function classifyRecoveryOwner(input: RecoveryOwnerInput): RecoveryOwner {
  const metadata = input.metadata ?? {};
  const origin = metadata["agent-dock-workbench.origin"] ?? metadata.origin;
  const owner = metadata["agent-dock-workbench.recoveryOwner"] ?? metadata.managedBy;
  const internal =
    Boolean(input.internal) ||
    Boolean(input.owner) ||
    Boolean(input.background) ||
    Boolean(input.parentAgentId) ||
    Boolean(input.injectedMessage) ||
    INTERNAL_RECOVERY_ORIGINS.has(String(origin)) ||
    (Boolean(owner) && owner !== "agent-dock-workbench") ||
    typeof metadata.scheduleId === "string";
  return internal ? "internal" : "normal";
}

export interface RecoveryTimelineEntry {
  turnId?: string | null;
  timestamp?: string | null;
}

/** 取指定轮次在时间线中的最后活动时间。 */
export function latestRecoveryActivity(
  entries: readonly RecoveryTimelineEntry[],
  turnId: string,
): number | undefined {
  let latest: number | undefined;
  for (const entry of entries) {
    if (entry.turnId !== turnId) continue;
    const timestamp =
      typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
    if (Number.isFinite(timestamp) && (latest === undefined || timestamp > latest))
      latest = timestamp;
  }
  return latest;
}

export type RecoveryCandidateOutcome = "open" | "completed" | "failed" | "canceled";

/** 持久化的 lastTurnOutcome 到恢复候选 outcome 的统一映射。 */
export function recoveryCandidateOutcome(
  lastTurnOutcome: "running" | "completed" | "failed" | "canceled" | undefined,
): RecoveryCandidateOutcome {
  return lastTurnOutcome && lastTurnOutcome !== "running" ? lastTurnOutcome : "open";
}

export type RecoveryOutcomeGuardReason = "user_stopped" | "outcome_received";

/** 已完成或用户停止的轮次不允许恢复。 */
export function recoveryOutcomeGuardReason(
  lastTurnOutcome: "running" | "completed" | "failed" | "canceled" | undefined,
): RecoveryOutcomeGuardReason | null {
  if (lastTurnOutcome === "canceled") return "user_stopped";
  if (lastTurnOutcome === "completed" || lastTurnOutcome === "failed") return "outcome_received";
  return null;
}
