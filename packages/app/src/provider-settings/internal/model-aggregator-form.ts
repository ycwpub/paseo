import {
  MODEL_AGGREGATOR_DEFAULT_OUTPUT_RESERVE_TOKENS,
  MODEL_AGGREGATOR_DEFAULT_PORT,
  MODEL_AGGREGATOR_DEFAULT_QUOTA_MAX_WAIT_MS,
  MODEL_AGGREGATOR_DEFAULT_QUOTA_SAFETY_RATIO,
  MODEL_AGGREGATOR_MAX_BODY_BYTES,
  MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY,
  MODEL_AGGREGATOR_MAX_QUOTA_WAIT_MS,
  type AggregatorAuth,
  type AggregatorConfig,
  type AggregatorRoute,
  type AggregatorTarget,
  type ModelAggregatorStatus,
} from "@getpaseo/protocol/model-aggregator";

export interface AggregatorTargetDraft {
  id: string;
  name: string;
  baseUrl: string;
  /** Empty means transparent pass-through using the incoming endpoint protocol. */
  wireApi: "" | "responses" | "chat_completions" | "messages";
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
  /** One upstream model id per line. */
  modelsText: string;
  modelPrefix: string;
  /** One `upstream=exposed` mapping per line (or a JSON object). */
  renamesText: string;
  /** One `upstreamModel=tpm` entry per line (or a JSON object). */
  modelQuotasText: string;
  /** One `upstreamModel=maxConcurrency` entry per line (or a JSON object). */
  modelConcurrencyText: string;
}

export type AggregatorQuotaCoordinatorMode = "local" | "client" | "host";

export interface AggregatorRouteDraft {
  id: string;
  name: string;
  match: AggregatorRoute["match"];
  pattern: string;
  priority: string;
  targetId: string;
  modelOverride: string;
  /** Fallback TPM for models without a target modelQuotas entry. */
  quotaTpm: string;
  /** Fallback max concurrency for models without a target modelConcurrency entry. */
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

export function createEmptyTarget(): AggregatorTargetDraft {
  const id = newDraftId("target");
  return {
    id,
    name: "",
    baseUrl: "",
    wireApi: "",
    authKind: "bearer",
    headerName: "",
    valuePrefix: "Bearer ",
    secretRef: secretRefForTarget(id),
    envKey: "",
    secretInput: "",
    secretConfigured: false,
    modelsUrl: "",
    modelsText: "",
    modelPrefix: "",
    renamesText: "",
    modelQuotasText: "",
    modelConcurrencyText: "",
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
  const trimmed = text.trim();
  if (!trimmed) return { quotas: {}, errors: [] };
  const entries: Array<[unknown, unknown]> = [];
  const errors: string[] = [];
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { quotas: {}, errors: ["模型额度需为 JSON 对象或每行 上游模型=TPM。"] };
      }
      entries.push(...Object.entries(parsed));
    } catch {
      return { quotas: {}, errors: ["模型额度 JSON 解析失败。"] };
    }
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      const item = line.trim();
      if (!item) continue;
      const index = item.indexOf("=");
      if (index <= 0 || index === item.length - 1) {
        errors.push(`模型额度需写成 上游模型=TPM：${item}`);
        continue;
      }
      entries.push([item.slice(0, index).trim(), item.slice(index + 1).trim()]);
    }
  }
  const quotas: Record<string, number> = {};
  for (const [rawModel, rawTpm] of entries) {
    const model = typeof rawModel === "string" ? rawModel.trim() : "";
    const tpm = typeof rawTpm === "number" ? rawTpm : Number.parseInt(String(rawTpm), 10);
    if (!model) {
      errors.push("模型额度缺少上游模型名。");
      continue;
    }
    if (!Number.isInteger(tpm) || tpm < 1 || tpm > 100_000_000) {
      errors.push(`模型 ${model} 的每分钟 token 数需为 1–100000000 的整数。`);
      continue;
    }
    quotas[model] = tpm;
  }
  return { quotas, errors };
}

