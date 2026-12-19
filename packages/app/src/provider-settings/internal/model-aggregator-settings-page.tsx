import { ModelAggregatorConfigPanel } from "./model-aggregator-panel";

export function ModelAggregatorSettingsPage({ serverId }: { serverId: string }) {
  return <ModelAggregatorConfigPanel serverId={serverId} />;
}
