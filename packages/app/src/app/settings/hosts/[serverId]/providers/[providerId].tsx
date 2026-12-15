import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import SettingsScreen from "@/screens/settings-screen";
import { normalizeProjectSettingsRouteId } from "@/utils/host-routes";
import { parseArkPageParams } from "@/provider-settings/internal/ark-page-route";

export default function SettingsHostProviderDetailRoute() {
  const params = useLocalSearchParams<{
    serverId?: string | string[];
    providerId?: string | string[];
    apiPage?: string | string[];
    modelId?: string | string[];
    agent?: string | string[];
    create?: string | string[];
  }>();
  const serverId = normalizeProjectSettingsRouteId(params.serverId);
  const providerId = normalizeProjectSettingsRouteId(params.providerId);
  const view = useMemo(
    () => ({
      kind: "provider" as const,
      serverId,
      providerId,
      apiPage: parseArkPageParams({
        apiPage: params.apiPage,
        modelId: params.modelId,
        agent: params.agent,
        create: params.create,
      }),
    }),
    [providerId, serverId, params.apiPage, params.modelId, params.agent, params.create],
  );

  return (
    <HostRouteBootstrapBoundary>
      <SettingsScreen view={view} />
    </HostRouteBootstrapBoundary>
  );
}
