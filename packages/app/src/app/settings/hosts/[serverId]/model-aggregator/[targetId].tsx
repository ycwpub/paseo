import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import SettingsScreen from "@/screens/settings-screen";
import { normalizeProjectSettingsRouteId } from "@/utils/host-routes";
import type { AggregatorSourceType } from "@getpaseo/protocol/model-aggregator";

export default function SettingsHostModelAggregatorTargetRoute() {
  const params = useLocalSearchParams<{
    serverId?: string | string[];
    targetId?: string | string[];
    sourceType?: string | string[];
  }>();
  const serverId = normalizeProjectSettingsRouteId(params.serverId);
  const targetId = normalizeProjectSettingsRouteId(params.targetId) || "new";
  const rawSourceType = normalizeProjectSettingsRouteId(params.sourceType);
  const newSourceType: AggregatorSourceType | undefined =
    rawSourceType === "ferry" || rawSourceType === "ark" ? rawSourceType : undefined;
  const view = useMemo(
    () => ({
      kind: "model-aggregator-target" as const,
      serverId,
      targetId,
      ...(targetId === "new" && newSourceType ? { newSourceType } : {}),
    }),
    [serverId, targetId, newSourceType],
  );
  return (
    <HostRouteBootstrapBoundary>
      <SettingsScreen view={view} />
    </HostRouteBootstrapBoundary>
  );
}
