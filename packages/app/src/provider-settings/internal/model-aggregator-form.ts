import {
  MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_PERCENTILE,
  MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_TIERS,
  MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_UPDATE_INTERVAL_MS,
  MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_WINDOW_MS,
  MODEL_AGGREGATOR_DEFAULT_OUTPUT_RESERVE_TOKENS,
  MODEL_AGGREGATOR_DEFAULT_PORT,
  MODEL_AGGREGATOR_DEFAULT_QUOTA_MAX_WAIT_MS,
  MODEL_AGGREGATOR_DEFAULT_QUOTA_SAFETY_RATIO,
  MODEL_AGGREGATOR_MAX_BODY_BYTES,
  MODEL_AGGREGATOR_MAX_DYNAMIC_CONCURRENCY_TIERS,
  MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY,
  MODEL_AGGREGATOR_MAX_QUOTA_WAIT_MS,
  MODEL_AGGREGATOR_MODEL_PRIORITY_MAX,
  MODEL_AGGREGATOR_MODEL_PRIORITY_MIN,
  type AggregatorAuth,
  type AggregatorConfig,
  type AggregatorMatch,
  type AggregatorSourceType,
  type AggregatorTarget,
  type AggregatorTargetMatch,
  type AggregatorTargetModel,
  type AggregatorTargetModelEntry,
  type ModelAggregatorStatus,
} from "@getpaseo/protocol/model-aggregator";
import {
  AGGREGATOR_DEFAULT_WIRE_API,
  AGGREGATOR_DEFAULT_WIRE_APIS,
  AGGREGATOR_WIRE_APIS,
  hasLegacyArkWireVersionPath,
  normalizeAggregatorBaseUrl,
  normalizeAggregatorWireApis,
  type AggregatorWireApi,
} from "@getpaseo/protocol/model-aggregator-endpoint";

export interface AggregatorTargetModelDraft {
  endpoint: string;
  modelName: string;
  displayName: string;
  contextWindow: string;
  tokensPerMinute: string;
  maxConcurrency: string;
  dynamicConcurrencyEnabled: boolean;
  dynamicUpdateIntervalMinutes: string;
  dynamicWindowMinutes: string;
  dynamicPercentile: string;
  dynamicTiers: AggregatorDynamicConcurrencyTierDraft[];
  /** Comma-separated supported reasoning levels. */
  reasoningEfforts: string;
  /** Model list ordering priority; blank means the default 100. */
  priority: string;
}

export interface AggregatorTargetDraft {
  id: string;
  name: string;
  sourceType: AggregatorSourceType;
  baseUrl: string;
  wireApis: AggregatorWireApi[];
  authKind: "none" | "bearer" | "header";
  headerName: string;
  valuePrefix: string;
  secretRef: string;
  /** Environment variable name resolved at request time; takes precedence over stored secret. */
  envKey: string;
  /** Plaintext entered this session. Empty means "keep the stored secret". */
  secretInput: string;
  secretConfigured: boolean;
  modelsUrl: string;
  models: AggregatorTargetModelDraft[];
  modelPrefix: string;
  /** One `upstream=exposed` mapping per line (or a JSON object). */
  renamesText: string;
  /** Target-level route matching condition. */
  matchEnabled: boolean;
  matchType: AggregatorMatch;
  matchPattern: string;
  matchPriority: string;
  matchModelOverride: string;
  quotaTpm: string;
  quotaMaxConcurrency: string;
}

export type AggregatorQuotaCoordinatorMode = "local" | "client" | "host";

export interface AggregatorDynamicConcurrencyTierDraft {
  usageRatePercent: string;
  concurrency: string;
}

export interface AggregatorRouteDraft {
  id: string;
  name: string;
  match: AggregatorMatch;
  pattern: string;
  priority: string;
  targetId: string;
  modelOverride: string;
  quotaTpm: string;
  quotaMaxConcurrency: string;
  enabled: boolean;
}

export interface AggregatorFormState {
  name: string;
  host: string;
  port: string;
  nodePath: string;
  autostart: boolean;
  defaultTargetId: string;
  maxBodyBytes: string;
  targets: AggregatorTargetDraft[];
  routes: AggregatorRouteDraft[];
  quotaEnabled: boolean;
  quotaConcurrencyEnabled: boolean;
  quotaMaxWaitMs: string;
  quotaSafetyRatio: string;
  quotaOutputReserveTokens: string;
  quotaCoordinatorMode: AggregatorQuotaCoordinatorMode;
  quotaCoordinatorUrl: string;
  quotaCoordinatorServeHost: string;
  quotaCoordinatorServePort: string;
  quotaCoordinatorSecretRef: string;
  quotaCoordinatorSecretInput: string;
  quotaCoordinatorSecretConfigured: boolean;
  quotaCoordinatorFallbackLocal: boolean;
}

let draftCounter = 0;

export function newDraftId(prefix: string): string {
  draftCounter += 1;
  return `${prefix}-draft-${Date.now().toString(36)}-${draftCounter}`;
}

export function secretRefForTarget(targetId: string): string {
  return `target-${targetId}-key`;
}

export const QUOTA_COORDINATOR_SECRET_REF = "quota-coordinator";

export function defaultDynamicTierDrafts(): AggregatorDynamicConcurrencyTierDraft[] {
  return MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_TIERS.map((tier) => ({
    usageRatePercent: String(tier.usageRatePercent),
    concurrency: String(tier.concurrency),
  }));
}

export function createEmptyModel(): AggregatorTargetModelDraft {
  return {
    endpoint: "",
    modelName: "",
    displayName: "",
    contextWindow: "",
    tokensPerMinute: "",
    maxConcurrency: "",
    dynamicConcurrencyEnabled: false,
    dynamicUpdateIntervalMinutes: String(
      MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_UPDATE_INTERVAL_MS / 60_000,
    ),
    dynamicWindowMinutes: String(MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_WINDOW_MS / 60_000),
    dynamicPercentile: String(MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_PERCENTILE),
    dynamicTiers: defaultDynamicTierDrafts(),
    reasoningEfforts: "",
    priority: "",
  };
}

function defaultMatchPattern(sourceType: AggregatorSourceType): string {
  if (sourceType === "ark") return "ark-";
  if (sourceType === "custom") return "custom-";
  return "ferry-";
}

function defaultBaseUrl(sourceType: AggregatorSourceType): string {
  if (sourceType === "ark") return "https://ark-cn-beijing.bytedance.net/api";
  if (sourceType === "custom") return "";
  return "http://127.0.0.1:8790/v1";
}