export function parseModelConcurrency(text: string): {
  limits: Record<string, number>;
  errors: string[];
} {
  const trimmed = text.trim();
  if (!trimmed) return { limits: {}, errors: [] };
  const entries: Array<[unknown, unknown]> = [];
  const errors: string[] = [];
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { limits: {}, errors: ["模型并发度需为 JSON 对象或每行 上游模型=并发度。"] };
      }
      entries.push(...Object.entries(parsed));
    } catch {
      return { limits: {}, errors: ["模型并发度 JSON 解析失败。"] };
    }
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      const item = line.trim();
      if (!item) continue;
      const index = item.indexOf("=");
      if (index <= 0 || index === item.length - 1) {
        errors.push(`模型并发度需写成 上游模型=并发度：${item}`);
        continue;
      }
      entries.push([item.slice(0, index).trim(), item.slice(index + 1).trim()]);
    }
  }
  const limits: Record<string, number> = {};
  for (const [rawModel, rawLimit] of entries) {
    const model = typeof rawModel === "string" ? rawModel.trim() : "";
    const limit = typeof rawLimit === "number" ? rawLimit : Number.parseInt(String(rawLimit), 10);
    if (!model) {
      errors.push("模型并发度缺少上游模型名。");
      continue;
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY) {
      errors.push(
        `模型 ${model} 的任务并发度需为 1–${MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY} 的整数。`,
      );
      continue;
    }
    limits[model] = limit;
  }
  return { limits, errors };
}

