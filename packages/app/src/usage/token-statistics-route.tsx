import { useMemo } from "react";
import { useLocalSearchParams } from "expo-router";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import SettingsScreen from "@/screens/settings-screen";
import { normalizeProjectSettingsRouteId } from "@/utils/host-routes";
import { UsageTaskTypeSchema } from "@getpaseo/protocol/usage/usage-scope-messages";
import { type Scope, type ScopeFilters } from "./usage-scope-model";

export function TokenStatisticsRoute() {
  const params = useLocalSearchParams<{
    serverId?: string;
    projectId?: string;
    botId?: string;
    taskId?: string;
    taskType?: string;
    scope?: string;
  }>();
  const serverId = normalizeProjectSettingsRouteId(params.serverId);
  const filters = useMemo<ScopeFilters>(() => {
    const taskType = UsageTaskTypeSchema.safeParse(params.taskType);
    return {
      ...(params.projectId ? { projectId: params.projectId } : {}),
      ...(params.botId ? { botId: params.botId } : {}),
      ...(params.taskId && taskType.success
        ? { taskId: params.taskId, taskType: taskType.data }
        : {}),
    };
  }, [params.projectId, params.botId, params.taskId, params.taskType]);
  const initialScope: Scope =
    params.scope === "task" || params.scope === "bot" ? params.scope : "project";
  const view = useMemo(
    () => ({
      kind: "token-statistics" as const,
      serverId,
      initialFilters: filters,
      initialScope,
    }),
    [serverId, filters, initialScope],
  );
  return (
    <HostRouteBootstrapBoundary>
      <SettingsScreen view={view} />
    </HostRouteBootstrapBoundary>
  );
}
