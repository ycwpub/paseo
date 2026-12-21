import { z } from "zod";
import { ModelGatewayInstallationSchema, ModelGatewayInstallPathsSchema } from "./model-gateway.js";

/**
 * Built-in transparent model aggregator.
 *
 * The aggregator runtime is an independent Node process installed into a
 * private directory and managed through the OS service manager. Protocol
 * conversion is delegated to a locally installed LiteLLM environment that is
 * detected or downloaded on demand, never bundled with Paseo.
 */

export const MODEL_AGGREGATOR_PROVIDER_ID = "aggregator";
export const MODEL_AGGREGATOR_DEFAULT_PORT = 8791;
export const MODEL_AGGREGATOR_MAX_RULES = 200;
export const MODEL_AGGREGATOR_MAX_TARGETS = 50;
export const MODEL_AGGREGATOR_MAX_BODY_BYTES = 128 * 1024 * 1024;
export const MODEL_AGGREGATOR_DEFAULT_QUOTA_MAX_WAIT_MS = 24 * 60 * 60 * 1000;
export const MODEL_AGGREGATOR_MAX_QUOTA_WAIT_MS = 7 * 24 * 60 * 60 * 1000;
export const MODEL_AGGREGATOR_DEFAULT_QUOTA_SAFETY_RATIO = 0.85;
export const MODEL_AGGREGATOR_DEFAULT_OUTPUT_RESERVE_TOKENS = 4096;
export const MODEL_AGGREGATOR_MAX_QUOTA_GROUPS = 50;
export const MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY = 10_000;
export const MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_UPDATE_INTERVAL_MS = 60 * 60 * 1000;
export const MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_WINDOW_MS = 60 * 60 * 1000;
export const MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_PERCENTILE = 90;
export const MODEL_AGGREGATOR_MAX_DYNAMIC_CONCURRENCY_TIERS = 20;
export const MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_TIERS = [
  { usageRatePercent: 10, concurrency: 5 },
  { usageRatePercent: 20, concurrency: 3 },
  { usageRatePercent: 30, concurrency: 2 },
  { usageRatePercent: 100, concurrency: 1 },
] as const;
export const MODEL_AGGREGATOR_DEFAULT_MODEL_PRIORITY = 100;
export const MODEL_AGGREGATOR_MODEL_PRIORITY_MIN = -100_000;
export const MODEL_AGGREGATOR_MODEL_PRIORITY_MAX = 100_000;
/** Secret snapshot key for this host's model aggregator access key. */
export const MODEL_AGGREGATOR_ACCESS_KEY = "aggregator-access-key";
/** Secret snapshot key for the key used to call a remote model aggregator. */
export const MODEL_AGGREGATOR_REMOTE_SECRET_KEY = "aggregator-remote-key";

export const AggregatorCredentialEnvSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "环境变量名不合法");

export const AggregatorAuthSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }),
  z.object({
    type: z.literal("bearer"),
    // Reference into the private secrets snapshot; never the secret itself.
    secretRef: z.string().min(1).max(128).optional(),
    // Resolve the credential from the runner process environment at request time.
    envKey: AggregatorCredentialEnvSchema.optional(),
  }),
  z.object({
    type: z.literal("header"),
    headerName: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, "非法 HTTP 头名称"),
    secretRef: z.string().min(1).max(128).optional(),
    envKey: AggregatorCredentialEnvSchema.optional(),
    valuePrefix: z.string().max(64).optional(),
  }),
]);
export type AggregatorAuth = z.infer<typeof AggregatorAuthSchema>;

export const AggregatorSourceTypeSchema = z.enum(["ferry", "ark", "custom"]);
export type AggregatorSourceType = z.infer<typeof AggregatorSourceTypeSchema>;

export const AggregatorMatchSchema = z.enum(["exact", "prefix", "wildcard"]);
export type AggregatorMatch = z.infer<typeof AggregatorMatchSchema>;

export const AggregatorModelMappingSchema = z.object({
  // Prefix added to every model exposed by this target.
  prefix: z.string().max(128).optional(),
  // Upstream model id -> exposed model id. Prefix is applied after rename.
  renames: z.record(z.string().min(1).max(512), z.string().min(1).max(512)).optional(),
});
export type AggregatorModelMapping = z.infer<typeof AggregatorModelMappingSchema>;

