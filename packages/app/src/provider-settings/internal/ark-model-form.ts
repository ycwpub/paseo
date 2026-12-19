import {
  ArkConnectionInputSchema,
  type ArkAgent,
  type ArkConnection,
} from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { createArkFormStore, type ArkAction, type ArkFormStore } from "./ark-form-store";

export interface ArkModelValues {
  endpoint: string;
  name: string;
  contextWindow: string;
  tokensPerMinute: string;
  maxConcurrency: string;
  reasoningEfforts: string;
  agents: ArkAgent[];
}

type ConnectionModel = NonNullable<ArkConnection["models"]>[string];
type BoundModel = ConnectionModel & { agents: ArkAgent[] };

// oxlint-disable-next-line complexity
export function initialArkModelValues(
  model?: ConnectionModel,
  agents: ArkAgent[] = [],
): ArkModelValues {
  return {
    endpoint: model?.endpoint ?? "",
    name: model?.name ?? "",
    contextWindow: model?.contextWindow?.toString() ?? "",
    tokensPerMinute: model?.tokensPerMinute?.toString() ?? "",
    maxConcurrency: model?.maxConcurrency?.toString() ?? "",
    reasoningEfforts: model?.metadata?.reasoningEfforts?.join(", ") ?? "",
    agents: model?.agents ?? agents,
  };
}

function parseReasoningEfforts(value: string): string[] | undefined {
  const efforts = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return efforts.length ? efforts : undefined;
}

function editedModel(values: ArkModelValues, previous?: ConnectionModel): BoundModel {
  const reasoningEfforts = parseReasoningEfforts(values.reasoningEfforts);
  const metadata = { ...previous?.metadata };
  if (reasoningEfforts) metadata.reasoningEfforts = reasoningEfforts;
  else delete metadata.reasoningEfforts;
  return {
    ...(previous?.endpoint === values.endpoint ? previous : {}),
    endpoint: values.endpoint,
    name: values.name.trim() || undefined,
    contextWindow: values.contextWindow ? Number(values.contextWindow) : undefined,
    tokensPerMinute: values.tokensPerMinute.trim() ? Number(values.tokensPerMinute) : undefined,
    maxConcurrency: values.maxConcurrency.trim() ? Number(values.maxConcurrency) : undefined,
    metadata: Object.keys(metadata).length ? metadata : undefined,
    agents: values.agents,
    agentSettings: previous?.agentSettings,
  };
}

function mergeModelAgents(
  model: ConnectionModel,
  agents: ArkAgent[],
  fallback: ArkAgent[] = [],
): BoundModel {
  return { ...model, agents: Array.from(new Set([...(model.agents ?? fallback), ...agents])) };
}

function prepareArkModels(values: ArkModelValues, connection: ArkConnection, modelId?: string) {
  const normalized = normalizeArkConnection(connection);
  const models = { ...normalized.models };
  const duplicate = Object.keys(models).find((id) => models[id].endpoint === values.endpoint);
  const editingId = modelId;
  const id = duplicate ?? editingId ?? values.endpoint;
  // A duplicate add/edit locates the saved model without overwriting its label.
  const preserveDuplicate = duplicate && (!modelId || duplicate !== editingId);
  if (preserveDuplicate) {
    models[duplicate] = mergeModelAgents(models[duplicate], values.agents, connection.agents);
  } else if (values.endpoint) {
    models[id] = editedModel(values, editingId ? models[editingId] : undefined);
  }
  return { models, id, normalized };
}

/**
 * Projects a model-only form into a full connection input, preserving provider fields and every
 * other model. The model lives under a fixed provider, so `connection` is always present.
 */
export function parseArkModelValues(
  values: ArkModelValues,
  connection: ArkConnection,
  modelId?: string,
  action: ArkAction = "save",
) {
  const { models, id, normalized } = prepareArkModels(values, connection, modelId);
  const defaultModelId =
    action === "save" ? (normalized.defaultModelId ?? (values.endpoint ? id : undefined)) : id;
  const projection = defaultModelId ? models[defaultModelId] : undefined;
  const parsed = ArkConnectionInputSchema.safeParse({
    id: connection.id,
    api_key: connection.api_key,
    base_url: connection.base_url,
    wire_api: connection.wire_api,
    addTerminal: connection.addTerminal,
    providerName: connection.providerName,
    overloadAutoContinueSeconds: connection.overloadAutoContinueSeconds,
    proxy: connection.proxy,
    endpoint: projection?.endpoint ?? "",
    name: projection?.name,
    contextWindow: projection?.contextWindow,
    metadata: projection?.metadata,
    agents: Array.from(new Set(Object.values(models).flatMap((model) => model.agents ?? []))),
    models,
    defaultModelId,
  });
  return parsed.success
    ? { success: true as const, data: parsed.data }
    : { success: false as const, issues: parsed.error.issues };
}

export function createArkModelForm(
  connection: ArkConnection,
  modelId?: string,
): ArkFormStore<ArkModelValues> {
  const snapshot = structuredClone(connection);
  const model = modelId ? normalizeArkConnection(snapshot).models[modelId] : undefined;
  return createArkFormStore(
    initialArkModelValues(model),
    (values, action) => parseArkModelValues(values, snapshot, modelId, action),
    snapshot,
  );
}
