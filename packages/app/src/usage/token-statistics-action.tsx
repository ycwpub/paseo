import { useCallback } from "react";
import { useRouter } from "expo-router";
import { Button } from "@/components/ui/button";
import { scopeRoute, type ScopeFilters } from "./usage-scope-model";

export function TokenStatisticsAction({
  serverId,
  projectId,
  botId,
  taskId,
  taskType,
  provider,
  model,
}: ScopeFilters & { serverId: string }) {
  const router = useRouter();
  const open = useCallback(
    () =>
      router.push(scopeRoute(serverId, { projectId, botId, taskId, taskType, provider, model })),
    [router, serverId, projectId, botId, taskId, taskType, provider, model],
  );
  return (
    <Button size="sm" variant="outline" onPress={open}>
      Token 统计
    </Button>
  );
}