export const AggregatorTargetModelSchema = z.object({
  // Upstream model id (Ark endpoint, Ferry model id, ...).
  endpoint: z.string().min(1).max(512),
  // Model name returned by the upstream API (Ark model name / Ferry display_name).
  modelName: z.string().min(1).max(512).optional(),
  // Human-readable display name; overrides modelName in the model catalog when set.
  displayName: z.string().min(1).max(512).optional(),
  contextWindow: z.number().int().positive().optional(),
  // Optional per-model limits; blank/absent means unlimited.
  tokensPerMinute: z.number().int().min(1).max(100_000_000).optional(),
  maxConcurrency: z.number().int().min(1).max(MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY).optional(),
  // Optional supported reasoning levels for this model.
  reasoningEfforts: z.array(z.string().min(1).max(64)).max(20).optional(),
  // Ordering in the aggregated /v1/models list; lower comes first, ties keep original order.
  // When unset, the model inherits its downstream source (target match) priority.
  priority: z
    .number()
    .int()
    .min(MODEL_AGGREGATOR_MODEL_PRIORITY_MIN)
    .max(MODEL_AGGREGATOR_MODEL_PRIORITY_MAX)
    .optional(),
});
export type AggregatorTargetModel = z.infer<typeof AggregatorTargetModelSchema>;

export const AggregatorTargetModelEntrySchema = z.union([
  z.string().min(1).max(512),
  AggregatorTargetModelSchema,
]);
export type AggregatorTargetModelEntry = z.infer<typeof AggregatorTargetModelEntrySchema>;

export const AggregatorTargetMatchSchema = z.object({
  enabled: z.boolean().default(true),
  match: AggregatorMatchSchema,
  pattern: z.string().min(1).max(512),
  priority: z.number().int().min(-100000).max(100000).optional(),
  modelOverride: z.string().min(1).max(256).optional(),
  quotaTpm: z.number().int().min(1).max(100_000_000).optional(),
  quotaMaxConcurrency: z
    .number()
    .int()
    .min(1)
    .max(MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY)
    .optional(),
});
export type AggregatorTargetMatch = z.infer<typeof AggregatorTargetMatchSchema>;

export const AggregatorTargetSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  // Model source kind. Controls wire API suffix mapping and whether models are manual.
  sourceType: AggregatorSourceTypeSchema.optional(),
  // Full shared base URL including base path. Ark uses the shared `/api` prefix
  // without `/v3`; wire API suffixes are resolved per protocol.
  baseUrl: z.string().min(1).max(2048),
  auth: AggregatorAuthSchema,
  // Legacy single downstream wire protocol. Kept for old configs and clients;
  // new configs write wireApis and mirror the first entry here.
  wireApi: z.enum(["responses", "chat_completions", "messages"]).optional(),
  // Downstream native wire API protocols supported by this target. The
  // aggregator passes matching inbound protocols through unchanged and converts
  // protocols outside this array to the first supported protocol. Missing values
  // in legacy configs fall back to the legacy wireApi (or responses when both
  // are absent).
  wireApis: z
    .array(z.enum(["responses", "chat_completions", "messages"]))
    .min(1)
    .max(3)
    .optional(),
  // Optional override for the downstream model list endpoint; defaults to `${baseUrl}/models`.
  modelsUrl: z
    .string()
    .min(1)
    .max(2048)
    .refine((value) => {
      try {
        const url = new URL(value);
        return url.protocol === "http:" || url.protocol === "https:";
      } catch {
        return false;
      }
    }, "模型列表地址需为 http/https URL")
    .optional(),
  // Static/manual models, merged with models fetched from modelsUrl (Ferry).
  // Ark sources use this manual list because the upstream has no model list API.
  models: z.array(AggregatorTargetModelEntrySchema).max(500).optional(),
  // Target-level route matching condition (replaces standalone route rules in the UI).
  match: AggregatorTargetMatchSchema.optional(),
  modelMapping: AggregatorModelMappingSchema.optional(),
  // Per-model TPM keyed by upstream model id. All exposed aliases of the same
  // upstream model share one token bucket automatically.
  modelQuotas: z
    .record(z.string().min(1).max(512), z.number().int().min(1).max(100_000_000))
    .optional(),
  // Per-model task concurrency keyed by upstream model id. All exposed aliases
  // of the same upstream model share one concurrency limit for this target.
  modelConcurrency: z
    .record(
      z.string().min(1).max(512),
      z.number().int().min(1).max(MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY),
    )
    .optional(),
});
export type AggregatorTarget = z.infer<typeof AggregatorTargetSchema>;