export function createEmptyTarget(
  sourceType: AggregatorSourceType = "ferry",
  id?: string,
): AggregatorTargetDraft {
  const targetId = id ?? newDraftId("target");
  return {
    id: targetId,
    name: "",
    sourceType,
    baseUrl: defaultBaseUrl(sourceType),
    wireApis: [...AGGREGATOR_DEFAULT_WIRE_APIS],
    authKind: "bearer",
    headerName: "",
    valuePrefix: "Bearer ",
    secretRef: secretRefForTarget(targetId),
    envKey: "",
    secretInput: "",
    secretConfigured: false,
    modelsUrl: "",
    models: [],
    modelPrefix: sourceType === "ark" ? "ark-" : "",
    renamesText: "",
    matchEnabled: true,
    matchType: "prefix",
    matchPattern: defaultMatchPattern(sourceType),
    matchPriority: sourceType === "ark" ? "90" : "100",
    matchModelOverride: "",
    quotaTpm: "",
    quotaMaxConcurrency: "",
  };
}

export function createEmptyRoute(targetId = ""): AggregatorRouteDraft {
  return {
    id: newDraftId("route"),
    name: "",
    match: "prefix",
    pattern: "",
    priority: "0",
    targetId,
    modelOverride: "",
    quotaTpm: "",
    quotaMaxConcurrency: "",
    enabled: true,
  };
}

export function createDefaultFormState(): AggregatorFormState {
  return {
    name: "Paseo 透明聚合",
    host: "127.0.0.1",
    port: String(MODEL_AGGREGATOR_DEFAULT_PORT),
    nodePath: "",
    autostart: true,
    defaultTargetId: "",
    maxBodyBytes: String(128 * 1024 * 1024),
    targets: [],
    routes: [],
    quotaEnabled: false,
    quotaConcurrencyEnabled: false,
    quotaMaxWaitMs: String(MODEL_AGGREGATOR_DEFAULT_QUOTA_MAX_WAIT_MS),
    quotaSafetyRatio: String(MODEL_AGGREGATOR_DEFAULT_QUOTA_SAFETY_RATIO),
    quotaOutputReserveTokens: String(MODEL_AGGREGATOR_DEFAULT_OUTPUT_RESERVE_TOKENS),
    quotaCoordinatorMode: "local",
    quotaCoordinatorUrl: "",
    quotaCoordinatorServeHost: "127.0.0.1",
    quotaCoordinatorServePort: "",
    quotaCoordinatorSecretRef: QUOTA_COORDINATOR_SECRET_REF,
    quotaCoordinatorSecretInput: "",
    quotaCoordinatorSecretConfigured: false,
    quotaCoordinatorFallbackLocal: true,
  };
}

export function parseModelRenames(text: string): {
  renames: Record<string, string>;
  errors: string[];
} {
  const trimmed = text.trim();
  if (!trimmed) return { renames: {}, errors: [] };
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { renames: {}, errors: ["模型重命名需为 JSON 对象或每行 upstream=exposed。"] };
      }
      const renames: Record<string, string> = {};
      const errors: string[] = [];
      for (const [upstream, exposed] of Object.entries(parsed)) {
        if (typeof exposed !== "string" || !upstream.trim() || !exposed.trim()) {
          errors.push(`模型重命名无效：${upstream}`);
        } else {
          renames[upstream.trim()] = exposed.trim();
        }
      }
      return { renames, errors };
    } catch {
      return { renames: {}, errors: ["模型重命名 JSON 解析失败。"] };
    }
  }
  const renames: Record<string, string> = {};
  const errors: string[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const item = line.trim();
    if (!item) continue;
    const index = item.indexOf("=");
    if (index <= 0 || index === item.length - 1) {
      errors.push(`模型重命名需写成 upstream=exposed：${item}`);
      continue;
    }
    const upstream = item.slice(0, index).trim();
    const exposed = item.slice(index + 1).trim();
    if (!upstream || !exposed) {
      errors.push(`模型重命名需写成 upstream=exposed：${item}`);
      continue;
    }
    if (renames[upstream] && renames[upstream] !== exposed) {
      errors.push(`模型重命名重复：${upstream}`);
      continue;
    }
    renames[upstream] = exposed;
  }
  return { renames, errors };
}

export function parseModelQuotas(text: string): {
  quotas: Record<string, number>;
  errors: string[];
} {
  const parsed = parseNumberMap(text, "模型额度", "上游模型=TPM", 100_000_000);
  return { quotas: parsed.values, errors: parsed.errors };
}

export function parseModelConcurrency(text: string): {
  limits: Record<string, number>;
  errors: string[];
} {
  const parsed = parseNumberMap(
    text,
    "模型并发度",
    "上游模型=并发度",
    MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY,
  );
  return { limits: parsed.values, errors: parsed.errors };
}

function parseNumberMap(
  text: string,
  label: string,
  format: string,
  max: number,
): { values: Record<string, number>; errors: string[] } {
  const trimmed = text.trim();
  if (!trimmed) return { values: {}, errors: [] };
  const entries: Array<[unknown, unknown]> = [];
  const errors: string[] = [];
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { values: {}, errors: [`${label}需为 JSON 对象或每行 ${format}。`] };
      }
      entries.push(...Object.entries(parsed));
    } catch {
      return { values: {}, errors: [`${label} JSON 解析失败。`] };
    }
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      const item = line.trim();
      if (!item) continue;
      const index = item.indexOf("=");
      if (index <= 0 || index === item.length - 1) {
        errors.push(`${label}需写成 ${format}：${item}`);
        continue;
      }
      entries.push([item.slice(0, index).trim(), item.slice(index + 1).trim()]);
    }
  }
  const values: Record<string, number> = {};
  for (const [rawModel, rawValue] of entries) {
    const model = typeof rawModel === "string" ? rawModel.trim() : "";
    const value = typeof rawValue === "number" ? rawValue : Number.parseInt(String(rawValue), 10);
    if (!model) {
      errors.push(`${label}缺少上游模型名。`);
      continue;
    }
    if (!Number.isInteger(value) || value < 1 || value > max) {
      errors.push(`模型 ${model} 的${label}需为 1–${max} 的整数。`);
      continue;
    }
    values[model] = value;
  }
  return { values, errors };
}

export function parseStaticModels(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\r\n,]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

export function parseReasoningEfforts(text: string): string[] | undefined {
  const values = text
    .split(/[\s,，]+/u)
    .map((item) => item.trim())
    .filter(Boolean);
  return values.length ? [...new Set(values)] : undefined;
}

