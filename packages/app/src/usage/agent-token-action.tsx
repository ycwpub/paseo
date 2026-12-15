import { TokenStatisticsAction } from "./token-statistics-action";

export function AgentTokenAction({
  serverId,
  agentId,
  refreshable,
}: {
  serverId: string;
  agentId: string;
  refreshable: boolean;
}) {
  if (!refreshable) return null;
  return <TokenStatisticsAction serverId={serverId} taskId={agentId} taskType="agent" />;
}