export const AggregatorRouteSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  enabled: z.boolean(),
  match: AggregatorMatchSchema,
  pattern: z.string().min(1).max(512),
  // Higher priority wins; ties keep list order.
  priority: z.number().int().min(-100000).max(100000),
  targetId: z.string().min(1).max(128),
  // Optional real upstream model id; when set only the JSON `model` field changes.
  modelOverride: z.string().min(1).max(256).optional(),
  // Optional fallback TPM for wildcard/prefix routes whose upstream model has no
  // target.modelQuotas entry; each upstream model still gets its own bucket.
  quotaTpm: z.number().int().min(1).max(100_000_000).optional(),
  // Optional fallback max concurrency for models without target.modelConcurrency.
  quotaMaxConcurrency: z
    .number()
    .int()
    .min(1)
    .max(MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY)
    .optional(),
  // Legacy standalone quota group reference; kept only for old configs.
  quotaGroupId: z.string().trim().min(1).max(128).optional(),
});
export type AggregatorRoute = z.infer<typeof AggregatorRouteSchema>;

export const AggregatorQuotaGroupSchema = z.object({
  id: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(128),
  // Tokens per minute for the shared Ark API key + endpoint.
  tpm: z.number().int().min(1).max(100_000_000),
});
export type AggregatorQuotaGroup = z.infer<typeof AggregatorQuotaGroupSchema>;

export const AggregatorConcurrencyTierSchema = z.object({
  /** Inclusive upper bound of per-minute token usage rate, in percent. */
  usageRatePercent: z.number().min(0).max(100),
  /** Model task concurrency granted while usage rate stays within this tier. */
  concurrency: z.number().int().min(1).max(MODEL_AGGREGATOR_MAX_MODEL_CONCURRENCY),
});
export type AggregatorConcurrencyTier = z.infer<typeof AggregatorConcurrencyTierSchema>;

export const AggregatorDynamicConcurrencySchema = z.object({
  enabled: z.boolean().default(false),
  /** How often the tier is recalculated from the previous window's p90 usage rate. */
  updateIntervalMs: z
    .number()
    .int()
    .min(1000)
    .max(MODEL_AGGREGATOR_MAX_QUOTA_WAIT_MS)
    .default(MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_UPDATE_INTERVAL_MS),
  /** Historical window used for the scheduled p90 calculation. */
  windowMs: z
    .number()
    .int()
    .min(1000)
    .max(MODEL_AGGREGATOR_MAX_QUOTA_WAIT_MS)
    .default(MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_WINDOW_MS),
  /** Percentile of per-minute usage rate samples used by the scheduled update. */
  percentile: z
    .number()
    .min(1)
    .max(100)
    .default(MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_PERCENTILE),
  /** Ascending usage-rate thresholds; higher tiers must not grant more concurrency. */
  tiers: z
    .array(AggregatorConcurrencyTierSchema)
    .min(1)
    .max(MODEL_AGGREGATOR_MAX_DYNAMIC_CONCURRENCY_TIERS)
    .default([...MODEL_AGGREGATOR_DEFAULT_DYNAMIC_CONCURRENCY_TIERS]),
});
export type AggregatorDynamicConcurrency = z.infer<typeof AggregatorDynamicConcurrencySchema>;

export const AggregatorQuotaSchema = z.object({
  enabled: z.boolean(),
  // Global switch for model task concurrency; has no effect unless a model
  // concurrency limit is configured on the target or route fallback.
  concurrencyEnabled: z.boolean().default(false),
  // Who owns the model concurrency token: aggregator enforces a request-level
  // lock; client (Paseo) acquires it per agent turn through the coordinator.
  concurrencyOwner: z.enum(["aggregator", "client"]).optional(),
  // Derive model task concurrency from per-minute token usage rate tiers.
  dynamicConcurrency: AggregatorDynamicConcurrencySchema.optional(),
  maxWaitMs: z
    .number()
    .int()
    .min(0)
    .max(MODEL_AGGREGATOR_MAX_QUOTA_WAIT_MS)
    .default(MODEL_AGGREGATOR_DEFAULT_QUOTA_MAX_WAIT_MS),
  safetyRatio: z.number().min(0.1).max(1).default(MODEL_AGGREGATOR_DEFAULT_QUOTA_SAFETY_RATIO),
  outputReserveTokens: z
    .number()
    .int()
    .min(0)
    .max(1_000_000)
    .default(MODEL_AGGREGATOR_DEFAULT_OUTPUT_RESERVE_TOKENS),
  // Legacy standalone groups; new configs attach TPM to target.modelQuotas.
  groups: z.array(AggregatorQuotaGroupSchema).max(MODEL_AGGREGATOR_MAX_QUOTA_GROUPS).default([]),
  // Client mode: call this shared coordinator base URL.
  coordinatorUrl: z.string().trim().min(1).max(2048).optional(),
  // Shared secret reference in the private secrets snapshot.
  coordinatorSecretRef: z.string().trim().min(1).max(128).optional(),
  // Host mode: serve the coordinator on a dedicated listener.
  coordinatorServeHost: z.string().trim().min(1).max(253).optional(),
  coordinatorServePort: z.number().int().min(1024).max(65535).optional(),
  // Fall back to a local in-process ledger when the remote coordinator is unreachable.
  coordinatorFallbackLocal: z.boolean().optional(),
});
export type AggregatorQuota = z.infer<typeof AggregatorQuotaSchema>;

