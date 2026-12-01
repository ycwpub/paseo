import type { AgentWaitState } from "@getpaseo/protocol/messages";

export function visibleAgentWaitState(
  status: string | undefined,
  wait: AgentWaitState | null | undefined,
): AgentWaitState | null {
  if (status === "running" || status === "initializing") return wait ?? null;
  if ((status === "idle" || status === "error") && wait?.reason === "provider") return wait;
  return null;
}
