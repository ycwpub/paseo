import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { visibleAgentWaitState, visibleAgentRunLiveness } from "./visible-wait-state";

export function withReplicaWaitState<T extends Pick<Agent, "status">>(
  agent: T,
  snapshot: AgentSnapshotPayload,
): T & Pick<Agent, "waitState" | "runLiveness" | "pendingPrompt"> {
  return {
    ...agent,
    waitState: visibleAgentWaitState(snapshot.status, snapshot.waitState),
    runLiveness: visibleAgentRunLiveness(snapshot.status, snapshot.runLiveness),
    pendingPrompt: snapshot.pendingPrompt ?? null,
  };
}

export function applyReplicaWaitStates(
  serverId: string,
  snapshots: readonly AgentSnapshotPayload[],
): void {
  useSessionStore.getState().setAgents(serverId, (current) => {
    let next = current;
    for (const snapshot of snapshots) {
      const agent = current.get(snapshot.id);
      if (!agent || agent.updatedAt.toISOString() !== snapshot.updatedAt) continue;
      if (next === current) next = new Map(current);
      next.set(snapshot.id, withReplicaWaitState(agent, snapshot));
    }
    return next;
  });
}
