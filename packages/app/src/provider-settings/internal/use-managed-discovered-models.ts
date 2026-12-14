import { useState } from "react";
import type { AgentModelDefinition } from "@getpaseo/protocol/agent-types";
import { resolveProviderDiscoveredModels } from "./discovered-models";

export function useManagedDiscoveredModels(
  serverId: string,
  provider: string,
  currentModels: AgentModelDefinition[] | undefined,
  refreshing: boolean,
) {
  const [previous, setPrevious] = useState(() => ({
    serverId,
    provider,
    currentModels,
    cache: resolveProviderDiscoveredModels({
      serverId,
      provider,
      currentModels,
      providerSnapshotRefreshing: false,
      previousCache: null,
    }).cache,
  }));
  const result = resolveProviderDiscoveredModels({
    serverId,
    provider,
    currentModels,
    providerSnapshotRefreshing: refreshing,
    previousCache: previous.cache,
  });
  if (
    previous.serverId !== serverId ||
    previous.provider !== provider ||
    previous.currentModels !== currentModels
  ) {
    setPrevious({ serverId, provider, currentModels, cache: result.cache });
  }
  return result.models;
}
