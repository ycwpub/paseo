import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import SettingsScreen from "@/screens/settings-screen";
import { normalizeProjectSettingsRouteId } from "@/utils/host-routes";

export default function EditScriptToolRoute() {
  const params = useLocalSearchParams<{
    serverId?: string | string[];
    toolId?: string | string[];
  }>();
  const serverId = normalizeProjectSettingsRouteId(params.serverId);
  const toolId = normalizeProjectSettingsRouteId(params.toolId);
  const view = useMemo(
    () => ({ kind: "script-tool" as const, serverId, toolId }),
    [serverId, toolId],
  );
  return (
    <HostRouteBootstrapBoundary>
      <SettingsScreen view={view} />
    </HostRouteBootstrapBoundary>
  );
}
