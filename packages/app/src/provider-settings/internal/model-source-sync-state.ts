import { useCallback, useState } from "react";
import type { AgentProvider } from "@getpaseo/protocol/agent-types";
import type { ModelSourceStatus, ModelSourceSyncReport } from "@getpaseo/protocol/model-sources";
import type { ModelSourcePruneTarget } from "./model-source-prune-sheet";

type Translate = (key: string, options?: Record<string, unknown>) => string;

interface SyncClient {
  syncModelSources(options?: { provider?: AgentProvider; sourceId?: string }): Promise<{
    reports: ModelSourceSyncReport[];
    sources: ModelSourceStatus[];
    staleModels?: string[];
    error: string | null;
  }>;
  pruneStaleModels(options: { provider: AgentProvider }): Promise<{
    removed: string[];
    error: string | null;
  }>;
}

export function useModelSourceSyncState({
  client,
  provider,
  configuredModels,
  refreshSnapshot,
  t,
}: {
  client: SyncClient | null;
  provider: string;
  configuredModels: ReadonlyArray<{ id: string; label: string }> | undefined;
  refreshSnapshot: (providers?: AgentProvider[]) => Promise<void>;
  t: Translate;
}) {
  const [statuses, setStatuses] = useState<ModelSourceStatus[]>([]);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<"sync" | "prune" | null>(null);
  const [reports, setReports] = useState<ModelSourceSyncReport[]>([]);
  const [pruneMessage, setPruneMessage] = useState<string | null>(null);
  const [pruneTargets, setPruneTargets] = useState<ModelSourcePruneTarget[] | null>(null);

  const applyResult = useCallback(
    (result: Awaited<ReturnType<SyncClient["syncModelSources"]>>) => {
      setStatuses(result.sources.filter((status) => status.provider === provider));
      setReports(result.reports);
    },
    [provider],
  );

  const syncNow = useCallback(async () => {
    if (!client) return;
    setSyncing("sync");
    setSyncError(null);
    setPruneMessage(null);
    try {
      const result = await client.syncModelSources({ provider });
      if (result.error) throw new Error(result.error);
      applyResult(result);
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : String(error));
    } finally {
      setSyncing(null);
    }
  }, [applyResult, client, provider]);

  const syncAndPreviewPrune = useCallback(async () => {
    if (!client) return;
    setSyncing("prune");
    setSyncError(null);
    setPruneMessage(null);
    try {
      const result = await client.syncModelSources({ provider });
      if (result.error) throw new Error(result.error);
      applyResult(result);
      if (result.reports.some((report) => !report.ok) || result.staleModels === undefined) {
        throw new Error(t("modelSources.pruneUnavailable"));
      }
      if (result.staleModels.length === 0) {
        setPruneMessage(t("modelSources.pruneNothing"));
        return;
      }
      const labels = new Map((configuredModels ?? []).map((model) => [model.id, model.label]));
      setPruneTargets(result.staleModels.map((id) => ({ id, label: labels.get(id) ?? id })));
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : String(error));
    } finally {
      setSyncing(null);
    }
  }, [applyResult, client, configuredModels, provider, t]);

  const confirmPrune = useCallback(async () => {
    if (!client) throw new Error("Host disconnected");
    const result = await client.pruneStaleModels({ provider: provider as AgentProvider });
    if (result.error) throw new Error(result.error);
    setPruneTargets(null);
    setPruneMessage(t("modelSources.pruneResult", { removed: result.removed.length }));
    await refreshSnapshot([provider as AgentProvider]).catch(() => undefined);
  }, [client, provider, refreshSnapshot, t]);

  const closePrune = useCallback(() => setPruneTargets(null), []);

  return {
    statuses,
    setStatuses,
    reports,
    syncing,
    syncError,
    setSyncError,
    pruneMessage,
    pruneTargets,
    syncNow,
    syncAndPreviewPrune,
    confirmPrune,
    closePrune,
  };
}
