import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import type { AggregatorRuntimeExtras } from "../model-aggregator/store.js";
import { getModelCoordinationService } from "./service.js";
import { collectArkModelLimits } from "./ark-limits.js";

export async function buildAggregatorRuntimeExtras(
  home: string,
  connections: Record<string, ArkConnection> | undefined,
): Promise<AggregatorRuntimeExtras> {
  const settings = await getModelCoordinationService(home).clientSettings();
  return {
    modelLimits: collectArkModelLimits(connections),
    coordination: {
      ...(settings.url ? { url: settings.url } : {}),
      ...(settings.secret ? { secret: settings.secret } : {}),
      fallbackLocal: settings.fallbackLocal,
      tpmWaitMs: settings.tpmWaitMs,
    },
  };
}