export function authFromDraft(draft: AggregatorTargetDraft): AggregatorAuth {
  if (draft.authKind === "none") return { type: "none" };
  const envKey = draft.envKey.trim();
  const credential = envKey
    ? { envKey }
    : { secretRef: draft.secretRef || secretRefForTarget(draft.id) };
  if (draft.authKind === "bearer") {
    return { type: "bearer", ...credential };
  }
  return {
    type: "header",
    headerName: draft.headerName.trim(),
    ...credential,
    ...(draft.valuePrefix ? { valuePrefix: draft.valuePrefix } : {}),
  };
}

function parseModelPriority(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^-?\d+$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return Number.isInteger(value) ? value : undefined;
}

function dynamicConcurrencyFromModelDraft(
  model: AggregatorTargetModelDraft,
): AggregatorTargetModel["dynamicConcurrency"] {
  if (!model.dynamicConcurrencyEnabled) return undefined;
  const intervalMinutes = Number.parseInt(model.dynamicUpdateIntervalMinutes, 10);
  const windowMinutes = Number.parseInt(model.dynamicWindowMinutes, 10);
  const percentile = Number.parseFloat(model.dynamicPercentile);
  return {
    enabled: true,
    updateIntervalMs: Number.isFinite(intervalMinutes)
      ? intervalMinutes * 60_000
      : MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_UPDATE_INTERVAL_MS,
    windowMs: Number.isFinite(windowMinutes)
      ? windowMinutes * 60_000
      : MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_WINDOW_MS,
    percentile: Number.isFinite(percentile)
      ? percentile
      : MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_PERCENTILE,
    tiers: model.dynamicTiers.map((tier) => ({
      usageRatePercent: Number.parseFloat(tier.usageRatePercent),
      concurrency: Number.parseInt(tier.concurrency, 10),
    })),
  };
}

