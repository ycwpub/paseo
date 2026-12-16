import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import SettingsScreen from "@/screens/settings-screen";
import { normalizeProjectSettingsRouteId } from "@/utils/host-routes";

export default function EditCliLoginProfileRoute() {
  const params = useLocalSearchParams<{
    serverId?: string | string[];
    profileId?: string | string[];
  }>();
  const serverId = normalizeProjectSettingsRouteId(params.serverId);
  const profileId = normalizeProjectSettingsRouteId(params.profileId);
  const view = useMemo(
    () => ({ kind: "cli-login-profile" as const, serverId, profileId }),
    [serverId, profileId],
  );
  return (
    <HostRouteBootstrapBoundary>
      <SettingsScreen view={view} />
    </HostRouteBootstrapBoundary>
  );
}
