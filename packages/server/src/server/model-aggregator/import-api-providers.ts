import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { normalizeAggregatorBaseUrl } from "@getpaseo/protocol/model-aggregator-endpoint";
import type {
  AggregatorApiImport,
  AggregatorConfig,
  AggregatorTarget,
  AggregatorTargetModel,
} from "@getpaseo/protocol/model-aggregator";
import { validateAggregatorConfig } from "./routing.js";

export interface ApiProviderImportResult {
  config: AggregatorConfig;
  summary: AggregatorApiImport;
}

/**
 * Project existing Paseo API model providers into transparent aggregator targets.
 * Each connection keeps its credential as an env-var reference (`envKey`), so no
 * key value is copied into the aggregator config or secrets snapshot.
 */
// oxlint-disable-next-line complexity -- Migrates Ark connections, credentials, model metadata, prefixes and target match conditions while preserving existing aggregate targets.
export function importApiProvidersIntoAggregator(
  existing: AggregatorConfig,
  connections: Record<string, ArkConnection>,
): ApiProviderImportResult {
  // Drop the empty default Ark scaffold when importing real Ark connections so
  // the imported source can claim the unified `ark-` prefix.
  const nextTargets = existing.targets.filter(
    (target) =>
      !(
        target.id === "ark" &&
        target.sourceType === "ark" &&
        (!target.models || target.models.length === 0) &&
        target.match?.pattern === "ark-"
      ),
  );
  const nextRoutes = [...existing.routes];
  let targetCount = 0;
  let routeCount = 0;
  let modelCount = 0;

  for (const [connectionId, connection] of Object.entries(connections)) {
    const normalized = normalizeArkConnection(connection);
    const targetId = `api-${connectionId}`;
    const models: AggregatorTargetModel[] = [];
    const seen = new Set<string>();
    for (const model of Object.values(normalized.models)) {
      if (!model.endpoint || seen.has(model.endpoint)) continue;
      seen.add(model.endpoint);
      models.push({
        endpoint: model.endpoint,
        ...(model.metadata?.model ? { modelName: model.metadata.model } : {}),
        ...(model.name ? { displayName: model.name } : {}),
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
        ...(model.tokensPerMinute ? { tokensPerMinute: model.tokensPerMinute } : {}),
        ...(model.maxConcurrency ? { maxConcurrency: model.maxConcurrency } : {}),
        ...(model.metadata?.reasoningEfforts?.length
          ? { reasoningEfforts: model.metadata.reasoningEfforts }
          : {}),
      });
    }
    if (models.length === 0 && normalized.endpoint) {
      models.push({
        endpoint: normalized.endpoint,
        ...(normalized.metadata?.model ? { modelName: normalized.metadata.model } : {}),
        ...(normalized.name ? { displayName: normalized.name } : {}),
        ...(normalized.contextWindow ? { contextWindow: normalized.contextWindow } : {}),
      });
    }
    if (models.length === 0) continue;

    const baseUrl = normalizeAggregatorBaseUrl("ark", connection.base_url);
    const usedPrefixes = new Set(
      nextTargets
        .filter((item) => item.id !== targetId)
        .map((item) => item.modelMapping?.prefix)
        .filter((prefix): prefix is string => Boolean(prefix)),
    );
    const preferredPrefix = "ark-";
    const fallbackPrefix = `${connectionId.endsWith("-") ? connectionId : `${connectionId}-`}`;
    const prefix = usedPrefixes.has(preferredPrefix) ? fallbackPrefix : preferredPrefix;
    const target: AggregatorTarget = {
      id: targetId,
      name: connection.providerName ?? connection.name ?? connectionId,
      sourceType: "ark",
      baseUrl,
      wireApi: connection.wire_api,
      auth: { type: "bearer", envKey: connection.api_key },
      models,
      modelMapping: { prefix },
      match: {
        enabled: true,
        match: "prefix",
        pattern: prefix,
        priority: 110,
      },
    };

    const targetIndex = nextTargets.findIndex((item) => item.id === targetId);
    if (targetIndex >= 0) nextTargets[targetIndex] = target;
    else nextTargets.push(target);
    targetCount += 1;
    routeCount += 1;
    modelCount += models.length;

    const routePrefix = `route_api_${connectionId}_`;
    const keptRoutes = nextRoutes.filter((route) => !route.id.startsWith(routePrefix));
    nextRoutes.length = 0;
    nextRoutes.push(...keptRoutes);
  }

  const config = validateAggregatorConfig({
    ...existing,
    targets: nextTargets,
    routes: nextRoutes,
  });
  return {
    config,
    summary: {
      targetCount,
      routeCount,
      modelCount,
    },
  };
}
