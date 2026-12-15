import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import SettingsScreen from "@/screens/settings-screen";
import { normalizeProjectSettingsRouteId } from "@/utils/host-routes";

export default function ProcessEditorSettingsRoute() {
  const params = useLocalSearchParams<{
    serverId?: string | string[];
    processId?: string | string[];
  }>();
  const serverId = normalizeProjectSettingsRouteId(params.serverId);
  const routeId = normalizeProjectSettingsRouteId(params.processId);
  const processId = routeId === "new" ? undefined : routeId;
  const view = useMemo(
    () => ({ kind: "process-editor" as const, serverId, ...(processId ? { processId } : {}) }),
    [serverId, processId],
  );
  return (
    <HostRouteBootstrapBoundary>
      <SettingsScreen view={view} />
    </HostRouteBootstrapBoundary>
  );
}
