import { isCancelledError, type QueryClient } from "@tanstack/react-query";
import type { AgentProvider } from "@getpaseo/protocol/agent-types";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  providerSnapshotCache,
  ProviderSnapshotCacheMissError,
  type ProviderSnapshotCache,
} from "@/data/provider-snapshot-cache";
import { agentCommandsQueryRoot } from "@/hooks/agent-commands-query";
import {
  isProvidersSnapshotHomeScope,
  providersSnapshotQueryKey,
  providersSnapshotQueryRoot,
  providersSnapshotRequestOptions,
} from "@/data/providers-snapshot";

type GetProvidersSnapshotResult = Awaited<ReturnType<DaemonClient["getProvidersSnapshot"]>>;
type RefreshProvidersSnapshotResult = Awaited<ReturnType<DaemonClient["refreshProvidersSnapshot"]>>;

export type ProvidersSnapshotClient = Pick<
  DaemonClient,
  "getProvidersSnapshot" | "refreshProvidersSnapshot"
>;

export async function fetchProvidersSnapshot(input: {
  client: ProvidersSnapshotClient;
  serverId: string;
  cwd: string | null;
  cache?: ProviderSnapshotCache;
  signal?: AbortSignal;
}): Promise<GetProvidersSnapshotResult> {
  const checkCancelled = () => {
    if (input.signal?.aborted) {
      throw input.signal.reason ?? new Error("Provider snapshot read cancelled");
    }
  };
  const cache = input.cache ?? providerSnapshotCache;
  const cached = await cache.read(input.serverId, input.cwd);
  checkCancelled();
  const snapshot = await input.client.getProvidersSnapshot(
    providersSnapshotRequestOptions({ cwd: input.cwd, ifNoneMatch: cached?.hash }),
  );
  checkCancelled();
  if (snapshot.notModified) {
    if (!cached) {
      throw new ProviderSnapshotCacheMissError();
    }
    return { ...snapshot, entries: cached.entries };
  }
  if (snapshot.compactSnapshot && snapshot.snapshotHash) {
    await cache.write({
      serverId: input.serverId,
      cwd: input.cwd,
      hash: snapshot.snapshotHash,
      generatedAt: snapshot.generatedAt,
      compactSnapshot: snapshot.compactSnapshot,
    });
    checkCancelled();
  }
  return snapshot;
}

export async function refreshAndApplyProvidersSnapshot(input: {
  client: ProvidersSnapshotClient;
  queryClient: QueryClient;
  serverId: string;
  cwd: string | null;
  providers?: AgentProvider[];
  cache?: ProviderSnapshotCache;
}): Promise<RefreshProvidersSnapshotResult> {
  const refreshResult = await input.client.refreshProvidersSnapshot(
    providersSnapshotRequestOptions({ cwd: input.cwd, providers: input.providers }),
  );
  const queryKey = providersSnapshotQueryKey(input.serverId, input.cwd);
  await input.queryClient.cancelQueries({ queryKey, exact: true }, { revert: false });
  try {
    await input.queryClient.fetchQuery({
      queryKey,
      staleTime: 0,
      queryFn: ({ signal }) =>
        fetchProvidersSnapshot({
          client: input.client,
          serverId: input.serverId,
          cwd: input.cwd,
          cache: input.cache,
          signal,
        }),
    });
  } catch (error) {
    // A newer push cancels this read and has already applied the authoritative
    // directory. The explicit refresh itself was acknowledged successfully.
    if (!isCancelledError(error)) throw error;
  }
  void input.queryClient.invalidateQueries({
    queryKey: agentCommandsQueryRoot(input.serverId),
    exact: false,
  });
  if (isProvidersSnapshotHomeScope(input.cwd)) {
    void input.queryClient.invalidateQueries({
      queryKey: providersSnapshotQueryRoot(input.serverId),
      exact: false,
    });
  }
  return refreshResult;
}

export function refetchProvidersSnapshotOnSelectorOpen(
  queryClient: QueryClient,
  queryKey: ReturnType<typeof providersSnapshotQueryKey>,
): Promise<void> {
  // Replica data is push-driven and has an infinite staleTime. A read lets the
  // daemon check its catalog TTL without forcing expensive provider discovery.
  return queryClient.refetchQueries({ queryKey, exact: true, type: "active" });
}
