import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { resolveArkWireBaseUrl } from "@getpaseo/protocol/ark-endpoint";
import type {
  AggregatorApiImport,
  AggregatorConfig,
  AggregatorRoute,
  AggregatorTarget,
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
export function importApiProvidersIntoAggregator(
  existing: AggregatorConfig,
  connections: Record<string, ArkConnection>,
): ApiProviderImportResult {
  const nextTargets = [...existing.targets];
  const nextRoutes = [...existing.routes];
  let targetCount = 0;
  let routeCount = 0;
  let modelCount = 0;

  for (const [connectionId, connection] of Object.entries(connections)) {
    const normalized = normalizeArkConnection(connection);
    const targetId = `api-${connectionId}`;
    const endpoints = [
      ...new Set(
        Object.values(normalized.models)
          .map((model) => model.endpoint)
          .filter((endpoint): endpoint is string => Boolean(endpoint)),
      ),
    ];
    if (endpoints.length === 0 && normalized.endpoint) endpoints.push(normalized.endpoint);
    if (endpoints.length === 0) continue;

    const baseUrl = resolveArkWireBaseUrl(connection.base_url, connection.wire_api);
    const target: AggregatorTarget = {
      id: targetId,
      name: connection.providerName ?? connection.name ?? connectionId,
      baseUrl,
      auth: { type: "bearer", envKey: connection.api_key },
      models: endpoints,
    };

    const targetIndex = nextTargets.findIndex((item) => item.id === targetId);
    if (targetIndex >= 0) nextTargets[targetIndex] = target;
    else nextTargets.push(target);
    targetCount += 1;

    const routePrefix = `route_api_${connectionId}_`;
    const keptRoutes = nextRoutes.filter((route) => !route.id.startsWith(routePrefix));
    nextRoutes.length = 0;
    nextRoutes.push(...keptRoutes);

    endpoints.forEach((endpoint, index) => {
      const model = Object.values(normalized.models).find((item) => item.endpoint === endpoint);
      const label = model?.name ? `${model.name} (${endpoint})` : endpoint;
      const route: AggregatorRoute = {
        id: `${routePrefix}${index}`,
        name: `API · ${connection.name ?? connectionId} · ${label}`,
        enabled: true,
        match: "exact",
        pattern: endpoint,
        priority: 110 + index,
        targetId,
      };
      nextRoutes.push(route);
      routeCount += 1;
      modelCount += 1;
    });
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
