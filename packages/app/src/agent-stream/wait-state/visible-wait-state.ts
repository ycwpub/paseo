import type { AgentWaitState } from "@getpaseo/protocol/messages";
import type { AgentRunLiveness } from "@getpaseo/protocol/agent-wait-state";

export function visibleAgentWaitState(
  status: string | undefined,
  wait: AgentWaitState | null | undefined,
): AgentWaitState | null {
  if (status === "running" || status === "initializing") return wait ?? null;
  if ((status === "idle" || status === "error") && wait?.reason === "provider") return wait;
  return null;
}

export function visibleAgentRunLiveness(
  status: string | undefined,
  liveness: AgentRunLiveness | null | undefined,
): AgentRunLiveness | null {
  return status === "running" ||
    status === "initializing" ||
    status === "idle" ||
    status === "error"
    ? (liveness ?? null)
    : null;
}
