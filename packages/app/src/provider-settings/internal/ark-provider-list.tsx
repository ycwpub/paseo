import { ModelScenarioList } from "@/model-scenarios/model-scenario-list";
import { ModelApiEntryPanel } from "@/model-api/model-api-entry-panel";
import { ModelAggregatorPanel } from "./model-aggregator-overview";
import { ModelCoordinationPanel } from "./model-coordination-panel";
import { ModelGatewayPanel } from "./model-gateway-panel";
import { ProviderList, type ProviderListProps } from "./provider-list";

/**
 * Keep the native provider list in independent sections.
 * API model provider management has been folded into the model aggregator
 * (models are now configured as Ferry / Ark targets), so its standalone
 * entry is no longer rendered here while legacy config remains importable.
 */
export function ArkProviderList(props: ProviderListProps) {
  return (
    <>
      <ProviderList {...props} />
      <ModelScenarioList serverId={props.serverId} />
      <ModelGatewayPanel serverId={props.serverId} />
      <ModelAggregatorPanel serverId={props.serverId} />
      <ModelCoordinationPanel serverId={props.serverId} />
      <ModelApiEntryPanel serverId={props.serverId} />
    </>
  );
}
