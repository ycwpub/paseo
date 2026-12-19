import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { MODEL_AGGREGATOR_DEFAULT_PORT } from "@getpaseo/protocol/model-aggregator";
import type { AggregatorRuntimeExtras } from "../model-aggregator/store.js";
import { loadAggregatorConfig } from "../model-aggregator/store.js";
import { aggregatorDirectory } from "../model-aggregator/paths.js";
import { getModelCoordinationService } from "./service.js";
import { collectArkModelLimits } from "./ark-limits.js";

function connectHost(host: string): string {
  const trimmed = host.trim();
  if (trimmed === "0.0.0.0" || trimmed === "::" || trimmed === "[::]") return "127.0.0.1";
  return trimmed.includes(":") && !trimmed.startsWith("[") ? `[${trimmed}]` : trimmed;
}

export async function buildAggregatorRuntimeExtras(
  home: string,
  connections: Record<string, ArkConnection> | undefined,
): Promise<AggregatorRuntimeExtras> {
  const service = getModelCoordinationService(home);
  const localSecret = await service.localSecret();
  const settings = await service.clientSettings();
  const config = settings.config;
  const aggregator = await loadAggregatorConfig(aggregatorDirectory(home)).catch(() => undefined);
  const localUrl = `http://${connectHost(aggregator?.host ?? "127.0.0.1")}:${aggregator?.port ?? MODEL_AGGREGATOR_DEFAULT_PORT}`;
  const remoteTarget =
    settings.url && settings.url !== localUrl
      ? { url: settings.url, ...(settings.secret ? { clientSecret: settings.secret } : {}) }
      : {};
  return {
    modelLimits: collectArkModelLimits(connections),
    coordination: {
      enabled: config?.enabled !== false,
      secret: localSecret,
      ...remoteTarget,
      fallbackLocal: settings.fallbackLocal,
      tpmWaitMs: settings.tpmWaitMs,
      lockWaitMs: settings.lockWaitMs,
    },
  };
}
