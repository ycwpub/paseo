import { useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import { collectModelScenarioReferences } from "@getpaseo/protocol/model-scenarios";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import { useDaemonConfig } from "@/hooks/use-daemon-config";

const events = [
  "channel.lark.status_changed",
  "channel.lark.command.changed",
  "channel.lark.substitute.changed",
  "channel.lark.group_processor.changed",
] as const;
export function useModelScenarioReferences(serverId: string) {
  const { config } = useDaemonConfig(serverId);
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "modelScenarios");
  const personalSupported = useHostFeature(serverId, "larkUserIdentity");
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => ["model-scenario-references", serverId, config?.modelScenarios],
    [serverId, config?.modelScenarios],
  );
  const enabled = Boolean(client && connected && supported);
  const query = useFetchQuery({
    queryKey,
    dataShape: "list",
    staleTimeMs: 5000,
    enabled,
    refetchOnMount: "always",
    refetchInterval: 5000,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      const [channel, commands, modes, processors, personal, schedules] = await Promise.all([
        client.getLarkChannelStatus(),
        client.listLarkCommands(),
        client.listLarkSubstituteModes(),
        client.listLarkGroupMessageProcessors(),
        personalSupported ? client.manageLarkUserIdentity({ op: "list" }) : null,
        client.scheduleList(),
      ]);
      for (const result of [channel, commands, modes, processors, schedules])
        if (result.error) throw new Error(result.error);
      if (personal?.error) throw new Error(personal.error);
      if (!channel.status) throw new Error("飞书配置不可用");
      return collectModelScenarioReferences({
        bots: channel.status.bots,
        commands: commands.configs,
        modes: [
          ...new Map(
            [...(personal?.modes ?? []), ...modes.modes].map((mode) => [mode.id, mode]),
          ).values(),
        ],
        processors: processors.processors,
        scenarios: config?.modelScenarios,
        schedules: schedules.schedules.map(({ id, name, status, target }) => ({
          id,
          name,
          status,
          target:
            target.type === "new-agent"
              ? {
                  type: target.type,
                  config: {
                    modelScenarioId: target.config.modelScenarioId,
                    models: target.config.models,
                  },
                }
              : { type: target.type },
        })),
      });
    },
  });
  useEffect(() => {
    if (!client || !enabled) return;
    const unsubscribe = events.map((event) =>
      client.on(event, () => {
        void queryClient.invalidateQueries({ queryKey });
      }),
    );
    const observation = client.observeEvents(["channel.lark.command.changed"]);
    void observation.ready
      .then(() => queryClient.invalidateQueries({ queryKey }))
      .catch(() => undefined);
    return () => {
      unsubscribe.forEach((stop) => stop());
      void observation.release().catch(() => undefined);
    };
  }, [client, enabled, queryClient, queryKey]);
  return {
    references: query.data ?? [],
    ready: enabled && query.isSuccess && !query.isFetching,
    error: query.error,
    refresh: query.refetch,
  };
}
