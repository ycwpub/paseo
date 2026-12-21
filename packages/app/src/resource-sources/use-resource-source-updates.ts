import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type {
  PluginInstallSource,
  PluginUpdatePreview,
  PluginUpdateResult,
} from "@getpaseo/protocol/messages";
import { useToast } from "@/contexts/toast-api-context";
import { pluginsQueryKey } from "@/data/plugin";
import { usePlugins } from "@/hooks/use-plugins";
import { pluginUpdatesQueryKey } from "@/plugins/gallery/operations";
import { usePluginUpdates } from "@/plugins/gallery/queries";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  buildResourceSourceOptions,
  DEFAULT_RESOURCE_SOURCE_KEY,
  groupResourceSourceUpdates,
  parseResourceSourceKey,
  resolveResourceSourceUpdates,
  type ResourceSourceKind,
  type ResourceSourceUpdateGroup,
  type ResourceSourceUpdateItem,
} from "./model";
import { resourceSourceSelectionKey, useResourceSourceStore } from "./store";

/** How often a connected app re-checks the selected download source while a page is open. */
export const RESOURCE_SOURCE_CHECK_INTERVAL_MS = 30 * 60_000;

interface ResourceSourceUpdateClient {
  applyPluginUpdates(
    proposals: ResourceSourceUpdateGroup["proposals"],
  ): Promise<PluginUpdateResult[]>;
  installPlugin(source: PluginInstallSource): Promise<{ error: string | null }>;
}

async function applyResourceSourceGroup(
  client: ResourceSourceUpdateClient,
  group: ResourceSourceUpdateGroup,
  fallbackError: string,
): Promise<void> {
  if (group.targetKind === "managed") {
    const results = await client.applyPluginUpdates(group.proposals);
    const failed = results.find((result) => result.outcome !== "updated");
    if (failed) throw new Error(failed.error ?? fallbackError);
    return;
  }
  if (!group.marketplaceId || !group.marketplaceEntryName) throw new Error(fallbackError);
  const result = await client.installPlugin({
    type: "marketplace",
    marketplaceId: group.marketplaceId,
    pluginName: group.marketplaceEntryName,
  });
  if (result.error) throw new Error(result.error);
}

export function useResourceSourceUpdates(serverId: string, kind: ResourceSourceKind) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "pluginManagement");
  const previewsSupported = useHostFeature(serverId, "pluginSourceUpdates");
  const enabled = connected && Boolean(client) && supported;
  const plugins = usePlugins(serverId, { enabled: supported });
  const previews = usePluginUpdates(serverId);
  const selectionKey = resourceSourceSelectionKey(serverId, kind);
  const sourceKey = useResourceSourceStore(
    (state) => state.selections[selectionKey] ?? DEFAULT_RESOURCE_SOURCE_KEY,
  );
  const lastCheckedAt = useResourceSourceStore(
    (state) => state.lastCheckedAt[selectionKey] ?? null,
  );
  const setSelectionValue = useResourceSourceStore((state) => state.setSelection);
  const setLastCheckedAtValue = useResourceSourceStore((state) => state.setLastCheckedAt);
  const [checking, setChecking] = useState(false);
  const [updatingPluginIds, setUpdatingPluginIds] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const source = useMemo(() => parseResourceSourceKey(sourceKey), [sourceKey]);
  const sourceOptions = useMemo(
    () =>
      buildResourceSourceOptions(plugins.marketplaces, {
        registry: t("settings.host.resourceSources.sources.pluginRegistry"),
        marketplace: (name) =>
          t("settings.host.resourceSources.sources.pluginMarketplace", { name }),
      }),
    [plugins.marketplaces, t],
  );
  const items = useMemo(
    () =>
      resolveResourceSourceUpdates({
        kind,
        source,
        plugins: plugins.plugins,
        previews: previewsSupported ? (previews.data ?? []) : [],
      }),
    [kind, plugins.plugins, previews.data, previewsSupported, source],
  );

  const setSourceKey = useCallback(
    (value: string) => {
      setSelectionValue(selectionKey, value);
      setError(null);
    },
    [selectionKey, setSelectionValue],
  );

  const checkNow = useCallback(async () => {
    if (!client || !enabled) return;
    setChecking(true);
    setError(null);
    try {
      const [state, nextPreviews] = await Promise.all([
        client.listUnifiedPlugins({ refresh: true }),
        previewsSupported
          ? client.previewPluginUpdates()
          : Promise.resolve<PluginUpdatePreview[]>([]),
      ]);
      if (state.error) throw new Error(state.error);
      queryClient.setQueryData(pluginsQueryKey(serverId), {
        plugins: state.plugins,
        marketplaces: state.marketplaces,
      });
      if (previewsSupported) {
        queryClient.setQueryData<PluginUpdatePreview[]>(
          pluginUpdatesQueryKey(serverId),
          nextPreviews,
        );
      }
      setLastCheckedAtValue(selectionKey, Date.now());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setChecking(false);
    }
  }, [
    client,
    enabled,
    previewsSupported,
    queryClient,
    selectionKey,
    serverId,
    setLastCheckedAtValue,
  ]);

  const checkedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const key = `${serverId}:${kind}`;
    if (checkedKeyRef.current === key) return;
    checkedKeyRef.current = key;
    if (lastCheckedAt === null || Date.now() - lastCheckedAt >= RESOURCE_SOURCE_CHECK_INTERVAL_MS) {
      void checkNow();
    }
  }, [checkNow, enabled, kind, lastCheckedAt, serverId]);

  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      void checkNow();
    }, RESOURCE_SOURCE_CHECK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [checkNow, enabled]);

  const updateItems = useCallback(
    async (selected: readonly ResourceSourceUpdateItem[]) => {
      if (!client || !enabled || selected.length === 0) return;
      const groups = groupResourceSourceUpdates(selected);
      if (groups.length === 0) return;
      setUpdatingPluginIds(new Set(groups.map((group) => group.pluginId)));
      setError(null);
      let updatedCount = 0;
      let updatedName = "";
      const failures: string[] = [];
      try {
        for (const group of groups) {
          try {
            await applyResourceSourceGroup(
              client,
              group,
              t("settings.host.resourceSources.updateFailedGeneric"),
            );
            updatedCount += 1;
            updatedName = group.pluginDisplayName;
          } catch (caught) {
            failures.push(caught instanceof Error ? caught.message : String(caught));
          }
        }
        if (updatedCount > 0) {
          toast.show(
            updatedCount === 1
              ? t("settings.host.resourceSources.updatedOne", { name: updatedName })
              : t("settings.host.resourceSources.updatedMany", { count: updatedCount }),
            { variant: "success" },
          );
        }
        if (failures.length > 0) {
          const message = failures.join("; ");
          setError(message);
          toast.error(t("settings.host.resourceSources.updateFailed", { message }));
        }
      } finally {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: pluginsQueryKey(serverId) }),
          previewsSupported
            ? queryClient.invalidateQueries({ queryKey: pluginUpdatesQueryKey(serverId) })
            : Promise.resolve(),
        ]);
        setUpdatingPluginIds(new Set());
      }
    },
    [client, enabled, previewsSupported, queryClient, serverId, t, toast],
  );

  const updateAll = useCallback(() => updateItems(items), [items, updateItems]);

  return {
    supported,
    connected,
    enabled,
    sourceKey,
    sourceOptions,
    setSourceKey,
    items,
    lastCheckedAt,
    checking,
    updating: updatingPluginIds.size > 0,
    updatingPluginIds,
    error,
    checkNow,
    updateItems,
    updateAll,
  };
}
