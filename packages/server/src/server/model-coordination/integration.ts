import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import type { AggregatorRuntimeExtras } from "../model-aggregator/store.js";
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
  const localUrl = config ? `http://${connectHost(config.host)}:${config.port}` : undefined;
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
      ...(config ? { listenHost: config.host, listenPort: config.port } : {}),
      fallbackLocal: settings.fallbackLocal,
      tpmWaitMs: settings.tpmWaitMs,
      lockWaitMs: settings.lockWaitMs,
    },
  };
}
