import { useCallback, useMemo } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { Button } from "@/components/ui/button";
import { normalizeProjectSettingsRouteId } from "@/utils/host-routes";
import { UsageTaskTypeSchema } from "@getpaseo/protocol/usage/usage-scope-messages";
import { UsageScopeScreen } from "./usage-scope-screen";
import { type ScopeFilters } from "./usage-scope-model";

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
  const router = useRouter();
  const hostParams = useMemo(() => ({ serverId }), [serverId]);
  const back = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: "/settings/hosts/[serverId]/usage", params: hostParams });
  }, [router, hostParams]);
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
  return (
    <HostRouteBootstrapBoundary>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.content}>
          <Button size="sm" variant="outline" onPress={back}>
            返回
          </Button>
          <UsageScopeScreen
            serverId={serverId}
            initialFilters={filters}
            initialScope={
              params.scope === "task" || params.scope === "bot" ? params.scope : "project"
            }
          />
        </View>
      </ScrollView>
    </HostRouteBootstrapBoundary>
  );
}
const styles = StyleSheet.create((theme) => ({
  container: { padding: theme.spacing[4], backgroundColor: theme.colors.background, flexGrow: 1 },
  content: { maxWidth: 1100, width: "100%", alignSelf: "center", gap: theme.spacing[4] },
}));
