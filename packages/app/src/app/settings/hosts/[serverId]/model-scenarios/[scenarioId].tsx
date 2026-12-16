import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import SettingsScreen from "@/screens/settings-screen";
import { normalizeProjectSettingsRouteId } from "@/utils/host-routes";

export default function ModelScenarioDetailRoute() {
  const params = useLocalSearchParams<{
    serverId?: string | string[];
    scenarioId?: string | string[];
  }>();
  const serverId = normalizeProjectSettingsRouteId(params.serverId);
  const id = normalizeProjectSettingsRouteId(params.scenarioId);
  const scenarioId = id === "new" ? undefined : id;
  const view = useMemo(
    () => ({ kind: "model-scenario" as const, serverId, scenarioId }),
    [serverId, scenarioId],
  );
  return (
    <HostRouteBootstrapBoundary>
      <SettingsScreen view={view} />
    </HostRouteBootstrapBoundary>
  );
}
