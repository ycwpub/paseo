import { ARK_AGENTS } from "./ark-models.js";
import { normalizeArkBaseUrl, resolveArkWireBaseUrl } from "./ark-endpoint.js";
import type {
  ArkAgent,
  ArkConnection,
  ArkLegacyAliases,
  ArkLegacyModelReference,
  ArkModel,
  ArkModelMetadata,
} from "./ark-models.js";

export type NormalizedArkModel = ArkModel & { agents: ArkAgent[] };
export type NormalizedArkConnection = ArkConnection & {
  models: Record<string, NormalizedArkModel>;
  legacyAliases: ArkLegacyAliases;
};

export type ArkModelReferenceMapping = ArkLegacyModelReference & { targetConnectionId: string };
export interface ArkReferenceMappings {
  connectionIds: Record<string, string>;
  providerIds: Record<string, string>;
  modelRefs: ArkModelReferenceMapping[];
}

export interface ArkNormalizationConflict {
  kind: "provider-name" | "model-name" | "model-context-window" | "model-metadata";
  connectionId: string;
  sourceConnectionId: string;
  modelId?: string;
  canonicalName?: string;
  conflictingName?: string;
  canonicalContextWindow?: number;
  conflictingContextWindow?: number;
  canonicalMetadata?: ArkModelMetadata;
  conflictingMetadata?: ArkModelMetadata;
}

export interface ArkConnectionsNormalizationResult {
  connections: Record<string, NormalizedArkConnection>;
  references: ArkReferenceMappings;
  conflicts: ArkNormalizationConflict[];
}

export { normalizeArkBaseUrl };

export function arkConnectionIdentity(
  connection: Pick<ArkConnection, "base_url" | "wire_api" | "api_key" | "proxy">,
): string {
  return JSON.stringify([
    resolveArkWireBaseUrl(connection.base_url, connection.wire_api),
    connection.wire_api,
    connection.api_key,
    connection.proxy?.mode === "direct" ? undefined : connection.proxy,
  ]);
}

function orderedAgents(agents: readonly ArkAgent[]): ArkAgent[] {
  return ARK_AGENTS.filter((agent) => agents.includes(agent));
}