function modelEntriesFromDraft(draft: AggregatorTargetDraft): AggregatorTargetModel[] {
  return draft.models
    .map((model) => {
      const endpoint = model.endpoint.trim();
      if (!endpoint) return undefined;
      const contextWindow = Number.parseInt(model.contextWindow, 10);
      const tokensPerMinute = Number.parseInt(model.tokensPerMinute, 10);
      const maxConcurrency = Number.parseInt(model.maxConcurrency, 10);
      const dynamicConcurrency = dynamicConcurrencyFromModelDraft(model);
      const reasoningEfforts = parseReasoningEfforts(model.reasoningEfforts);
      const priority = parseModelPriority(model.priority);
      return {
        endpoint,
        ...(model.modelName.trim() ? { modelName: model.modelName.trim() } : {}),
        ...(model.displayName.trim() ? { displayName: model.displayName.trim() } : {}),
        ...(Number.isInteger(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
        ...(Number.isInteger(tokensPerMinute) && tokensPerMinute > 0 ? { tokensPerMinute } : {}),
        ...(Number.isInteger(maxConcurrency) && maxConcurrency > 0 ? { maxConcurrency } : {}),
        ...(dynamicConcurrency ? { dynamicConcurrency } : {}),
        ...(reasoningEfforts ? { reasoningEfforts } : {}),
        ...(priority !== undefined ? { priority } : {}),
      } satisfies AggregatorTargetModel;
    })
    .filter((entry): entry is AggregatorTargetModel => Boolean(entry));
}

export function parseMatchFromDraft(
  draft: AggregatorTargetDraft,
): AggregatorTargetMatch | undefined {
  const pattern = draft.matchPattern.trim();
  if (!pattern) return undefined;
  const priority = Number.parseInt(draft.matchPriority, 10);
  const quotaTpm = Number.parseInt(draft.quotaTpm, 10);
  const quotaMaxConcurrency = Number.parseInt(draft.quotaMaxConcurrency, 10);
  return {
    enabled: draft.matchEnabled,
    match: draft.matchType,
    pattern,
    ...(Number.isFinite(priority) ? { priority } : {}),
    ...(draft.matchModelOverride.trim() ? { modelOverride: draft.matchModelOverride.trim() } : {}),
    ...(Number.isInteger(quotaTpm) && quotaTpm > 0 ? { quotaTpm } : {}),
    ...(Number.isInteger(quotaMaxConcurrency) && quotaMaxConcurrency > 0
      ? { quotaMaxConcurrency }
      : {}),
  };
}

export function targetFromDraft(draft: AggregatorTargetDraft): AggregatorTarget {
  const auth = authFromDraft(draft);
  const renames = parseModelRenames(draft.renamesText).renames;
  const prefix = draft.modelPrefix.trim();
  const mapping =
    prefix || Object.keys(renames).length > 0
      ? {
          ...(prefix ? { prefix } : {}),
          ...(Object.keys(renames).length > 0 ? { renames } : {}),
        }
      : undefined;
  const models = modelEntriesFromDraft(draft);
  const modelQuotas: Record<string, number> = {};
  const modelConcurrency: Record<string, number> = {};
  for (const model of models) {
    if (model.tokensPerMinute) modelQuotas[model.endpoint] = model.tokensPerMinute;
    if (model.maxConcurrency) modelConcurrency[model.endpoint] = model.maxConcurrency;
  }
  const trimmedBaseUrl = draft.baseUrl.trim();
  const baseUrl =
    draft.sourceType === "ark" && trimmedBaseUrl
      ? normalizeAggregatorBaseUrl("ark", trimmedBaseUrl)
      : trimmedBaseUrl.replace(/\/+$/u, "");
  const wireApis = normalizeAggregatorWireApis({ wireApis: draft.wireApis });
  const match = parseMatchFromDraft(draft);
  return {
    id: draft.id,
    name: draft.name.trim() || draft.id,
    sourceType: draft.sourceType,
    baseUrl,
    wireApi: wireApis[0] ?? AGGREGATOR_DEFAULT_WIRE_API,
    wireApis,
    auth,
    ...(draft.modelsUrl.trim() ? { modelsUrl: draft.modelsUrl.trim() } : {}),
    ...(models.length > 0 ? { models } : {}),
    ...(match ? { match } : {}),
    ...(mapping ? { modelMapping: mapping } : {}),
    ...(Object.keys(modelQuotas).length > 0 ? { modelQuotas } : {}),
    ...(Object.keys(modelConcurrency).length > 0 ? { modelConcurrency } : {}),
  };
}

/** Build the save payload. `secrets` only contains newly typed non-empty secrets. */
// oxlint-disable-next-line complexity -- Projects all quota, coordinator and dynamic concurrency drafts into one config payload.
export function buildSavePayload(form: AggregatorFormState): {
  config: AggregatorConfig;
  secrets: Record<string, string>;
} {
  const secrets: Record<string, string> = {};
  const targets: AggregatorTarget[] = form.targets.map((draft) => {
    const target = targetFromDraft(draft);
    if (
      draft.secretInput.trim() &&
      target.auth.type !== "none" &&
      "secretRef" in target.auth &&
      target.auth.secretRef
    ) {
      secrets[target.auth.secretRef] = draft.secretInput;
    }
    return target;
  });

  const secretRef = form.quotaCoordinatorSecretRef.trim() || QUOTA_COORDINATOR_SECRET_REF;
  const coordinatorActive = form.quotaCoordinatorMode !== "local";
  if (coordinatorActive && form.quotaCoordinatorSecretInput.trim()) {
    secrets[secretRef] = form.quotaCoordinatorSecretInput.trim();
  }
  const maxWaitMs = Number.parseInt(form.quotaMaxWaitMs, 10);
  const safetyRatio = Number.parseFloat(form.quotaSafetyRatio);
  const outputReserveTokens = Number.parseInt(form.quotaOutputReserveTokens, 10);
  const coordinatorUrl = form.quotaCoordinatorUrl.trim();
  const servePort = Number.parseInt(form.quotaCoordinatorServePort, 10);
  const quota: NonNullable<AggregatorConfig["quota"]> = {
    enabled: form.quotaEnabled,
    concurrencyEnabled: form.quotaConcurrencyEnabled,
    maxWaitMs: Number.isFinite(maxWaitMs) ? maxWaitMs : MODEL_AGGREGATOR_DEFAULT_QUOTA_MAX_WAIT_MS,
    safetyRatio: Number.isFinite(safetyRatio)
      ? safetyRatio
      : MODEL_AGGREGATOR_DEFAULT_QUOTA_SAFETY_RATIO,
    outputReserveTokens: Number.isFinite(outputReserveTokens)
      ? outputReserveTokens
      : MODEL_AGGREGATOR_DEFAULT_OUTPUT_RESERVE_TOKENS,
    groups: [],
    ...(form.quotaCoordinatorMode === "client"
      ? {
          ...(coordinatorUrl ? { coordinatorUrl } : {}),
          coordinatorSecretRef: secretRef,
          coordinatorFallbackLocal: form.quotaCoordinatorFallbackLocal,
        }
      : {}),
    ...(form.quotaCoordinatorMode === "host"
      ? {
          coordinatorServeHost: form.quotaCoordinatorServeHost.trim() || "127.0.0.1",
          ...(Number.isFinite(servePort) ? { coordinatorServePort: servePort } : {}),
          coordinatorSecretRef: secretRef,
        }
      : {}),
  };

  const config: AggregatorConfig = {
    version: 1,
    name: form.name.trim() || "Paseo 透明聚合",
    host: form.host.trim() || "127.0.0.1",
    port: Number.parseInt(form.port, 10) || MODEL_AGGREGATOR_DEFAULT_PORT,
    ...(form.nodePath.trim() ? { nodePath: form.nodePath.trim() } : {}),
    autostart: form.autostart,
    defaultTargetId: form.defaultTargetId || "",
    maxBodyBytes: Number.parseInt(form.maxBodyBytes, 10) || 128 * 1024 * 1024,
    targets,
    // Matching now lives on each target; legacy standalone routes are cleared on save.
    routes: [],
    quota,
  };
  return { config, secrets };
}

function coordinatorModeFromQuota(
  quota: AggregatorConfig["quota"],
): AggregatorQuotaCoordinatorMode {
  if (quota?.coordinatorUrl) return "client";
  if (quota?.coordinatorServePort !== undefined) return "host";
  return "local";
}

function dynamicTierDraftsFromConfig(
  dynamic: AggregatorTargetModel["dynamicConcurrency"] | undefined,
): AggregatorDynamicConcurrencyTierDraft[] {
  const tiers = dynamic?.tiers?.length
    ? dynamic.tiers
    : MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_TIERS;
  return tiers.map((tier) => ({
    usageRatePercent: String(tier.usageRatePercent),
    concurrency: String(tier.concurrency),
  }));
}

function quotaLimitsDraftFromStatus(quota: AggregatorConfig["quota"]) {
  return {
    quotaEnabled: quota?.enabled ?? false,
    quotaConcurrencyEnabled: quota?.concurrencyEnabled ?? false,
    quotaMaxWaitMs: String(quota?.maxWaitMs ?? MODEL_AGGREGATOR_DEFAULT_QUOTA_MAX_WAIT_MS),
    quotaSafetyRatio: String(quota?.safetyRatio ?? MODEL_AGGREGATOR_DEFAULT_QUOTA_SAFETY_RATIO),
    quotaOutputReserveTokens: String(
      quota?.outputReserveTokens ?? MODEL_AGGREGATOR_DEFAULT_OUTPUT_RESERVE_TOKENS,
    ),
  };
}

function quotaCoordinatorDraftFromStatus(
  quota: AggregatorConfig["quota"],
  status: ModelAggregatorStatus,
) {
  return {
    quotaCoordinatorMode: coordinatorModeFromQuota(quota),
    quotaCoordinatorUrl: quota?.coordinatorUrl ?? "",
    quotaCoordinatorServeHost: quota?.coordinatorServeHost ?? "127.0.0.1",
    quotaCoordinatorServePort:
      quota?.coordinatorServePort !== undefined ? String(quota.coordinatorServePort) : "",
    quotaCoordinatorSecretRef: quota?.coordinatorSecretRef ?? QUOTA_COORDINATOR_SECRET_REF,
    quotaCoordinatorSecretInput: "",
    quotaCoordinatorSecretConfigured: status.quotaSecretConfigured ?? false,
    quotaCoordinatorFallbackLocal: quota?.coordinatorFallbackLocal ?? true,
  };
}

function quotaDraftFromStatus(quota: AggregatorConfig["quota"], status: ModelAggregatorStatus) {
  return {
    ...quotaLimitsDraftFromStatus(quota),
    ...quotaCoordinatorDraftFromStatus(quota, status),
  };
}

function inferSourceType(target: AggregatorTarget): AggregatorSourceType {
  if (target.sourceType) return target.sourceType;
  try {
    const url = new URL(target.baseUrl);
    if (
      /^ark-[a-z0-9-]+\.bytedance\.net$/i.test(url.hostname) ||
      /^ark\.[a-z0-9-]+\.volces\.com$/i.test(url.hostname) ||
      url.pathname.replace(/\/+$/u, "").endsWith("/api/v3")
    ) {
      return "ark";
    }
  } catch {
    /* ignore malformed legacy URL */
  }
  return "ferry";
}

function modelDraftFromEntry(
  entry: AggregatorTargetModel,
  quota: number | undefined,
  concurrency: number | undefined,
): AggregatorTargetModelDraft {
  const tokensPerMinute = entry.tokensPerMinute ?? quota;
  const maxConcurrency = entry.maxConcurrency ?? concurrency;
  const dynamic = entry.dynamicConcurrency;
  return {
    ...createEmptyModel(),
    endpoint: entry.endpoint,
    modelName: entry.modelName ?? "",
    displayName: entry.displayName ?? "",
    contextWindow: entry.contextWindow ? String(entry.contextWindow) : "",
    tokensPerMinute: tokensPerMinute ? String(tokensPerMinute) : "",
    maxConcurrency: maxConcurrency ? String(maxConcurrency) : "",
    dynamicConcurrencyEnabled: dynamic?.enabled ?? false,
    dynamicUpdateIntervalMinutes: String(
      Math.max(
        1,
        Math.round(
          (dynamic?.updateIntervalMs ??
            MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_UPDATE_INTERVAL_MS) / 60_000,
        ),
      ),
    ),
    dynamicWindowMinutes: String(
      Math.max(
        1,
        Math.round(
          (dynamic?.windowMs ?? MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_WINDOW_MS) / 60_000,
        ),
      ),
    ),
    dynamicPercentile: String(
      dynamic?.percentile ?? MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_PERCENTILE,
    ),
    dynamicTiers: dynamicTierDraftsFromConfig(dynamic),
    reasoningEfforts: entry.reasoningEfforts?.join(", ") ?? "",
    priority: entry.priority !== undefined ? String(entry.priority) : "",
  };
}

function normalizeModelEntries(
  models: AggregatorTargetModelEntry[] | undefined,
): AggregatorTargetModel[] {
  const result: AggregatorTargetModel[] = [];
  for (const entry of models ?? []) {
    if (typeof entry === "string") {
      result.push({ endpoint: entry });
    } else if (entry && typeof entry === "object") {
      result.push(entry);
    }
  }
  return result;
}

function legacyMatchForTarget(
  routes: AggregatorConfig["routes"],
  target: AggregatorTarget,
  targetIndex: number,
): AggregatorTargetMatch | undefined {
  const matching = routes
    .map((route, index) => ({ route, index }))
    .filter(({ route }) => route.targetId === target.id)
    .sort((a, b) => b.route.priority - a.route.priority || a.index - b.index);
  if (matching.length === 0) {
    if (routes.length > 0) return undefined;
    // Configs without any routes get a safe default prefix condition from the target prefix.
    const prefix = target.modelMapping?.prefix;
    if (!prefix) return undefined;
    return {
      enabled: true,
      match: "prefix",
      pattern: prefix,
      priority: 100 - targetIndex,
    };
  }
  const route = matching[0]!.route;
  return {
    enabled: route.enabled,
    match: route.match,
    pattern: route.pattern,
    priority: route.priority,
    ...(route.modelOverride ? { modelOverride: route.modelOverride } : {}),
    ...(route.quotaTpm ? { quotaTpm: route.quotaTpm } : {}),
    ...(route.quotaMaxConcurrency ? { quotaMaxConcurrency: route.quotaMaxConcurrency } : {}),
  };
}

// oxlint-disable-next-line complexity -- Projects legacy targets, routes, model maps, and Ark URLs into one editable draft without dropping fields.
function targetDraftFromConfig(
  pub: AggregatorTarget,
  status: ModelAggregatorStatus,
  index: number,
): AggregatorTargetDraft {
  const secretById = new Map((status.targets ?? []).map((t) => [t.id, t.secretConfigured]));
  const auth = pub.auth;
  const sourceType = inferSourceType(pub);
  const legacyQuotas = pub.modelQuotas ?? {};
  const legacyConcurrency = pub.modelConcurrency ?? {};
  const entries = normalizeModelEntries(pub.models);
  const byEndpoint = new Map<string, AggregatorTargetModelDraft>();
  for (const entry of entries) {
    const modelDraft = modelDraftFromEntry(
      entry,
      legacyQuotas[entry.endpoint],
      legacyConcurrency[entry.endpoint],
    );
    // Earlier Ferry pulls stored the API display_name in 展示名; move it to 模型名
    // so 展示名 stays available as an optional manual override.
    if (sourceType === "ferry" && modelDraft.displayName && !modelDraft.modelName) {
      modelDraft.modelName = modelDraft.displayName;
      modelDraft.displayName = "";
    }
    byEndpoint.set(entry.endpoint, modelDraft);
  }
  for (const endpoint of Object.keys(legacyQuotas)) {
    if (byEndpoint.has(endpoint)) continue;
    const concurrency = legacyConcurrency[endpoint];
    byEndpoint.set(endpoint, {
      ...createEmptyModel(),
      endpoint,
      tokensPerMinute: String(legacyQuotas[endpoint]),
      maxConcurrency: concurrency ? String(concurrency) : "",
    });
  }
  for (const endpoint of Object.keys(legacyConcurrency)) {
    if (byEndpoint.has(endpoint)) continue;
    byEndpoint.set(endpoint, {
      ...createEmptyModel(),
      endpoint,
      maxConcurrency: String(legacyConcurrency[endpoint]),
    });
  }
  const config = status.config!;
  const match = pub.match ?? legacyMatchForTarget(config.routes, pub, index);
  const baseUrl =
    sourceType === "ark" && pub.baseUrl
      ? normalizeAggregatorBaseUrl("ark", pub.baseUrl)
      : pub.baseUrl;
  const prefix = pub.modelMapping?.prefix ?? (sourceType === "ark" ? "ark-" : "");
  return {
    id: pub.id,
    name: pub.name,
    sourceType,
    baseUrl,
    wireApis: normalizeAggregatorWireApis(pub),
    authKind: auth.type,
    headerName: auth.type === "header" ? auth.headerName : "",
    valuePrefix: auth.type === "header" ? (auth.valuePrefix ?? "") : "Bearer ",
    secretRef:
      auth.type === "none"
        ? secretRefForTarget(pub.id)
        : (auth.secretRef ?? secretRefForTarget(pub.id)),
    envKey: auth.type === "none" ? "" : (auth.envKey ?? ""),
    secretInput: "",
    secretConfigured:
      secretById.get(pub.id) ??
      Boolean(status.targets?.find((t) => t.id === pub.id)?.secretConfigured),
    modelsUrl: pub.modelsUrl ?? "",
    models: [...byEndpoint.values()],
    modelPrefix: prefix,
    renamesText: Object.entries(pub.modelMapping?.renames ?? {})
      .map(([upstream, exposed]) => `${upstream}=${exposed}`)
      .join("\n"),
    matchEnabled: match?.enabled ?? true,
    matchType: match?.match ?? "prefix",
    matchPattern: match?.pattern || prefix || defaultMatchPattern(sourceType),
    matchPriority: String(match?.priority ?? 100 - index),
    matchModelOverride: match?.modelOverride ?? "",
    quotaTpm: match?.quotaTpm ? String(match.quotaTpm) : "",
    quotaMaxConcurrency: match?.quotaMaxConcurrency ? String(match.quotaMaxConcurrency) : "",
  };
}

/** Populate the editor from a sanitized status snapshot. */
export function formFromStatus(status: ModelAggregatorStatus | null): AggregatorFormState {
  if (!status?.config) return createDefaultFormState();
  const c = status.config;
  const targets: AggregatorTargetDraft[] = c.targets.map((pub, index) =>
    targetDraftFromConfig(pub, status, index),
  );
  return {
    name: c.name,
    host: c.host,
    port: String(c.port),
    nodePath: c.nodePath ?? "",
    autostart: c.autostart,
    defaultTargetId: c.defaultTargetId ?? "",
    maxBodyBytes: String(c.maxBodyBytes ?? MODEL_AGGREGATOR_MAX_BODY_BYTES),
    targets,
    // Legacy routes are projected into target.match conditions.
    routes: [],
    ...quotaDraftFromStatus(c.quota, status),
  };
}

export interface FormIssue {
  field: string;
  message: string;
}

function validateListen(form: AggregatorFormState): FormIssue[] {
  const issues: FormIssue[] = [];
  const host = form.host.trim();
  if (!/^[A-Za-z0-9.\-:[\]]+$/u.test(host)) {
    issues.push({ field: "host", message: "监听地址格式无效。" });
  }
  const port = Number.parseInt(form.port, 10);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    issues.push({ field: "port", message: "端口需为 1024–65535 的整数。" });
  }
  return issues;
}

export function exposedModelIdsForDraft(target: AggregatorTargetDraft): string[] {
  const prefix = target.modelPrefix.trim();
  const renames = parseModelRenames(target.renamesText).renames;
  const exposed = new Set<string>();
  for (const entry of target.models) {
    const upstream = entry.endpoint.trim();
    if (!upstream) continue;
    exposed.add(`${prefix}${renames[upstream] ?? upstream}`);
  }
  for (const upstream of Object.keys(renames)) {
    exposed.add(`${prefix}${renames[upstream]}`);
  }
  return [...exposed];
}

function validateModelDynamicConcurrency(
  model: AggregatorTargetModelDraft,
  endpoint: string,
  field: string,
  quotaConcurrencyEnabled: boolean,
): FormIssue[] {
  if (!model.dynamicConcurrencyEnabled) return [];
  const issues: FormIssue[] = [];
  if (!quotaConcurrencyEnabled) {
    issues.push({
      field,
      message: `模型 ${endpoint} 启用动态并发度前需先启用任务并发度。`,
    });
  }
  const maxMinutes = MODEL_AGGREGATOR_MAX_QUOTA_WAIT_MS / 60_000;
  const interval = Number.parseInt(model.dynamicUpdateIntervalMinutes, 10);
  if (!Number.isInteger(interval) || interval < 1 || interval > maxMinutes) {
    issues.push({
      field,
      message: `模型 ${endpoint} 的动态并发度更新间隔需为 1–${maxMinutes} 分钟的整数。`,
    });
  }
  const window = Number.parseInt(model.dynamicWindowMinutes, 10);
  if (!Number.isInteger(window) || window < 1 || window > maxMinutes) {
    issues.push({
      field,
      message: `模型 ${endpoint} 的动态并发度统计窗口需为 1–${maxMinutes} 分钟的整数。`,
    });
  }
  const percentile = Number(model.dynamicPercentile);
  if (!Number.isFinite(percentile) || percentile < 1 || percentile > 100) {
    issues.push({ field, message: `模型 ${endpoint} 的动态并发度分位需在 1–100 之间。` });
  }
  return [...issues, ...validateDynamicTierRows(model.dynamicTiers, field, endpoint)];
}

// oxlint-disable-next-line complexity -- Validates all per-target and per-model optional fields in one pass for actionable form errors.
export function validateTargetExtras(
  target: AggregatorTargetDraft,
  options: { quotaConcurrencyEnabled?: boolean } = {},
): FormIssue[] {
  const quotaConcurrencyEnabled = options.quotaConcurrencyEnabled ?? true;
  const issues: FormIssue[] = [];
  const field = `target:${target.id}`;
  const label = target.name || target.id;
  const validWireApis = target.wireApis.filter((item) => AGGREGATOR_WIRE_APIS.includes(item));
  if (new Set(validWireApis).size === 0) {
    issues.push({ field, message: `目标 ${label} 至少选择一个下游支持的 Wire API 协议。` });
  }
  if (target.envKey.trim() && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(target.envKey.trim())) {
    issues.push({ field, message: `目标 ${label} 的环境变量名不合法。` });
  }
  if (target.sourceType === "ark" && target.modelsUrl.trim()) {
    issues.push({
      field,
      message: `目标 ${label} 为方舟源，不支持模型列表地址，请手动添加模型。`,
    });
  }
  if (target.modelsUrl.trim() && !/^https?:\/\/.+/i.test(target.modelsUrl.trim())) {
    issues.push({ field, message: `目标 ${label} 的模型列表地址需为 http/https URL。` });
  }
  if (target.sourceType === "ark" && hasLegacyArkWireVersionPath(target.baseUrl.trim())) {
    issues.push({
      field,
      message: `目标 ${label} 的方舟 Base URL 应填写公共前缀（如 .../api），不要包含 /v3。`,
    });
  }
  const { errors } = parseModelRenames(target.renamesText);
  for (const error of errors) issues.push({ field, message: error });
  if (target.matchEnabled || target.matchPattern.trim()) {
    if (!target.matchPattern.trim()) {
      issues.push({ field, message: `目标 ${label} 的匹配条件不能为空。` });
    }
    if (target.matchType === "wildcard" && !target.matchPattern.includes("*")) {
      issues.push({ field, message: `目标 ${label} 的通配匹配条件必须包含 *。` });
    }
  }
  const seenEndpoints = new Set<string>();
  const modelKeyLabel = target.sourceType === "ark" ? "接入点" : "模型 ID ";
  for (const model of target.models) {
    const endpoint = model.endpoint.trim();
    const hasMetadata =
      model.modelName.trim() ||
      model.displayName.trim() ||
      model.contextWindow.trim() ||
      model.tokensPerMinute.trim() ||
      model.maxConcurrency.trim() ||
      model.dynamicConcurrencyEnabled ||
      model.reasoningEfforts.trim() ||
      model.priority.trim();
    if (!endpoint) {
      if (hasMetadata) {
        issues.push({ field, message: `目标 ${label} 存在缺少${modelKeyLabel}的模型配置。` });
      }
      continue;
    }
    if (seenEndpoints.has(endpoint)) {
      issues.push({ field, message: `目标 ${label} 的${modelKeyLabel}重复：${endpoint}` });
    }
    seenEndpoints.add(endpoint);
    if (model.contextWindow.trim()) {
      const value = Number.parseInt(model.contextWindow, 10);
      if (!Number.isInteger(value) || value <= 0) {
        issues.push({ field, message: `模型 ${endpoint} 的上下文窗口需为正整数。` });
      }
    }
    if (model.tokensPerMinute.trim()) {
      const value = Number.parseInt(model.tokensPerMinute, 10);
      if (!Number.isInteger(value) || value < 1 || value > 100_000_000) {
        issues.push({
          field,
          message: `模型 ${endpoint} 的每分钟 token 数需为 1–100000000 的整数。`,
        });
      }
    }
    if (model.maxConcurrency.trim()) {
      const value = Number.parseInt(model.maxConcurrency, 10);
      if (!Number.isInteger(value) || value < 1 || value > MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY) {
        issues.push({
          field,
          message: `模型 ${endpoint} 的任务并发度需为 1–${MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY} 的整数。`,
        });
      }
    }
    if (model.priority.trim()) {
      const value = parseModelPriority(model.priority);
      if (
        value === undefined ||
        value < MODEL_AGGREGATOR_MODEL_PRIORITY_MIN ||
        value > MODEL_AGGREGATOR_MODEL_PRIORITY_MAX
      ) {
        issues.push({
          field,
          message: `模型 ${endpoint} 的优先级需为 ${MODEL_AGGREGATOR_MODEL_PRIORITY_MIN}–${MODEL_AGGREGATOR_MODEL_PRIORITY_MAX} 的整数。`,
        });
      }
    }
    issues.push(
      ...validateModelDynamicConcurrency(
        model,
        endpoint,
        `target:${target.id}:model:${endpoint}:dynamicConcurrency`,
        quotaConcurrencyEnabled,
      ),
    );
  }
  if (target.quotaTpm.trim()) {
    const quotaTpm = Number.parseInt(target.quotaTpm, 10);
    if (!Number.isInteger(quotaTpm) || quotaTpm < 1 || quotaTpm > 100_000_000) {
      issues.push({ field, message: `目标 ${label} 的兜底 TPM 需为 1–100000000 的整数。` });
    }
  }
  if (target.quotaMaxConcurrency.trim()) {
    const concurrency = Number.parseInt(target.quotaMaxConcurrency, 10);
    if (
      !Number.isInteger(concurrency) ||
      concurrency < 1 ||
      concurrency > MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY
    ) {
      issues.push({
        field,
        message: `目标 ${label} 的兜底并发度需为 1–${MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY} 的整数。`,
      });
    }
  }
  const prefix = target.modelPrefix.trim();
  const exposed = new Map<string, string>();
  for (const [upstream, renamed] of Object.entries(parseModelRenames(target.renamesText).renames)) {
    const publicId = `${prefix}${renamed}`;
    const previous = exposed.get(publicId);
    if (previous && previous !== upstream) {
      issues.push({ field, message: `目标 ${label} 映射后的模型名重复：${publicId}` });
    }
    exposed.set(publicId, upstream);
  }
  return issues;
}

function validateTargetModelConflicts(targets: AggregatorTargetDraft[]): FormIssue[] {
  const issues: FormIssue[] = [];
  const prefixOwners = new Map<string, AggregatorTargetDraft[]>();
  for (const target of targets) {
    const prefix = target.modelPrefix.trim();
    if (!prefix) continue;
    const owners = prefixOwners.get(prefix) ?? [];
    owners.push(target);
    prefixOwners.set(prefix, owners);
  }
  for (const [prefix, owners] of prefixOwners) {
    for (const target of owners.slice(1)) {
      const other = owners[0]!;
      issues.push({
        field: `target:${target.id}`,
        message: `目标 ${target.name || target.id} 与 ${other.name || other.id} 使用了相同的模型前缀「${prefix}」，请为每个下游源配置不同前缀。`,
      });
    }
  }
  const ownersByModel = new Map<string, AggregatorTargetDraft[]>();
  for (const target of targets) {
    for (const model of exposedModelIdsForDraft(target)) {
      const owners = ownersByModel.get(model) ?? [];
      owners.push(target);
      ownersByModel.set(model, owners);
    }
  }
  for (const [model, owners] of ownersByModel) {
    if (owners.length < 2) continue;
    const target = owners[1]!;
    const other = owners[0]!;
    issues.push({
      field: `target:${target.id}`,
      message: `目标 ${target.name || target.id} 与 ${other.name || other.id} 的对外模型名重复（如「${model}」），请为下游源配置不同的模型前缀。`,
    });
  }
  return issues;
}

function validateTargets(form: AggregatorFormState): { issues: FormIssue[]; ids: Set<string> } {
  const issues: FormIssue[] = [];
  const ids = new Set<string>();
  if (form.targets.length === 0) {
    issues.push({ field: "targets", message: "至少配置一个转发目标。" });
  }
  for (const target of form.targets) {
    if (ids.has(target.id)) {
      issues.push({ field: "targets", message: `目标 ID 重复：${target.id}` });
    }
    ids.add(target.id);
    const field = `target:${target.id}`;
    const label = target.name || target.id;
    if (!/^https?:\/\/.+/i.test(target.baseUrl.trim())) {
      issues.push({ field, message: `目标 ${label} 的 Base URL 非法。` });
    }
    if (/:\/\/[^/\s:@]+:[^/\s@]+@/.test(target.baseUrl)) {
      issues.push({ field, message: "Base URL 不能内嵌用户名/密码。" });
    }
    if (target.authKind === "header" && !target.headerName.trim()) {
      issues.push({ field, message: `目标 ${label} 的认证头名称必填。` });
    }
    issues.push(
      ...validateTargetExtras(target, {
        quotaConcurrencyEnabled: form.quotaConcurrencyEnabled,
      }),
    );
  }
  issues.push(...validateTargetModelConflicts(form.targets));
  return { issues, ids };
}

function validateRoutes(form: AggregatorFormState, targetIds: Set<string>): FormIssue[] {
  const issues: FormIssue[] = [];
  for (const route of form.routes) {
    if (!targetIds.has(route.targetId)) {
      issues.push({
        field: `route:${route.id}`,
        message: `路由 ${route.name || route.pattern} 引用了不存在的目标。`,
      });
    }
    if (!route.pattern.trim()) {
      issues.push({ field: `route:${route.id}`, message: "路由匹配模式不能为空。" });
    }
    if (route.match === "wildcard" && !route.pattern.includes("*")) {
      issues.push({ field: `route:${route.id}`, message: "通配路由必须包含 *。" });
    }
  }
  if (form.defaultTargetId && !targetIds.has(form.defaultTargetId)) {
    issues.push({ field: "defaultTargetId", message: "默认目标不存在。" });
  }
  return issues;
}

function validateQuotaLimits(form: AggregatorFormState): FormIssue[] {
  const issues: FormIssue[] = [];
  const maxWait = Number.parseInt(form.quotaMaxWaitMs, 10);
  if (!Number.isInteger(maxWait) || maxWait < 0 || maxWait > MODEL_AGGREGATOR_MAX_QUOTA_WAIT_MS) {
    issues.push({
      field: "quotaMaxWaitMs",
      message: `等待上限需为 0–${MODEL_AGGREGATOR_MAX_QUOTA_WAIT_MS} 毫秒的整数。`,
    });
  }
  const ratio = Number(form.quotaSafetyRatio);
  if (!Number.isFinite(ratio) || ratio < 0.1 || ratio > 1) {
    issues.push({ field: "quotaSafetyRatio", message: "安全系数需在 0.1–1 之间。" });
  }
  const reserve = Number.parseInt(form.quotaOutputReserveTokens, 10);
  if (!Number.isInteger(reserve) || reserve < 0 || reserve > 1_000_000) {
    issues.push({
      field: "quotaOutputReserveTokens",
      message: "输出预留 token 数需为 0–1000000 的整数。",
    });
  }
  return issues;
}

function validateCoordinatorFields(form: AggregatorFormState): FormIssue[] {
  const issues: FormIssue[] = [];
  if (
    form.quotaCoordinatorMode !== "local" &&
    !form.quotaCoordinatorSecretConfigured &&
    !form.quotaCoordinatorSecretInput.trim()
  ) {
    issues.push({
      field: "quotaCoordinatorSecret",
      message: "配置共享额度协调端时必须填写共享密钥。",
    });
  }
  if (form.quotaCoordinatorMode === "client") {
    const url = form.quotaCoordinatorUrl.trim();
    if (!/^https?:\/\/.+/i.test(url)) {
      issues.push({
        field: "quotaCoordinatorUrl",
        message: "共享额度协调端地址需为 http/https URL。",
      });
    } else if (/:\/\/[^/\s:@]+:[^/\s@]+@/.test(url)) {
      issues.push({ field: "quotaCoordinatorUrl", message: "协调端地址不能内嵌用户名/密码。" });
    }
  }
  if (form.quotaCoordinatorMode === "host") {
    const host = form.quotaCoordinatorServeHost.trim();
    if (!/^[A-Za-z0-9.\-:[\]]+$/u.test(host)) {
      issues.push({
        field: "quotaCoordinatorServeHost",
        message: "共享额度协调端监听地址格式非法。",
      });
    }
    const port = Number.parseInt(form.quotaCoordinatorServePort, 10);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      issues.push({
        field: "quotaCoordinatorServePort",
        message: "共享额度协调端端口需为 1024–65535 的整数。",
      });
    } else if (port === (Number.parseInt(form.port, 10) || MODEL_AGGREGATOR_DEFAULT_PORT)) {
      issues.push({
        field: "quotaCoordinatorServePort",
        message: "共享额度协调端端口不能与聚合代理监听端口相同。",
      });
    }
  }
  return issues;
}

