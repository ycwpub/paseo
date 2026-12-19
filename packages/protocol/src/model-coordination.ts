import { z } from "zod";

/**
 * Standalone Paseo model coordination service.
 *
 * It centralizes per-model TPM token buckets and per-model concurrency locks so
 * multiple agents and hosts can share the same Ark model quotas.
 */
export const MODEL_COORDINATION_DEFAULT_PORT = 8792;
export const MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS = 24 * 60 * 60 * 1000;
export const MODEL_COORDINATION_MAX_TPM_WAIT_MS = 7 * 24 * 60 * 60 * 1000;
export const MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS = 24 * 60 * 60 * 1000;
export const MODEL_COORDINATION_MAX_LOCK_WAIT_MS = 7 * 24 * 60 * 60 * 1000;
export const MODEL_COORDINATION_SECRET_KEY = "model-coordination";

export const MODEL_COORDINATION_HEALTH_PATH = "/healthz";
export const MODEL_COORDINATION_QUOTA_ACQUIRE_PATH = "/__paseo/quota/acquire";
export const MODEL_COORDINATION_QUOTA_SETTLE_PATH = "/__paseo/quota/settle";
export const MODEL_COORDINATION_QUOTA_RELEASE_PATH = "/__paseo/quota/release";
export const MODEL_COORDINATION_QUOTA_HEALTH_PATH = "/__paseo/quota/health";
export const MODEL_COORDINATION_LOCK_ACQUIRE_PATH = "/__paseo/locks/acquire";
export const MODEL_COORDINATION_LOCK_RENEW_PATH = "/__paseo/locks/renew";
export const MODEL_COORDINATION_LOCK_RELEASE_PATH = "/__paseo/locks/release";
export const MODEL_COORDINATION_LOCK_HEALTH_PATH = "/__paseo/locks/health";

const HostSchema = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[A-Za-z0-9.\-:[\]]+$/u, "监听地址格式无效");

function CoordinatorUrlSchema() {
  return z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .refine((value) => {
      if (/\s/.test(value)) return false;
      try {
        const url = new URL(value);
        return (
          (url.protocol === "http:" || url.protocol === "https:") &&
          Boolean(url.hostname) &&
          !url.username &&
          !url.password
        );
      } catch {
        return false;
      }
    }, "协调服务地址必须为不含凭据的 http(s) URL");
}

export const ModelCoordinationConfigSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean().default(true),
  host: HostSchema.default("127.0.0.1"),
  port: z.number().int().min(1024).max(65535).default(MODEL_COORDINATION_DEFAULT_PORT),
  nodePath: z.string().max(4096).optional(),
  autostart: z.boolean().default(true),
  /** Optional URL used by this client; blank means the service's own host:port. */
  coordinatorUrl: CoordinatorUrlSchema().optional(),
  /** Fall back to an in-process limiter when the remote coordinator is unreachable. */
  fallbackLocal: z.boolean().default(true),
  /** Default maximum wait for a TPM token; 0 means fail immediately. */
  tpmWaitMs: z
    .number()
    .int()
    .min(0)
    .max(MODEL_COORDINATION_MAX_TPM_WAIT_MS)
    .default(MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS),
  /** Default maximum wait for a model concurrency lease; 0 means wait until released. */
  lockWaitMs: z
    .number()
    .int()
    .min(0)
    .max(MODEL_COORDINATION_MAX_LOCK_WAIT_MS)
    .default(MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS),
});
export type ModelCoordinationConfig = z.infer<typeof ModelCoordinationConfigSchema>;

export const ModelCoordinationCheckSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  status: z.enum(["pass", "warn", "fail"]),
  message: z.string(),
});
export type ModelCoordinationCheck = z.infer<typeof ModelCoordinationCheckSchema>;

export const ModelCoordinationStatusSchema = z.object({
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
  linger: z.boolean().optional(),
  nodePath: z.string().optional(),
  config: ModelCoordinationConfigSchema.optional(),
  secretConfigured: z.boolean(),
  checks: z.array(ModelCoordinationCheckSchema).optional(),
  logs: z.string().optional(),
  error: z.string().optional(),
});
export type ModelCoordinationStatus = z.infer<typeof ModelCoordinationStatusSchema>;

export const ModelCoordinationActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status") }),
  z.object({
    type: z.literal("save"),
    config: ModelCoordinationConfigSchema,
    secret: z.string().max(65536).optional(),
  }),
  z.object({
    type: z.literal("install"),
    config: ModelCoordinationConfigSchema.optional(),
    secret: z.string().max(65536).optional(),
    nodePath: z.string().max(4096).optional(),
  }),
  z.object({ type: z.literal("start") }),
  z.object({ type: z.literal("stop") }),
  z.object({ type: z.literal("restart") }),
  z.object({ type: z.literal("logs"), lines: z.number().int().min(1).max(1000).optional() }),
  z.object({ type: z.literal("uninstallService") }),
]);
export type ModelCoordinationAction = z.infer<typeof ModelCoordinationActionSchema>;

export const ModelCoordinationRequestSchema = z.object({
  type: z.literal("model_coordination.manage.request"),
  requestId: z.string(),
  action: ModelCoordinationActionSchema,
});
export const ModelCoordinationResponseSchema = z.object({
  type: z.literal("model_coordination.manage.response"),
  payload: z.object({
    requestId: z.string(),
    result: ModelCoordinationStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});
export type ModelCoordinationRequest = z.infer<typeof ModelCoordinationRequestSchema>;
export type ModelCoordinationResponse = z.infer<typeof ModelCoordinationResponseSchema>;

/** Injected per-model TPM rule consumed by the transparent aggregator runtime. */
export const AggregatorModelLimitSchema = z.object({
  key: z.string().min(1).max(256),
  models: z.array(z.string().min(1).max(512)).min(1),
  tokensPerMinute: z.number().int().min(1).max(100_000_000),
  maxWaitMs: z.number().int().min(0).optional(),
});
export type AggregatorModelLimit = z.infer<typeof AggregatorModelLimitSchema>;

export const AggregatorCoordinationSnapshotSchema = z.object({
  url: z.string().min(1).optional(),
  secret: z.string().optional(),
  fallbackLocal: z.boolean(),
  tpmWaitMs: z.number().int().min(0),
});
export type AggregatorCoordinationSnapshot = z.infer<typeof AggregatorCoordinationSnapshotSchema>;

export const ModelCoordinationQuotaAcquireSchema = z.object({
  groupId: z.string().min(1).max(256),
  limitTokens: z.number().int().positive().max(100_000_000),
  tokens: z.number().int().positive().max(100_000_000),
  timeoutMs: z.number().int().min(0).max(300_000),
});
export type ModelCoordinationQuotaAcquire = z.infer<typeof ModelCoordinationQuotaAcquireSchema>;

export const ModelCoordinationLockAcquireSchema = z.object({
  key: z.string().min(1).max(256),
  limit: z.number().int().positive().max(10_000),
  ttlMs: z
    .number()
    .int()
    .min(1000)
    .max(24 * 60 * 60 * 1000),
  timeoutMs: z.number().int().min(0).max(300_000).optional(),
});
export type ModelCoordinationLockAcquire = z.infer<typeof ModelCoordinationLockAcquireSchema>;
