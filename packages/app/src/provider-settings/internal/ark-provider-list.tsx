import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { ArkConnections } from "./ark-connections";
import { ModelScenarioList } from "@/model-scenarios/model-scenario-list";
import { ModelApiEntryPanel } from "@/model-api/model-api-entry-panel";
import { ModelAggregatorPanel } from "./model-aggregator-overview";
import { ModelCoordinationPanel } from "./model-coordination-panel";
import { ModelGatewayPanel } from "./model-gateway-panel";
import { ProviderList, type ProviderListProps } from "./provider-list";

/** Keep the native provider list and managed connections in independent sections. */
export function ArkProviderList(props: ProviderListProps) {
  const connected = useHostRuntimeIsConnected(props.serverId) && props.serverId.length > 0;
  return (
    <>
      <ProviderList {...props} />
      <ModelScenarioList serverId={props.serverId} />
      <ArkConnections serverId={props.serverId} frame={props.sheetFrame} connected={connected} />
      <ModelGatewayPanel serverId={props.serverId} />
      <ModelAggregatorPanel serverId={props.serverId} />
      <ModelCoordinationPanel serverId={props.serverId} />
      <ModelApiEntryPanel serverId={props.serverId} />
    </>
  );
}
