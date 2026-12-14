import {
  ARK_DEFAULT_BASE_URL,
  ARK_DEFAULT_WIRE_API,
  ArkConnectionInputSchema,
  type ArkAgent,
  type ArkConnection,
  type ArkConnectionDiagnostic,
  type ArkConnectionInput,
  type ArkConnectionResult,
  type WireApi,
} from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";

export interface ArkMultiValues {
  endpoint: string;
  api_key: string;
  base_url: string;
  wire_api: WireApi;
  agents: ArkAgent[];
  addTerminal: boolean;
  name: string;
  contextWindow: string;
  providerName: string;
}
export type ArkEditorMode = "edit" | "add-model";
type ArkModel = NonNullable<ArkConnectionInput["models"]>[string];
type BoundArkModel = ArkModel & { agents: ArkAgent[] };
function initialProviderValues(connection?: ArkConnection) {
  return {
    api_key: connection?.api_key ?? "",
    base_url: connection?.base_url ?? ARK_DEFAULT_BASE_URL,
    wire_api: connection?.wire_api ?? ARK_DEFAULT_WIRE_API,
    addTerminal: connection?.addTerminal ?? false,
    providerName: connection?.providerName ?? "",
  };
}
function initialModelValues(model: ArkModel | undefined, agents: ArkAgent[] = ["codex"]) {
  return {
    endpoint: model?.endpoint ?? "",
    name: model?.name ?? "",
    contextWindow: model?.contextWindow?.toString() ?? "",
    agents: model?.agents ?? agents,
  };
}
export function initialArkValues(
  connection?: ArkConnection,
  mode: ArkEditorMode = "edit",
  modelId?: string,
): ArkMultiValues {
  const normalized = connection ? normalizeArkConnection(connection) : undefined;
  const model =
    mode === "edit" ? normalized?.models[modelId ?? normalized.defaultModelId ?? ""] : undefined;
  return {
    ...initialProviderValues(connection),
    ...initialModelValues(model, connection?.agents),
  };
}
function editedModel(values: ArkMultiValues, previous?: ArkModel): BoundArkModel {
  return {
    ...(previous?.endpoint === values.endpoint ? previous : {}),
    endpoint: values.endpoint,
    name: values.name.trim() || undefined,
    contextWindow: values.contextWindow ? Number(values.contextWindow) : undefined,
    agents: values.agents,
  };
}
function mergeModelAgents(
  model: ArkModel,
  agents: ArkAgent[],
  fallback: ArkAgent[] = [],
): BoundArkModel {
  return { ...model, agents: Array.from(new Set([...(model.agents ?? fallback), ...agents])) };
}
function prepareArkModels(
  values: ArkMultiValues,
  connection?: ArkConnection,
  mode: ArkEditorMode = "edit",
  modelId?: string,
) {
  const normalized = connection ? normalizeArkConnection(connection) : undefined;
  const models = { ...normalized?.models };
  if (
    connection &&
    (values.base_url !== connection.base_url || values.wire_api !== connection.wire_api)
  ) {
    for (const id of Object.keys(models)) models[id] = { ...models[id], metadata: undefined };
  }
  const duplicate = Object.keys(models).find((id) => models[id].endpoint === values.endpoint);
  const editingId = mode === "edit" ? (modelId ?? normalized?.defaultModelId) : undefined;
  const id = duplicate ?? editingId ?? values.endpoint;
  // A duplicate add/edit locates the saved model without overwriting its label.
  const preserveDuplicate =
    duplicate && (mode === "add-model" || !connection || duplicate !== editingId);
  if (preserveDuplicate) {
    models[duplicate] = mergeModelAgents(models[duplicate], values.agents, connection?.agents);
  } else if (values.endpoint) {
    models[id] = editedModel(values, editingId ? models[editingId] : undefined);
  }
  return { models, id, normalized };
}
export function parseArkMultiValues(
  values: ArkMultiValues,
  connection?: ArkConnection,
  mode: ArkEditorMode = "edit",
  modelId?: string,
  action = "save",
) {
  const { models, id, normalized } = prepareArkModels(values, connection, mode, modelId);
  const defaultModelId =
    action === "save" ? (normalized?.defaultModelId ?? (values.endpoint ? id : undefined)) : id;
  const projection = defaultModelId ? models[defaultModelId] : undefined;
  return ArkConnectionInputSchema.safeParse({
    id: connection?.id,
    ...values,
    providerName: values.providerName.trim() || undefined,
    name: projection?.name,
    contextWindow: projection?.contextWindow,
    metadata: projection?.metadata,
    agents: Array.from(
      new Set([...Object.values(models).flatMap((model) => model.agents ?? []), ...values.agents]),
    ),
    endpoint: projection?.endpoint ?? "",
    models,
    defaultModelId,
  });
}
export function createArkMultiForm(
  initialConnection?: ArkConnection,
  mode: ArkEditorMode = "edit",
  modelId?: string,
) {
  let connection = initialConnection ? structuredClone(initialConnection) : undefined;
  let state = {
    values: initialArkValues(connection, mode, modelId),
    providerTarget: {
      id: connection?.id ?? "new",
      label: connection?.providerName ?? connection?.id ?? "",
    },
    fieldErrors: {} as Partial<Record<keyof ArkMultiValues, string>>,
    error: null as string | null,
    diagnostic: null as ArkConnectionDiagnostic | null,
    busy: null as "check" | "test" | "save" | null,
  };
  let active = true;
  let revision = 0;
  let pending = false;
  const listeners = new Set<() => void>();
  const publish = (next: typeof state) => {
    state = next;
    listeners.forEach((listener) => listener());
  };
  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    change<K extends keyof ArkMultiValues>(key: K, value: ArkMultiValues[K]) {
      if (!active || state.busy === "save") return;
      revision += 1;
      publish({
        ...state,
        values: { ...state.values, [key]: value },
        fieldErrors: {},
        error: null,
        diagnostic: null,
      });
    },
    selectProvider(target?: ArkConnection) {
      if (!active || pending) return;
      connection = target ? structuredClone(target) : undefined;
      revision += 1;
      publish({
        ...state,
        values: initialArkValues(target, "add-model"),
        providerTarget: {
          id: target?.id ?? "new",
          label: target?.providerName ?? target?.id ?? "",
        },
        fieldErrors: {},
        error: null,
        diagnostic: null,
      });
    },
    async run(
      action: "check" | "test" | "save",
      execute: (
        action: "check" | "test" | "save",
        input: ArkConnectionInput,
        expectedConnection?: ArkConnection,
      ) => Promise<ArkConnectionResult>,
      saved: (result: ArkConnectionResult) => void,
      translate: (key: string) => string,
      errorKey: (error: unknown) => string,
    ) {
      if (!active || pending) return;
      const parsed = parseArkMultiValues(
        state.values,
        connection,
        connection && !initialConnection ? "add-model" : mode,
        modelId,
        action,
      );
      if (!parsed.success) {
        const fieldErrors: typeof state.fieldErrors = {};
        for (const issue of parsed.error.issues) {
          const field =
            issue.path[0] === "models" ? "endpoint" : (issue.path[0] as keyof ArkMultiValues);
          fieldErrors[field] = translate(`arkConnections.validation.${field}`);
        }
        publish({ ...state, fieldErrors });
        return;
      }
      pending = true;
      const current = ++revision;
      publish({ ...state, busy: action, error: null, diagnostic: null, fieldErrors: {} });
      try {
        const result = await execute(action, parsed.data, connection);
        if (!active || revision !== current) return;
        publish({ ...state, diagnostic: result.diagnostic ?? null });
        if (action === "save" && result.saved) saved(result);
        else if (action === "save")
          publish({ ...state, error: translate("arkConnections.errors.notSaved") });
      } catch (error) {
        if (active && revision === current)
          publish({ ...state, error: translate(errorKey(error)) });
      } finally {
        pending = false;
        if (active) publish({ ...state, busy: null });
      }
    },
    close() {
      active = false;
      revision += 1;
      listeners.clear();
    },
  };
}
