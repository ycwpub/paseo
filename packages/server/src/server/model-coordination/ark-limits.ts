import { ARK_AGENTS, type ArkAgent, type ArkConnection } from "@getpaseo/protocol/ark-models";
import {
  normalizeArkConnections,
  type NormalizedArkConnection,
  type NormalizedArkModel,
} from "@getpaseo/protocol/ark-model-normalization";
import type { AggregatorModelLimit } from "@getpaseo/protocol/model-coordination";

export interface ResolvedArkModelLimit {
  connectionId: string;
  modelId: string;
  endpoint: string;
  key: string;
  tokensPerMinute?: number;
  maxConcurrency?: number;
}

export function arkModelLimitKey(connectionId: string, endpoint: string): string {
  return `model:${connectionId}:${endpoint}`;
}

function aggregatedModelNames(
  connection: NormalizedArkConnection,
  modelId: string,
  model: NormalizedArkModel,
): string[] {
  return Array.from(
    new Set([
      model.endpoint,
      modelId,
      `${connection.id}/${model.endpoint}`,
      `${connection.id}/${modelId}`,
    ]),
  );
}

/** Build TPM rules to inject into the transparent aggregator runtime snapshot. */
export function collectArkModelLimits(
  connections: Record<string, ArkConnection> | undefined,
): AggregatorModelLimit[] {
  if (!connections || !Object.keys(connections).length) return [];
  let normalized;
  try {
    normalized = normalizeArkConnections(connections);
  } catch {
    return [];
  }
  const limits: AggregatorModelLimit[] = [];
  for (const connection of Object.values(normalized.connections)) {
    for (const [modelId, model] of Object.entries(connection.models)) {
      if (!model.tokensPerMinute || model.tokensPerMinute <= 0) continue;
      limits.push({
        key: arkModelLimitKey(connection.id, model.endpoint),
        models: aggregatedModelNames(connection, modelId, model),
        tokensPerMinute: model.tokensPerMinute,
      });
    }
  }
  return limits;
}

function providerConnection(
  normalized: ReturnType<typeof normalizeArkConnections>,
  provider: string,
): { connection: NormalizedArkConnection; agent?: ArkAgent } | undefined {
  const canonicalProvider = normalized.references.providerIds[provider] ?? provider;
  for (const connection of Object.values(normalized.connections)) {
    if (connection.legacyAliases.providerIds?.includes(canonicalProvider)) {
      const agent = ARK_AGENTS.find((candidate) => canonicalProvider.endsWith(`-${candidate}`));
      return { connection, agent };
    }
    const agent = ARK_AGENTS.find(
      (candidate) => canonicalProvider === `${connection.id}-${candidate}`,
    );
    if (agent) return { connection, agent };
  }
  return undefined;
}

function resolveModel(
  connection: NormalizedArkConnection,
  agent: ArkAgent | undefined,
  requestedModel: string | null | undefined,
): { modelId: string; model: NormalizedArkModel } | undefined {
  const models = connection.models;
  const pick = (modelId: string | undefined) =>
    modelId && Object.hasOwn(models, modelId) ? { modelId, model: models[modelId]! } : undefined;
  if (requestedModel) {
    const direct = pick(requestedModel);
    if (direct) return direct;
    const endpointMatch = Object.entries(models).find(
      ([, model]) => model.endpoint === requestedModel,
    );
    if (endpointMatch) return { modelId: endpointMatch[0], model: endpointMatch[1] };
    const stripped = requestedModel.replace(/^[^/]+\//u, "");
    const strippedMatch = endpointMatch
      ? undefined
      : Object.entries(models).find(
          ([id, model]) => id === stripped || model.endpoint === stripped,
        );
    if (strippedMatch) return { modelId: strippedMatch[0], model: strippedMatch[1] };
    const refs = connection.legacyAliases.modelRefs ?? [];
    const matches = refs.filter((ref) => ref.modelId === requestedModel);
    const specific = matches.filter(
      (ref) => (!agent || ref.agent === agent) && ref.providerId !== undefined,
    );
    for (const ref of specific.length ? specific : matches) {
      const resolved = pick(ref.targetModelId);
      if (resolved) return resolved;
    }
    return undefined;
  }
  const fallback =
    pick(connection.defaultModelId) ??
    (agent
      ? Object.entries(models)
          .filter(([, model]) => model.agents.includes(agent))
          .map(([modelId, model]) => ({ modelId, model }))[0]
      : Object.entries(models).map(([modelId, model]) => ({ modelId, model }))[0]);
  return fallback;
}

/** Resolve the Ark model rate limit for an agent's provider/model pair. */
export function resolveArkModelLimit(
  connections: Record<string, ArkConnection> | undefined,
  input: { provider: string; model?: string | null },
): ResolvedArkModelLimit | null {
  if (!connections || !Object.keys(connections).length) return null;
  let normalized;
  try {
    normalized = normalizeArkConnections(connections);
  } catch {
    return null;
  }
  const matched = providerConnection(normalized, input.provider);
  if (!matched) return null;
  const resolved = resolveModel(matched.connection, matched.agent, input.model);
  if (!resolved) return null;
  const { modelId, model } = resolved;
  if (!model.tokensPerMinute && !model.maxConcurrency) return null;
  return {
    connectionId: matched.connection.id,
    modelId,
    endpoint: model.endpoint,
    key: arkModelLimitKey(matched.connection.id, model.endpoint),
    ...(model.tokensPerMinute ? { tokensPerMinute: model.tokensPerMinute } : {}),
    ...(model.maxConcurrency ? { maxConcurrency: model.maxConcurrency } : {}),
  };
}

export function modelLockKeyForLimit(limit: ResolvedArkModelLimit): string {
  return limit.key;
}
