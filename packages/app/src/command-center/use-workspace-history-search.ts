import { useMemo } from "react";
import { useAgentHistory } from "@/hooks/use-agent-history";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import {
  groupArchivedWorkspaces,
  type ArchivedWorkspace,
} from "@/archived-workspaces/internal/group";

const NO_AGENTS: readonly AggregatedAgent[] = [];
const NO_WORKSPACES: ArchivedWorkspace[] = [];
const NO_ACTIVE_IDS = new Map<string, ReadonlySet<string>>();

/** Both active and archived hits; Command Center merges them with its live workspace directory. */
export function useWorkspaceHistorySearch(query: string, options: { enabled: boolean }) {
  const trimmed = query.trim();
  const search = useDebouncedValue(trimmed, 200);
  const enabled = options.enabled && trimmed.length > 0;
  const history = useAgentHistory({
    search,
    enabled: enabled && search.length > 0,
    searchableHostsOnly: true,
    keepPreviousResults: true,
  });
  const matchedByHost =
    enabled &&
    search === trimmed &&
    history.isSearchSupported &&
    !history.isError &&
    !history.isLoading &&
    !history.isPreviousResults;
  const workspaces = useMemo(
    () =>
      enabled
        ? groupArchivedWorkspaces({ agents: history.agents, activeIds: NO_ACTIVE_IDS })
        : NO_WORKSPACES,
    [enabled, history.agents],
  );
  return {
    workspaces,
    // Never authorize body-only results from an earlier query during debounce or loading.
    matchedAgents: matchedByHost ? history.agents : NO_AGENTS,
    matchedByHost,
    pending: enabled && !matchedByHost,
  };
}