function validateDynamicTierRows(
  tiers: AggregatorDynamicConcurrencyTierDraft[],
  field: string,
  modelEndpoint?: string,
): FormIssue[] {
  const issues: FormIssue[] = [];
  const prefix = modelEndpoint ? `模型 ${modelEndpoint} 的` : "";
  if (tiers.length < 1 || tiers.length > MODEL_AGGREGATOR_MAX_DYNAMIC_CONCURRENCY_TIERS) {
    issues.push({
      field,
      message: `${prefix}动态并发度档位需为 1–${MODEL_AGGREGATOR_MAX_DYNAMIC_CONCURRENCY_TIERS} 行。`,
    });
  }
  let previousPercent = -Infinity;
  let previousConcurrency = Infinity;
  for (const tier of tiers) {
    const usageRatePercent = Number(tier.usageRatePercent);
    if (
      tier.usageRatePercent.trim() === "" ||
      !Number.isFinite(usageRatePercent) ||
      usageRatePercent < 0 ||
      usageRatePercent > 100
    ) {
      issues.push({
        field,
        message: `${prefix}档位的 token 使用率上限需在 0–100 之间。`,
      });
    } else if (usageRatePercent <= previousPercent) {
      issues.push({
        field,
        message: `${prefix}动态并发度档位的 token 使用率上限必须严格递增。`,
      });
      previousPercent = usageRatePercent;
    } else {
      previousPercent = usageRatePercent;
    }
    const concurrency = Number.parseInt(tier.concurrency, 10);
    if (
      !Number.isInteger(concurrency) ||
      concurrency < 1 ||
      concurrency > MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY
    ) {
      issues.push({
        field,
        message: `${prefix}档位并发令牌需为 1–${MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY} 的整数。`,
      });
    } else if (concurrency > previousConcurrency) {
      issues.push({
        field,
        message: `${prefix}动态并发度档位必须随 token 使用率升高保持并发令牌不增。`,
      });
      previousConcurrency = concurrency;
    } else {
      previousConcurrency = concurrency;
    }
  }
  return issues;
}

function validateQuota(form: AggregatorFormState): FormIssue[] {
  return [...validateQuotaLimits(form), ...validateCoordinatorFields(form)];
}

/** Lightweight client-side validation; the daemon repeats the authoritative checks. */
export function validateForm(form: AggregatorFormState): FormIssue[] {
  const { issues: targetIssues, ids } = validateTargets(form);
  return [
    ...validateListen(form),
    ...targetIssues,
    ...validateRoutes(form, ids),
    ...validateQuota(form),
  ];
}

/** Move an item by delta in a list (used by legacy editors). */
export function moveDraft<T>(items: T[], index: number, delta: number): T[] {
  const next = [...items];
  const target = index + delta;
  if (target < 0 || target >= next.length) return next;
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  return next;
}
