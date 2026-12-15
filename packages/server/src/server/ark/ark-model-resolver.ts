import type { ArkAgent, ArkConnection } from "@getpaseo/protocol/ark-models";
import { arkAgentSettings } from "@getpaseo/protocol/ark-agent-settings";
import {
  normalizeArkConnection,
  normalizeArkConnections,
  type ArkModelReferenceMapping,
  type NormalizedArkConnection,
} from "@getpaseo/protocol/ark-model-normalization";

export const ARK_SELECTED_MODEL_ENV = "PASEO_ARK_MODEL_ID";

export interface ArkModelSelection {
  connection: ArkConnection;
  modelId: string;
}

interface ArkModelRequest {
  connections: Record<string, ArkConnection>;
  connectionId: string;
  agent: ArkAgent;
  providerId?: string;
  modelId?: string;
}

function referencedModel(
  modelId: string,
  connection: NormalizedArkConnection,
  refs: ArkModelReferenceMapping[],
  providerId: string,
  agent: ArkAgent,
) {
  const matches = refs.filter((ref) => ref.modelId === modelId);
  const specific = matches.filter((ref) => ref.providerId === providerId && ref.agent === agent);
  const targets = new Set((specific.length ? specific : matches).map((ref) => ref.targetModelId));
  // Preserved old launch commands can receive a newly selected canonical local ID.
  if (!targets.size && Object.hasOwn(connection.models, modelId)) targets.add(modelId);
  if (targets.size !== 1) throw new Error("Unknown or ambiguous Ark model; reload configuration");
  return [...targets][0]!;
}

function defaultModel(
  input: ArkModelRequest,
  connection: NormalizedArkConnection,
  refs: ArkModelReferenceMapping[],
  providerId: string,
) {
  if (connection.id !== input.connectionId) {
    const defaults = refs.filter((ref) => ref.isDefault);
    const specific = defaults.filter(
      (ref) => ref.providerId === providerId && ref.agent === input.agent,
    );
    const historical = new Set(
      (specific.length ? specific : defaults).map((ref) => ref.targetModelId),
    );
    if (historical.size === 1) return [...historical][0];
    if (historical.size > 1)
      throw new Error("Ambiguous migrated Ark model; select a model before launch");
    const original = input.connections[input.connectionId];
    const originalDefault = original ? normalizeArkConnection(original).defaultModelId : undefined;
    if (originalDefault)
      return referencedModel(originalDefault, connection, refs, providerId, input.agent);
    const targets = new Set(refs.map((ref) => ref.targetModelId));
    if (targets.size === 1) return [...targets][0];
    throw new Error("Ambiguous migrated Ark model; select a model before launch");
  }
  const modelId = connection.defaultModelId;
  if (modelId && connection.models[modelId]?.agents.includes(input.agent)) return modelId;
  return Object.keys(connection.models).find((id) =>
    connection.models[id]!.agents.includes(input.agent),
  );
}

export function resolveArkModel(input: ArkModelRequest): ArkModelSelection {
  const normalized = normalizeArkConnections(input.connections);
  const canonicalId = normalized.references.connectionIds[input.connectionId];
  const connection = canonicalId ? normalized.connections[canonicalId] : undefined;
  if (!connection) throw new Error("Ark agent binding was removed; reload configuration");
  if (!Object.keys(connection.models).length)
    throw new Error("Ark provider has no models; add a model before launch");
  const providerId = input.providerId ?? `${input.connectionId}-${input.agent}`;
  if (normalized.references.providerIds[providerId] !== `${connection.id}-${input.agent}`)
    throw new Error("Ark provider binding was removed; reload configuration");
  const refs = normalized.references.modelRefs.filter(
    (ref) =>
      ref.connectionId === input.connectionId &&
      ref.targetConnectionId === connection.id &&
      (ref.agent === undefined || ref.agent === input.agent) &&
      (ref.providerId === undefined || ref.providerId === providerId),
  );
  const modelId =
    input.modelId === undefined
      ? defaultModel(input, connection, refs, providerId)
      : referencedModel(input.modelId, connection, refs, providerId, input.agent);
  const model = modelId ? connection.models[modelId] : undefined;
  if (!model || !model.agents.includes(input.agent))
    throw new Error("Ark model is unsupported by this Agent");
  // Project/native consumers receive a snapshot projected from the selected model, never stale default metadata.
  const selected: ArkConnection = {
    ...connection,
    ...arkAgentSettings(connection, model, input.agent),
    defaultModelId: modelId,
    endpoint: model.endpoint,
  };
  delete selected.name;
  delete selected.metadata;
  delete selected.contextWindow;
  if (model.name !== undefined) selected.name = model.name;
  if (model.metadata !== undefined) selected.metadata = model.metadata;
  if (model.contextWindow !== undefined) selected.contextWindow = model.contextWindow;
  return { connection: selected, modelId: modelId! };
}

