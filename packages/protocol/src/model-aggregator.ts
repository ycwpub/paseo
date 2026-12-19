import { z } from "zod";

/**
 * Built-in transparent model aggregator.
 *
 * Unlike the LiteLLM model gateway this module is a protocol-preserving HTTP
 * reverse proxy. The runtime is an independent Node process installed into a
 * private directory and managed through the OS service manager, so it keeps
 * working after Paseo is quit or uninstalled.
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

export const AggregatorAuthSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }),
  z.object({
    type: z.literal("bearer"),
    // Reference into the private secrets snapshot; never the secret itself.
    secretRef: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal("header"),
    headerName: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, "非法 HTTP 头名称"),
    secretRef: z.string().min(1).max(128),
    valuePrefix: z.string().max(64).optional(),
  }),
]);
export type AggregatorAuth = z.infer<typeof AggregatorAuthSchema>;

export const AggregatorTargetSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  // Full base URL including any base path, e.g. http://127.0.0.1:8790/v1.
  baseUrl: z.string().min(1).max(2048),
  auth: AggregatorAuthSchema,
});
export type AggregatorTarget = z.infer<typeof AggregatorTargetSchema>;

export const AggregatorMatchSchema = z.enum(["exact", "prefix", "wildcard"]);
export type AggregatorMatch = z.infer<typeof AggregatorMatchSchema>;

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
  // Optional token quota group; only applied when quota.enabled is true.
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

export const AggregatorQuotaSchema = z.object({
  enabled: z.boolean(),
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
  groups: z.array(AggregatorQuotaGroupSchema).max(MODEL_AGGREGATOR_MAX_QUOTA_GROUPS),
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

export const AggregatorConfigSchema = z.object({
  version: z.literal(1),
  name: z.string().min(1).max(128),
  // First release binds loopback only.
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

export const AggregatorCodexStatusSchema = z.object({
  configPath: z.string(),
  providerPresent: z.boolean(),
  isDefault: z.boolean(),
  profilePath: z.string().optional(),
  profilePresent: z.boolean(),
  backupPath: z.string().optional(),
});
export type AggregatorCodexStatus = z.infer<typeof AggregatorCodexStatusSchema>;

export const AggregatorImportPreviewSchema = z.object({
  sourceDirectory: z.string(),
  targetCount: z.number().int().nonnegative(),
  routeCount: z.number().int().nonnegative(),
  config: AggregatorConfigSchema,
});
export type AggregatorImportPreview = z.infer<typeof AggregatorImportPreviewSchema>;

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
  quotaSecretConfigured: z.boolean().optional(),
  targets: z.array(AggregatorTargetStatusSchema).optional(),
  checks: z.array(AggregatorCheckSchema).optional(),
  logs: z.string().optional(),
  error: z.string().optional(),
  routeTest: AggregatorRouteTestSchema.optional(),
  targetTest: AggregatorTargetTestSchema.optional(),
  codex: AggregatorCodexStatusSchema.optional(),
  importPreview: AggregatorImportPreviewSchema.optional(),
});
export type ModelAggregatorStatus = z.infer<typeof ModelAggregatorStatusSchema>;

export const ModelAggregatorActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status") }),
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
  z.object({ type: z.literal("importExisting") }),
  z.object({
    type: z.literal("writeCodexProfile"),
    makeDefault: z.boolean().optional(),
    writeProfileFile: z.boolean().optional(),
  }),
  z.object({ type: z.literal("uninstallService") }),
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
