import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import type { NavigateToAgentInput } from "@/utils/navigate-to-agent/resolve";

export interface AgentHistorySnapshot {
  workspaceId?: string | null;
  archivedAt?: Date | null;
  updatedAt?: Date;
}

export function projectAgentHistoryEntry(
  agent: AggregatedAgent,
  input: { serverLabel?: string; snapshot?: AgentHistorySnapshot },
): AggregatedAgent {
  const snapshot = input.snapshot;
  // History lastActivityAt carries updatedAt; optimistic archives also have their own timestamp.
  const cachedVersion = Math.max(agent.lastActivityAt.getTime(), agent.archivedAt?.getTime() ?? 0);
  const snapshotVersion = Math.max(
    snapshot?.updatedAt?.getTime() ?? 0,
    snapshot?.archivedAt?.getTime() ?? 0,
  );
  return {
    ...agent,
    serverLabel: input.serverLabel ?? agent.serverLabel,
    archivedAt:
      snapshot?.archivedAt !== undefined && snapshotVersion >= cachedVersion
        ? snapshot.archivedAt
        : agent.archivedAt,
  };
}

export interface AgentHistorySelectionDeps {
  readAgentSnapshot: (serverId: string, agentId: string) => AgentHistorySnapshot | undefined;
  fetchAgentDetail: (serverId: string, agentId: string) => Promise<AgentHistorySnapshot | null>;
  navigateToAgent: (input: NavigateToAgentInput) => string;
}

export async function openAgentHistoryEntry(
  agent: AggregatedAgent,
  deps: AgentHistorySelectionDeps,
): Promise<void> {
  const serverId = agent.serverId;
  const agentId = agent.id;
  const snapshot = deps.readAgentSnapshot(serverId, agentId);
  if (agent.archivedAt || snapshot?.archivedAt || !snapshot) {
    try {
      const fetched = await deps.fetchAgentDetail(serverId, agentId);
      if (fetched) {
        deps.navigateToAgent({
          serverId,
          agentId,
          workspaceId: fetched.workspaceId,
          pin: true,
          asTab: true,
        });
        return;
      }
    } catch {
      // Fall through to the archived history entry's workspace metadata.
    }
  }
  deps.navigateToAgent({
    serverId,
    agentId,
    workspaceId: snapshot?.workspaceId ?? agent.workspaceId,
    // History is an explicit open even before its cached row learns about an archive.
    // Reconciliation releases the pin when the agent is active again.
    pin: true,
    asTab: true,
  });
}