export const AggregatorModeSchema = z.enum(["local", "remote"]);
export type AggregatorMode = z.infer<typeof AggregatorModeSchema>;

export const AggregatorRemoteConfigSchema = z.object({
  // Remote aggregator base URL (normalized from ip:port to http://ip:port).
  url: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .refine((value) => {
      try {
        const parsed = new URL(value);
        return (
          (parsed.protocol === "http:" || parsed.protocol === "https:") &&
          Boolean(parsed.hostname) &&
          !parsed.username &&
          !parsed.password
        );
      } catch {
        return false;
      }
    }, "远端模型聚合代理地址需为不含凭据的 http(s) 地址"),
});
export type AggregatorRemoteConfig = z.infer<typeof AggregatorRemoteConfigSchema>;

export const AggregatorConfigSchema = z.object({
  version: z.literal(1),
  name: z.string().min(1).max(128),
  // Missing mode in legacy configs means the local aggregator runs on this host.
  mode: AggregatorModeSchema.optional(),
  // Remote aggregator connection used when mode is "remote".
  remote: AggregatorRemoteConfigSchema.optional(),
  host: z.string().min(1).max(253),
  port: z.number().int().min(1024).max(65535),
  // Optional explicit Node executable; when absent the service resolves one.
  nodePath: z.string().max(4096).optional(),
  autostart: z.boolean(),
  // Used for requests that carry no model field (e.g. resource endpoints).
  defaultTargetId: z.string().max(128).optional(),
  maxBodyBytes: z.number().int().min(1024).max(MODEL_AGGREGATOR_MAX_BODY_BYTES).optional(),
  targets: z.array(AggregatorTargetSchema).max(MODEL_AGGREGATOR_MAX_TARGETS),
  routes: z.array(AggregatorRouteSchema).max(MODEL_AGGREGATOR_MAX_RULES),
  quota: AggregatorQuotaSchema.optional(),
});
export type AggregatorConfig = z.infer<typeof AggregatorConfigSchema>;

/** Public target view: credential material is replaced by a configured flag. */
export const AggregatorTargetStatusSchema = AggregatorTargetSchema.extend({
  secretConfigured: z.boolean(),
});
export type AggregatorTargetStatus = z.infer<typeof AggregatorTargetStatusSchema>;

export const AggregatorCheckSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  status: z.enum(["pass", "warn", "fail"]),
  message: z.string(),
});
export type AggregatorCheck = z.infer<typeof AggregatorCheckSchema>;

export const AggregatorRouteTestSchema = z.object({
  model: z.string(),
  matched: z.boolean(),
  routeId: z.string().optional(),
  routeName: z.string().optional(),
  match: AggregatorMatchSchema.optional(),
  pattern: z.string().optional(),
  targetId: z.string().optional(),
  targetName: z.string().optional(),
  finalUrl: z.string().optional(),
  finalUrls: z
    .array(
      z.object({
        protocol: z.enum(["responses", "chat_completions", "messages"]),
        url: z.string(),
      }),
    )
    .optional(),
  upstreamModel: z.string().optional(),
  modelChanged: z.boolean().optional(),
  error: z.string().optional(),
});
export type AggregatorRouteTest = z.infer<typeof AggregatorRouteTestSchema>;

export const AggregatorTargetTestSchema = z.object({
  targetId: z.string(),
  ok: z.boolean(),
  status: z.number().int().optional(),
  ms: z.number().optional(),
  error: z.string().optional(),
});
export type AggregatorTargetTest = z.infer<typeof AggregatorTargetTestSchema>;

export const AggregatorArkModelLookupSchema = z.object({
  endpoint: z.string().min(1).max(512),
  modelName: z.string().min(1).max(512),
});
export type AggregatorArkModelLookup = z.infer<typeof AggregatorArkModelLookupSchema>;