function compare(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function referenceKey(ref: ArkLegacyModelReference): string {
  return JSON.stringify([ref.connectionId, ref.providerId, ref.agent, ref.modelId]);
}

function orderedReferences(
  refs: ArkLegacyModelReference[],
  stableRefs: ArkLegacyModelReference[],
): ArkLegacyModelReference[] {
  // Stable local IDs take precedence over raw endpoint and persisted aliases.
  const unique = new Map(stableRefs.map((ref) => [referenceKey(ref), { ...ref }]));
  const stableKeys = new Set(unique.keys());
  for (const ref of refs) {
    const key = referenceKey(ref);
    if (stableKeys.has(key)) continue;
    const existing = unique.get(key);
    if (existing && existing.targetModelId !== ref.targetModelId) {
      throw new Error(`Ambiguous model reference ${key}`);
    }
    unique.set(key, { ...existing, ...ref });
  }
  return [...unique.entries()].sort(([a], [b]) => compare(a, b)).map(([, ref]) => ref);
}

function modelReferences(
  connectionId: string,
  modelId: string,
  model: NormalizedArkModel,
): ArkLegacyModelReference[] {
  const refs: ArkLegacyModelReference[] = [{ connectionId, modelId, targetModelId: modelId }];
  if (model.endpoint !== modelId) {
    refs.push({ connectionId, modelId: model.endpoint, targetModelId: modelId });
  }
  for (const agent of model.agents) {
    refs.push({
      connectionId,
      providerId: `${connectionId}-${agent}`,
      agent,
      modelId,
      targetModelId: modelId,
    });
    if (agent === "opencode") {
      refs.push({
        connectionId,
        providerId: `${connectionId}-${agent}`,
        agent,
        modelId: `paseo-ark/${modelId}`,
        targetModelId: modelId,
      });
    }
    refs.push({
      connectionId,
      providerId: `${connectionId}-${agent}`,
      agent,
      modelId: agent === "opencode" ? `paseo-ark/${model.endpoint}` : model.endpoint,
      targetModelId: modelId,
    });
  }
  return refs;
}

function connectionModels(connection: ArkConnection): Record<string, ArkModel> {
  // COMPAT(arkSingleModel): added in v0.19.2, remove after 2027-06-15 once all persisted connections have models.
  return (
    connection.models ??
    (connection.endpoint
      ? {
          [connection.endpoint]: {
            endpoint: connection.endpoint,
            ...(connection.name !== undefined ? { name: connection.name } : {}),
            ...(connection.metadata !== undefined ? { metadata: connection.metadata } : {}),
            ...(connection.contextWindow !== undefined
              ? { contextWindow: connection.contextWindow }
              : {}),
            agents: connection.agents,
          },
        }
      : {})
  );
}

function connectionModelEntries(connection: ArkConnection): [string, ArkModel][] {
  const entries = Object.entries(connectionModels(connection)).sort(([a], [b]) => compare(a, b));
  const endpointIds = new Map<string, string>();
  // Reject before generating references so no local ID or model configuration is silently lost.
  for (const [id, model] of entries) {
    const existingId = endpointIds.get(model.endpoint);
    if (existingId !== undefined) {
      throw new Error(
        `Duplicate model endpoint ${JSON.stringify(model.endpoint)} in connection ${JSON.stringify(connection.id)}: ${JSON.stringify(existingId)}, ${JSON.stringify(id)}`,
      );
    }
    endpointIds.set(model.endpoint, id);
  }
  return entries;
}

function normalizeModelMetadata(
  connection: ArkConnection,
  endpoint: string,
  metadata: ArkModelMetadata,
): ArkModelMetadata {
  const normalized = structuredClone(metadata);
  // COMPAT(arkGatewayModelAlias): added in v0.19.2, remove after 2027-06-15 once affected models have been reverified.
  if (
    normalized.source === "response" &&
    [connection.id, ...(connection.legacyAliases?.connectionIds ?? [])].some(
      (id) => normalized.model === `${id}/${endpoint}`,
    )
  )
    delete normalized.model;
  return normalized;
}

/** Explicit post-validation normalization. Does not mutate the parsed wire record. */
export function normalizeArkConnection(connection: ArkConnection): NormalizedArkConnection {
  const models = Object.fromEntries(
    connectionModelEntries(connection).map(([id, model]) => [
      id,
      {
        ...model,
        ...(model.agentSettings ? { agentSettings: structuredClone(model.agentSettings) } : {}),
        ...(model.metadata
          ? {
              metadata: normalizeModelMetadata(connection, model.endpoint, model.metadata),
            }
          : {}),
        agents: orderedAgents(model.agents ?? connection.agents),
      },
    ]),
  );
  const defaultModelId =
    connection.defaultModelId && Object.hasOwn(models, connection.defaultModelId)
      ? connection.defaultModelId
      : Object.keys(models)[0];
  const defaultModel = defaultModelId === undefined ? undefined : models[defaultModelId];
  const agents = orderedAgents([
    ...connection.agents,
    ...Object.values(models).flatMap((model) => model.agents),
  ]);
  const aliases = connection.legacyAliases;
  const generatedRefs = Object.entries(models).flatMap(([id, model]) =>
    modelReferences(connection.id, id, model),
  );
  const legacyAliases: ArkLegacyAliases = {
    connectionIds: [...new Set([connection.id, ...(aliases?.connectionIds ?? [])])].sort(compare),
    providerIds: [
      ...new Set([
        ...agents.map((agent) => `${connection.id}-${agent}`),
        ...(aliases?.providerIds ?? []),
      ]),
    ].sort(compare),
    modelRefs: orderedReferences(
      [...(aliases?.modelRefs ?? []), ...generatedRefs],
      generatedRefs.filter(
        (ref) =>
          ref.modelId === ref.targetModelId ||
          (ref.agent === "opencode" && ref.modelId === `paseo-ark/${ref.targetModelId}`),
      ),
    ),
  };
  const normalized: NormalizedArkConnection = {
    ...connection,
    base_url: normalizeArkBaseUrl(connection.base_url),
    agents,
    models,
    endpoint: defaultModel?.endpoint ?? "",
    legacyAliases,
  };
  // The projection must not retain stale metadata after the default changes or is deleted.
  delete normalized.defaultModelId;
  delete normalized.name;
  delete normalized.metadata;
  delete normalized.contextWindow;
  if (defaultModelId !== undefined) normalized.defaultModelId = defaultModelId;
  if (defaultModel?.name !== undefined) normalized.name = defaultModel.name;
  if (defaultModel?.metadata !== undefined) normalized.metadata = defaultModel.metadata;
  if (defaultModel?.contextWindow !== undefined)
    normalized.contextWindow = defaultModel.contextWindow;
  return normalized;
}

function reportNameConflict(
  conflicts: ArkNormalizationConflict[],
  kind: "provider-name" | "model-name",
  canonical: NormalizedArkConnection,
  source: NormalizedArkConnection,
  canonicalName: string | undefined,
  conflictingName: string | undefined,
  modelId?: string,
): void {
  if (
    canonicalName !== undefined &&
    conflictingName !== undefined &&
    canonicalName !== conflictingName
  ) {
    conflicts.push({
      kind,
      connectionId: canonical.id,
      sourceConnectionId: source.id,
      ...(modelId !== undefined ? { modelId } : {}),
      canonicalName,
      conflictingName,
    });
  }
}

function equalMetadataArray(
  canonical: readonly string[] | undefined,
  source: readonly string[] | undefined,
): boolean {
  if (canonical === source) return true;
  if (canonical === undefined || source === undefined) return false;
  return canonical.length === source.length && canonical.every((value, i) => value === source[i]);
}

function equalMetadata(canonical: ArkModelMetadata, source: ArkModelMetadata): boolean {
  return (
    canonical.model === source.model &&
    canonical.contextWindow === source.contextWindow &&
    canonical.source === source.source &&
    equalMetadataArray(canonical.inputModalities, source.inputModalities) &&
    equalMetadataArray(canonical.reasoningEfforts, source.reasoningEfforts)
  );
}

function reportModelConflicts(
  conflicts: ArkNormalizationConflict[],
  canonical: NormalizedArkConnection,
  source: NormalizedArkConnection,
  existing: NormalizedArkModel,
  model: NormalizedArkModel,
  targetId: string,
): void {
  reportNameConflict(
    conflicts,
    "model-name",
    canonical,
    source,
    existing.name,
    model.name,
    targetId,
  );
  if (
    existing.contextWindow !== undefined &&
    model.contextWindow !== undefined &&
    existing.contextWindow !== model.contextWindow
  ) {
    conflicts.push({
      kind: "model-context-window",
      connectionId: canonical.id,
      sourceConnectionId: source.id,
      modelId: targetId,
      canonicalContextWindow: existing.contextWindow,
      conflictingContextWindow: model.contextWindow,
    });
  }
  if (
    existing.metadata !== undefined &&
    model.metadata !== undefined &&
    !equalMetadata(existing.metadata, model.metadata)
  ) {
    conflicts.push({
      kind: "model-metadata",
      connectionId: canonical.id,
      sourceConnectionId: source.id,
      modelId: targetId,
      canonicalMetadata: existing.metadata,
      conflictingMetadata: model.metadata,
    });
  }
}

function mergeAgentSettings(model: ArkModel, existing: ArkModel) {
  return model.agentSettings || existing.agentSettings
    ? { agentSettings: { ...model.agentSettings, ...existing.agentSettings } }
    : {};
}

function mergeOverloadAutoContinueSeconds(
  canonical: NormalizedArkConnection,
  source: NormalizedArkConnection,
) {
  if (canonical.overloadAutoContinueSeconds !== undefined) return {};
  if (source.overloadAutoContinueSeconds === undefined) return {};
  return { overloadAutoContinueSeconds: source.overloadAutoContinueSeconds };
}

function mergeConnection(
  canonical: NormalizedArkConnection,
  source: NormalizedArkConnection,
  conflicts: ArkNormalizationConflict[],
): NormalizedArkConnection {
  reportNameConflict(
    conflicts,
    "provider-name",
    canonical,
    source,
    canonical.providerName,
    source.providerName,
  );
  const models = new Map(Object.entries(canonical.models));
  const modelIds = new Map<string, string>();
  for (const [sourceId, model] of Object.entries(source.models)) {
    const match = [...models].find(([, existing]) => existing.endpoint === model.endpoint);
    let targetId = match?.[0] ?? sourceId;
    if (!match && models.has(targetId)) {
      const base = `${sourceId}~${encodeURIComponent(model.endpoint)}`;
      targetId = base;
      let suffix = 2;
      while (models.has(targetId)) targetId = `${base}~${suffix++}`;
    }
    modelIds.set(sourceId, targetId);
    if (match) {
      const existing = match[1];
      reportModelConflicts(conflicts, canonical, source, existing, model, targetId);
      models.set(targetId, {
        ...model,
        ...existing,
        agents: orderedAgents([...existing.agents, ...model.agents]),
        ...mergeAgentSettings(model, existing),
      });
    } else {
      models.set(targetId, model);
    }
  }
  const sourceRefs = (source.legacyAliases.modelRefs ?? []).map((ref) =>
    Object.assign({}, ref, {
      targetModelId: modelIds.get(ref.targetModelId) ?? ref.targetModelId,
      ...(ref.connectionId === source.id && ref.targetModelId === source.defaultModelId
        ? { isDefault: true }
        : {}),
    }),
  );
  return normalizeArkConnection({
    ...canonical,
    ...(canonical.providerName === undefined && source.providerName !== undefined
      ? { providerName: source.providerName }
      : {}),
    models: Object.fromEntries(models),
    defaultModelId:
      canonical.defaultModelId ??
      (source.defaultModelId ? modelIds.get(source.defaultModelId) : undefined),
    ...mergeOverloadAutoContinueSeconds(canonical, source),
    agents: orderedAgents([...canonical.agents, ...source.agents]),
    addTerminal: canonical.addTerminal || source.addTerminal,
    legacyAliases: {
      connectionIds: [
        ...(canonical.legacyAliases.connectionIds ?? []),
        ...(source.legacyAliases.connectionIds ?? []),
      ],
      providerIds: [
        ...(canonical.legacyAliases.providerIds ?? []),
        ...(source.legacyAliases.providerIds ?? []),
      ],
      modelRefs: [...(canonical.legacyAliases.modelRefs ?? []), ...sourceRefs],
    },
  });
}

/** Lowest existing connection ID wins; labels never participate in identity. */
export function normalizeArkConnections(
  connections: Record<string, ArkConnection>,
): ArkConnectionsNormalizationResult {
  const groups = new Map<string, NormalizedArkConnection>();
  const conflicts: ArkNormalizationConflict[] = [];
  for (const [id, connection] of Object.entries(connections).sort(([a], [b]) => compare(a, b))) {
    if (id !== connection.id) throw new Error(`Connection id must match its record key: ${id}`);
    const normalized = normalizeArkConnection(connection);
    const key = arkConnectionIdentity(normalized);
    const canonical = groups.get(key);
    groups.set(key, canonical ? mergeConnection(canonical, normalized, conflicts) : normalized);
  }
  const normalizedConnections = Object.fromEntries(
    [...groups.values()]
      .sort((a, b) => compare(a.id, b.id))
      .map((connection) => [connection.id, connection]),
  );
  const connectionIds = new Map<string, string>();
  const providerIds = new Map<string, string>();
  const modelRefs: ArkModelReferenceMapping[] = [];
  function mapReference(map: Map<string, string>, oldId: string, targetId: string): void {
    const existing = map.get(oldId);
    if (existing !== undefined && existing !== targetId)
      throw new Error(`Ambiguous legacy reference ${oldId}`);
    map.set(oldId, targetId);
  }
  for (const connection of Object.values(normalizedConnections)) {
    for (const oldId of connection.legacyAliases.connectionIds ?? [])
      mapReference(connectionIds, oldId, connection.id);
    for (const oldId of connection.legacyAliases.providerIds ?? []) {
      const agent =
        connection.legacyAliases.modelRefs?.find(
          (ref) => ref.providerId === oldId && ref.agent !== undefined,
        )?.agent ?? ARK_AGENTS.find((candidate) => oldId.endsWith(`-${candidate}`));
      if (agent === undefined) throw new Error(`Provider alias needs an agent: ${oldId}`);
      mapReference(providerIds, oldId, `${connection.id}-${agent}`);
    }
    for (const ref of connection.legacyAliases.modelRefs ?? [])
      modelRefs.push({ ...ref, targetConnectionId: connection.id });
  }
  return {
    connections: normalizedConnections,
    references: {
      connectionIds: Object.fromEntries([...connectionIds].sort(([a], [b]) => compare(a, b))),
      providerIds: Object.fromEntries([...providerIds].sort(([a], [b]) => compare(a, b))),
      modelRefs: modelRefs.sort((a, b) => compare(referenceKey(a), referenceKey(b))),
    },
    conflicts,
  };
}