export function resolveArkLaunchModel(
  input: Omit<ArkModelRequest, "modelId"> & { modelIds?: string[]; canonicalModelId?: string },
): ArkModelSelection {
  const selections: ArkModelSelection[] = [];
  if (input.canonicalModelId !== undefined) {
    const normalized = normalizeArkConnections(input.connections);
    const id = normalized.references.connectionIds[input.connectionId];
    const connection = id ? normalized.connections[id] : undefined;
    if (!connection || !Object.hasOwn(connection.models, input.canonicalModelId))
      throw new Error("Unknown prepared Ark model; reload configuration");
    // Prepared environment IDs are canonical; CLI IDs are qualified by the original command.
    selections.push(
      resolveArkModel({
        connections: normalized.connections,
        connectionId: connection.id,
        agent: input.agent,
        modelId: input.canonicalModelId,
      }),
    );
  }
  const prepared = selections[0];
  for (const modelId of input.modelIds ?? []) {
    // Claude's SDK sends the prepared endpoint, which may also name another local model.
    if (prepared && input.agent === "claude" && modelId === prepared.connection.endpoint) {
      selections.push(prepared);
    } else selections.push(resolveArkModel({ ...input, modelId }));
  }
  if (!selections.length) selections.push(resolveArkModel(input));
  const selection = selections[0]!;
  if (
    selections.some(
      (entry) =>
        entry.modelId !== selection.modelId || entry.connection.id !== selection.connection.id,
    )
  )
    throw new Error("Conflicting Ark model arguments");
  return selection;
}

function configModelArgument(arg: string, next?: string) {
  let config: string | undefined;
  const separate = arg === "-c" || arg === "--config";
  if (separate) config = next;
  else if (arg.startsWith("--config=")) config = arg.slice(9);
  else if (arg.startsWith("-c") && arg.length > 2) config = arg.slice(2).replace(/^=/, "");
  if (config === undefined || !/^\s*model\s*=/.test(config)) return undefined;
  const value = config.slice(config.indexOf("=") + 1).trim();
  let modelId: unknown = value;
  if (value.startsWith('"')) modelId = JSON.parse(value);
  else if (value.startsWith("'") && value.endsWith("'")) modelId = value.slice(1, -1);
  if (typeof modelId !== "string" || !modelId) throw new Error("Missing Ark model argument");
  return { modelId, separate };
}

export function extractArkModelArguments(args: string[]): { modelIds: string[]; args: string[] } {
  const forwarded: string[] = [],
    modelIds: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--") {
      forwarded.push(...args.slice(index));
      break;
    }
    if (arg === "--model" || arg === "-m") {
      const value = args[++index];
      if (!value || value.startsWith("-")) throw new Error("Missing Ark model argument");
      modelIds.push(value);
      continue;
    }
    if (arg.startsWith("--model=") || (arg.startsWith("-m") && arg.length > 2)) {
      const value = arg.startsWith("--model=") ? arg.slice(8) : arg.slice(2).replace(/^=/, "");
      if (!value) throw new Error("Missing Ark model argument");
      modelIds.push(value);
      continue;
    }
    const config = configModelArgument(arg, args[index + 1]);
    if (config) {
      modelIds.push(config.modelId);
      if (config.separate) index++;
      continue;
    }
    forwarded.push(arg);
  }
  return { modelIds, args: forwarded };
}