export const AggregatorCodexStatusSchema = z.object({
  configPath: z.string(),
  providerPresent: z.boolean(),
  isDefault: z.boolean(),
  profilePath: z.string().optional(),
  profilePresent: z.boolean(),
  backupPath: z.string().optional(),
});
export type AggregatorCodexStatus = z.infer<typeof AggregatorCodexStatusSchema>;

export const AGGREGATOR_AGENTS = ["codex", "claude", "traecli", "opencode"] as const;
export const AggregatorAgentSchema = z.enum(AGGREGATOR_AGENTS);
export type AggregatorAgent = z.infer<typeof AggregatorAgentSchema>;

export const AggregatorAgentProfileResultSchema = z.object({
  agent: AggregatorAgentSchema,
  mode: z.enum(["profile", "replace"]),
  configPath: z.string(),
  startCommandPath: z.string().optional(),
  backupPath: z.string().optional(),
  catalogPath: z.string().optional(),
  model: z.string().optional(),
});
export type AggregatorAgentProfileResult = z.infer<typeof AggregatorAgentProfileResultSchema>;

export const AggregatorModelEntrySchema = z
  .object({
    id: z.string().min(1),
    targetId: z.string().optional(),
    target_id: z.string().optional(),
    upstreamId: z.string().optional(),
    upstream_id: z.string().optional(),
    display_name: z.string().optional(),
    model_name: z.string().optional(),
    context_window: z.number().int().positive().optional(),
    priority: z.number().int().optional(),
    tokens_per_minute: z.number().int().positive().optional(),
    max_concurrency: z.number().int().positive().optional(),
    source_type: z.string().optional(),
    wire_apis: z.array(z.string()).optional(),
  })
  .passthrough();
export type AggregatorModelEntry = z.infer<typeof AggregatorModelEntrySchema>;

export const AggregatorModelConflictSchema = z.object({
  model: z.string().min(1),
  targetIds: z.array(z.string().min(1)).min(1),
});
export type AggregatorModelConflict = z.infer<typeof AggregatorModelConflictSchema>;

export const AggregatorApiImportSchema = z.object({
  targetCount: z.number().int().nonnegative(),
  routeCount: z.number().int().nonnegative(),
  modelCount: z.number().int().nonnegative(),
});
export type AggregatorApiImport = z.infer<typeof AggregatorApiImportSchema>;

export const AggregatorImportPreviewSchema = z.object({
  sourceDirectory: z.string(),
  targetCount: z.number().int().nonnegative(),
  routeCount: z.number().int().nonnegative(),
  config: AggregatorConfigSchema,
});
export type AggregatorImportPreview = z.infer<typeof AggregatorImportPreviewSchema>;

export const AggregatorConversionRuntimeSchema = z.object({
  paths: ModelGatewayInstallPathsSchema,
  interpreter: z.string().optional(),
  ready: z.boolean(),
  state: z.enum(["ready", "missing", "installing", "failed"]),
  error: z.string().optional(),
  installation: ModelGatewayInstallationSchema.optional(),
});
export type AggregatorConversionRuntime = z.infer<typeof AggregatorConversionRuntimeSchema>;

export const ModelAggregatorStatusSchema = z.object({
  supported: z.boolean(),
  platform: z.enum(["darwin", "linux", "other"]),
  directory: z.string(),
  installed: z.boolean(),
  running: z.boolean(),
  health: z.boolean().optional(),
  pid: z.number().int().optional(),
  port: z.number().int().optional(),
  host: z.string().optional(),
  autostart: z.boolean(),
  // Linux user services only start at boot when linger is enabled.
  linger: z.boolean().optional(),
  nodePath: z.string().optional(),
  restartRequired: z.boolean().optional(),
  config: AggregatorConfigSchema.optional(),
  mode: AggregatorModeSchema.optional(),
  /** Whether this host's aggregator access key is present. */
  accessKeyConfigured: z.boolean().optional(),
  /** Returned only for an explicit localKey request, never in regular status. */
  localKey: z.string().optional(),
  /** Whether the key used to call the remote aggregator is present. */
  remoteSecretConfigured: z.boolean().optional(),
  /** Returned only for an explicit remoteKey request, never in regular status. */
  remoteKey: z.string().optional(),
  quotaSecretConfigured: z.boolean().optional(),
  coordinationSecretConfigured: z.boolean().optional(),
  targets: z.array(AggregatorTargetStatusSchema).optional(),
  checks: z.array(AggregatorCheckSchema).optional(),
  logs: z.string().optional(),
  error: z.string().optional(),
  routeTest: AggregatorRouteTestSchema.optional(),
  targetTest: AggregatorTargetTestSchema.optional(),
  arkModelLookup: AggregatorArkModelLookupSchema.optional(),
  codex: AggregatorCodexStatusSchema.optional(),
  importPreview: AggregatorImportPreviewSchema.optional(),
  models: z.array(AggregatorModelEntrySchema).optional(),
  modelConflicts: z.array(AggregatorModelConflictSchema).optional(),
  agentProfile: AggregatorAgentProfileResultSchema.optional(),
  apiImport: AggregatorApiImportSchema.optional(),
  conversionRuntime: AggregatorConversionRuntimeSchema.optional(),
});
export type ModelAggregatorStatus = z.infer<typeof ModelAggregatorStatusSchema>;

