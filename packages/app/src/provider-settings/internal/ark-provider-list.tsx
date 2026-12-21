import { ModelScenarioList } from "@/model-scenarios/model-scenario-list";
import { ModelApiEntryPanel } from "@/model-api/model-api-entry-panel";
import { ModelAggregatorPanel } from "./model-aggregator-overview";
import { ModelAggregatorAgentSection } from "./model-aggregator-agent-card";
import { ProviderList, type ProviderListProps } from "./provider-list";

/**
 * Keep the native provider list in independent sections.
 * API model provider management, legacy LiteLLM protocol conversion and the
 * unified coordination settings are all folded into the model aggregator
 * panel, so they no longer render standalone top-level entries here.
 */
export function ArkProviderList(props: ProviderListProps) {
  return (
    <>
      <ProviderList {...props} />
      <ModelScenarioList serverId={props.serverId} />
      <ModelAggregatorPanel serverId={props.serverId} />
      <ModelAggregatorAgentSection serverId={props.serverId} />
      <ModelApiEntryPanel serverId={props.serverId} />
    </>
  );
}