function formatModelNumberMap(values: Record<string, number> | undefined): string {
  return Object.entries(values ?? {})
    .map(([model, value]) => `${model}=${value}`)
    .join("\n");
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

function authFromDraft(draft: AggregatorTargetDraft): AggregatorAuth {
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

/** Build the save payload. `secrets` only contains newly typed non-empty secrets. */
export function buildSavePayload(form: AggregatorFormState): {
  config: AggregatorConfig;
  secrets: Record<string, string>;
} {
  const secrets: Record<string, string> = {};
  const targets: AggregatorTarget[] = form.targets.map((draft) => {
    const auth = authFromDraft(draft);
    if (draft.secretInput.trim() && auth.type !== "none" && "secretRef" in auth && auth.secretRef) {
      secrets[auth.secretRef] = draft.secretInput;
    }
    const renames = parseModelRenames(draft.renamesText).renames;
    const prefix = draft.modelPrefix.trim();
    const mapping =
      prefix || Object.keys(renames).length > 0
        ? {
            ...(prefix ? { prefix } : {}),
            ...(Object.keys(renames).length > 0 ? { renames } : {}),
          }
        : undefined;
    const models = parseStaticModels(draft.modelsText);
    const modelQuotas = parseModelQuotas(draft.modelQuotasText).quotas;
    const modelConcurrency = parseModelConcurrency(draft.modelConcurrencyText).limits;
    return {
      id: draft.id,
      name: draft.name.trim() || draft.id,
      baseUrl: draft.baseUrl.trim(),
      ...(draft.wireApi ? { wireApi: draft.wireApi } : {}),
      auth,
      ...(draft.modelsUrl.trim() ? { modelsUrl: draft.modelsUrl.trim() } : {}),
      ...(models.length > 0 ? { models } : {}),
      ...(mapping ? { modelMapping: mapping } : {}),
      ...(Object.keys(modelQuotas).length > 0 ? { modelQuotas } : {}),
      ...(Object.keys(modelConcurrency).length > 0 ? { modelConcurrency } : {}),
    };
  });

  const routes: AggregatorRoute[] = form.routes.map((draft) => {
    const quotaTpm = Number.parseInt(draft.quotaTpm, 10);
    const quotaMaxConcurrency = Number.parseInt(draft.quotaMaxConcurrency, 10);
    return {
      id: draft.id,
      name: draft.name.trim(),
      match: draft.match,
      pattern: draft.pattern.trim(),
      priority: Number.parseInt(draft.priority, 10) || 0,
      targetId: draft.targetId,
      ...(draft.modelOverride.trim() ? { modelOverride: draft.modelOverride.trim() } : {}),
      ...(Number.isInteger(quotaTpm) && quotaTpm > 0 ? { quotaTpm } : {}),
      ...(Number.isInteger(quotaMaxConcurrency) && quotaMaxConcurrency > 0
        ? { quotaMaxConcurrency }
        : {}),
      enabled: draft.enabled,
    };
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
    // Legacy standalone groups are intentionally dropped; TPM now lives on targets.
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
    routes,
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

function upstreamFromExposed(target: AggregatorConfig["targets"][number], exposed: string): string {
  const mapping = target.modelMapping;
  if (!mapping) return exposed;
  let current = exposed;
  const prefix = mapping.prefix ?? "";
  let stripped = false;
  if (prefix && current.startsWith(prefix)) {
    current = current.slice(prefix.length);
    stripped = true;
  }
  for (const [upstream, renamed] of Object.entries(mapping.renames ?? {})) {
    if (renamed === current) return upstream;
  }
  return stripped ? current : exposed;
}

function legacyQuotaForRoutes(config: AggregatorConfig): Map<string, number> {
  const quotasByKey = new Map<string, number>();
  const groupTpm = new Map(
    (config.quota?.groups ?? []).map((group) => [group.id, group.tpm] as const),
  );
  for (const route of config.routes) {
    if (!route.quotaGroupId) continue;
    const tpm = groupTpm.get(route.quotaGroupId);
    if (!tpm) continue;
    const target = config.targets.find((item) => item.id === route.targetId);
    if (!target) continue;
    const upstream = route.modelOverride ?? upstreamFromExposed(target, route.pattern);
    const key = `${target.id}\n${upstream}`;
    const existing = quotasByKey.get(key);
    quotasByKey.set(key, existing ? Math.min(existing, tpm) : tpm);
  }
  return quotasByKey;
}

/** Populate the editor from a sanitized status snapshot. */
export function formFromStatus(status: ModelAggregatorStatus | null): AggregatorFormState {
  if (!status?.config) return createDefaultFormState();
  const c = status.config;
  const secretById = new Map((status.targets ?? []).map((t) => [t.id, t.secretConfigured]));
  const legacyQuotas = legacyQuotaForRoutes(c);
  const targets: AggregatorTargetDraft[] = c.targets.map((pub) => {
    const auth = pub.auth;
    const quotas: Record<string, number> = { ...pub.modelQuotas };
    for (const [key, tpm] of legacyQuotas) {
      const [targetId, upstream] = key.split("\n");
      if (targetId !== pub.id || !upstream) continue;
      const existing = quotas[upstream];
      quotas[upstream] = existing ? Math.min(existing, tpm) : tpm;
    }
    const base: AggregatorTargetDraft = {
      id: pub.id,
      name: pub.name,
      baseUrl: pub.baseUrl,
      wireApi: pub.wireApi ?? "",
      authKind: auth.type,
      headerName: auth.type === "header" ? auth.headerName : "",
      valuePrefix: auth.type === "header" ? (auth.valuePrefix ?? "") : "Bearer ",
      secretRef:
        auth.type === "none"
          ? secretRefForTarget(pub.id)
          : (auth.secretRef ?? secretRefForTarget(pub.id)),
      envKey: auth.type === "none" ? "" : (auth.envKey ?? ""),
      secretInput: "",
      secretConfigured: secretById.get(pub.id) ?? false,
      modelsUrl: pub.modelsUrl ?? "",
      modelsText: (pub.models ?? []).join("\n"),
      modelPrefix: pub.modelMapping?.prefix ?? "",
      renamesText: Object.entries(pub.modelMapping?.renames ?? {})
        .map(([upstream, exposed]) => `${upstream}=${exposed}`)
        .join("\n"),
      modelQuotasText: formatModelNumberMap(quotas),
      modelConcurrencyText: formatModelNumberMap(pub.modelConcurrency),
    };
    return base;
  });
  const legacyGroupTpm = new Map(
    (c.quota?.groups ?? []).map((group) => [group.id, group.tpm] as const),
  );
  const routes: AggregatorRouteDraft[] = c.routes.map((r) => {
    const legacyTpm = r.quotaGroupId ? legacyGroupTpm.get(r.quotaGroupId) : undefined;
    return {
      id: r.id,
      name: r.name,
      match: r.match,
      pattern: r.pattern,
      priority: String(r.priority),
      targetId: r.targetId,
      modelOverride: r.modelOverride ?? "",
      quotaTpm: String(r.quotaTpm ?? legacyTpm ?? ""),
      quotaMaxConcurrency: String(r.quotaMaxConcurrency ?? ""),
      enabled: r.enabled,
    };
  });
  return {
    name: c.name,
    host: c.host,
    port: String(c.port),
    nodePath: c.nodePath ?? "",
    autostart: c.autostart,
    defaultTargetId: c.defaultTargetId ?? "",
    maxBodyBytes: String(c.maxBodyBytes ?? MODEL_AGGREGATOR_MAX_BODY_BYTES),
    targets,
    routes,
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
  if (host !== "127.0.0.1" && host !== "localhost") {
    issues.push({ field: "host", message: "首期仅支持回环地址 127.0.0.1 / localhost。" });
  }
  const port = Number.parseInt(form.port, 10);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    issues.push({ field: "port", message: "端口需为 1024–65535 的整数。" });
  }
  return issues;
}

function exposedModelIdsForDraft(target: AggregatorTargetDraft): string[] {
  const prefix = target.modelPrefix.trim();
  const renames = parseModelRenames(target.renamesText).renames;
  const upstreams = new Set([...parseStaticModels(target.modelsText), ...Object.keys(renames)]);
  const exposed = new Set<string>();
  for (const upstream of upstreams) {
    const renamed = renames[upstream] ?? upstream;
    exposed.add(`${prefix}${renamed}`);
  }
  return [...exposed];
}

function validateTargetExtras(target: AggregatorTargetDraft): FormIssue[] {
  const issues: FormIssue[] = [];
  const field = `target:${target.id}`;
  const label = target.name || target.id;
  if (target.envKey.trim() && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(target.envKey.trim())) {
    issues.push({ field, message: `目标 ${label} 的环境变量名不合法。` });
  }
  if (target.modelsUrl.trim() && !/^https?:\/\/.+/i.test(target.modelsUrl.trim())) {
    issues.push({ field, message: `目标 ${label} 的模型列表地址需为 http/https URL。` });
  }
  const { renames, errors } = parseModelRenames(target.renamesText);
  for (const error of errors) issues.push({ field, message: error });
  const quotaResult = parseModelQuotas(target.modelQuotasText);
  for (const error of quotaResult.errors) issues.push({ field, message: error });
  const concurrencyResult = parseModelConcurrency(target.modelConcurrencyText);
  for (const error of concurrencyResult.errors) issues.push({ field, message: error });
  const prefix = target.modelPrefix.trim();
  const exposed = new Map<string, string>();
  for (const [upstream, renamed] of Object.entries(renames)) {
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
  const pairConflicts = new Map<
    string,
    { target: AggregatorTargetDraft; other: AggregatorTargetDraft; model: string }
  >();
  for (const [model, owners] of ownersByModel) {
    if (owners.length < 2) continue;
    for (let index = 1; index < owners.length; index++) {
      const target = owners[index]!;
      const other = owners[0]!;
      const key = `${other.id}\n${target.id}`;
      if (!pairConflicts.has(key)) pairConflicts.set(key, { target, other, model });
    }
  }
  for (const { target, other, model } of pairConflicts.values()) {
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
    issues.push(...validateTargetExtras(target));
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
    if (route.quotaTpm.trim()) {
      const quotaTpm = Number.parseInt(route.quotaTpm, 10);
      if (!Number.isInteger(quotaTpm) || quotaTpm < 1 || quotaTpm > 100_000_000) {
        issues.push({
          field: `route:${route.id}`,
          message: `路由 ${route.name || route.pattern} 的兜底 TPM 需为 1–100000000 的整数。`,
        });
      }
    }
    if (route.quotaMaxConcurrency.trim()) {
      const concurrency = Number.parseInt(route.quotaMaxConcurrency, 10);
      if (
        !Number.isInteger(concurrency) ||
        concurrency < 1 ||
        concurrency > MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY
      ) {
        issues.push({
          field: `route:${route.id}`,
          message: `路由 ${route.name || route.pattern} 的兜底并发度需为 1–${MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY} 的整数。`,
        });
      }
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

/** Move a route by delta in the editor list (visual ordering only; priority decides runtime order). */
export function moveDraft<T>(items: T[], index: number, delta: number): T[] {
  const next = [...items];
  const target = index + delta;
  if (target < 0 || target >= next.length) return next;
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  return next;
}