export const ModelAggregatorActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status") }),
  z.object({ type: z.literal("localKey") }),
  z.object({ type: z.literal("remoteKey") }),
  z.object({
    type: z.literal("save"),
    config: AggregatorConfigSchema,
    // Write-only credential values keyed by secretRef; never echoed by status.
    secrets: z.record(z.string().max(128), z.string().max(65536)).optional(),
  }),
  z.object({
    type: z.literal("install"),
    config: AggregatorConfigSchema.optional(),
    secrets: z.record(z.string().max(128), z.string().max(65536)).optional(),
    nodePath: z.string().max(4096).optional(),
  }),
  z.object({ type: z.literal("start") }),
  z.object({ type: z.literal("stop") }),
  z.object({ type: z.literal("restart") }),
  z.object({ type: z.literal("logs"), lines: z.number().int().min(1).max(1000).optional() }),
  z.object({ type: z.literal("testRoute"), model: z.string().min(1).max(512) }),
  z.object({ type: z.literal("testTarget"), targetId: z.string().min(1).max(128) }),
  z.object({
    type: z.literal("resolveArkModelName"),
    endpoint: z.string().min(1).max(512),
    // Draft target fields; omitted values fall back to the saved target when targetId matches.
    targetId: z.string().min(1).max(128).optional(),
    baseUrl: z.string().min(1).max(2048).optional(),
    wireApi: z.enum(["responses", "chat_completions", "messages"]).optional(),
    wireApis: z
      .array(z.enum(["responses", "chat_completions", "messages"]))
      .min(1)
      .max(3)
      .optional(),
    auth: AggregatorAuthSchema.optional(),
    // Write-only credential from the draft form; never persisted or echoed.
    secret: z.string().max(65536).optional(),
  }),
  z.object({ type: z.literal("importExisting") }),
  z.object({
    type: z.literal("writeCodexProfile"),
    makeDefault: z.boolean().optional(),
    writeProfileFile: z.boolean().optional(),
    configPath: z.string().max(4096).optional(),
    model: z.string().min(1).max(512).optional(),
  }),
  z.object({
    type: z.literal("writeAgentProfile"),
    agent: AggregatorAgentSchema,
    mode: z.enum(["profile", "replace"]),
    configPath: z.string().max(4096).optional(),
    model: z.string().min(1).max(512).optional(),
    makeDefault: z.boolean().optional(),
  }),
  z.object({ type: z.literal("listModels") }),
  z.object({ type: z.literal("importApiProviders") }),
  z.object({ type: z.literal("uninstallService") }),
  z.object({
    type: z.literal("inspectConversionRuntime"),
    paths: ModelGatewayInstallPathsSchema.partial().optional(),
  }),
  z.object({
    type: z.literal("installConversionRuntime"),
    paths: ModelGatewayInstallPathsSchema.partial().optional(),
    confirmationId: z.string().min(1).max(128),
  }),
]);
export type ModelAggregatorAction = z.infer<typeof ModelAggregatorActionSchema>;

export const ModelAggregatorRequestSchema = z.object({
  type: z.literal("model_aggregator.manage.request"),
  requestId: z.string(),
  action: ModelAggregatorActionSchema,
});
export const ModelAggregatorResponseSchema = z.object({
  type: z.literal("model_aggregator.manage.response"),
  payload: z.object({
    requestId: z.string(),
    result: ModelAggregatorStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});
export type ModelAggregatorRequest = z.infer<typeof ModelAggregatorRequestSchema>;
export type ModelAggregatorResponse = z.infer<typeof ModelAggregatorResponseSchema>;
