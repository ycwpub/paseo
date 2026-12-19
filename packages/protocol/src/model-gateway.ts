import { z } from "zod";

const MODEL_GATEWAY_AGENTS = ["claude", "codex", "traecli", "opencode"] as const;
export const ModelGatewayInstallPathsSchema = z.object({
  python: z.string().min(1).max(4096),
  venv: z.string().min(1).max(4096),
  litellm: z.string().min(1).max(4096),
});
export const ModelGatewayInstallPipSchema = z.object({
  operation: z.enum(["reuse", "create", "bootstrap", "unavailable"]),
  version: z.string().optional(),
  error: z.string().optional(),
});
export const ModelGatewayInstallationSchema = z.object({
  paths: ModelGatewayInstallPathsSchema,
  pythonVersion: z.string().optional(),
  items: z.array(
    z.object({
      component: z.enum(["python", "venv", "litellm", "installer"]),
      operation: z.enum(["reuse", "download", "create", "install", "upgrade"]),
      path: z.string(),
      version: z.string().optional(),
      error: z.string().optional(),
    }),
  ),
  // COMPAT(modelGatewayDiagnostics): older hosts omit pip readiness and repair planning.
  pip: ModelGatewayInstallPipSchema.optional(),
  canInstall: z.boolean(),
  confirmationId: z.string().optional(),
});
const profileActionSchema = z.object({
  type: z.literal("profile"),
  providerId: z.string().min(1),
  agent: z.enum(MODEL_GATEWAY_AGENTS).optional(),
  agents: z.array(z.enum(MODEL_GATEWAY_AGENTS)).min(1).max(4).optional(),
  makeDefault: z.boolean().optional(),
});
export const ModelGatewayActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status") }),
  z.object({
    type: z.literal("inspect"),
    port: z.number().int().min(1024).max(65535),
    paths: ModelGatewayInstallPathsSchema.partial().optional(),
  }),
  z.object({
    type: z.literal("install"),
    port: z.number().int().min(1024).max(65535),
    // COMPAT(modelGatewayRouting): old clients may still request adapter registrations here.
    providerIds: z.array(z.string().min(1)).max(100).optional(),
    paths: ModelGatewayInstallPathsSchema.partial().optional(),
    confirmationId: z.string().min(1).max(128).optional(),
  }),
  z.object({
    type: z.literal("diagnose"),
    port: z.number().int().min(1024).max(65535),
    paths: ModelGatewayInstallPathsSchema.partial().optional(),
  }),
  z.object({ type: z.enum(["start", "stop", "restart", "logs", "test"]) }),
  profileActionSchema,
]);
export const ModelGatewayModelSchema = z.object({
  alias: z.string().min(1),
  model: z.string().min(1),
  baseUrl: z.string().min(1),
  wireApi: z.enum(["responses", "messages", "chat_completions"]),
});
export const ModelGatewayFailureStageSchema = z.enum([
  "python",
  "venv",
  "pip",
  "litellm",
  "configuration",
  "unit",
  "start",
  "health",
  "rollback",
]);
export const ModelGatewayDiagnosticCheckSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  status: z.enum(["pass", "warn", "fail"]),
  message: z.string(),
});
export const ModelGatewayStatusSchema = z.object({
  stage: z.enum(["absent", "python", "litellm", "configuration", "autostart", "ready", "failed"]),
  port: z.number().int().optional(),
  providerIds: z.array(z.string()),
  // COMPAT(modelGatewayRouting): old statuses omit generic route counts.
  routeCount: z.number().int().nonnegative().optional(),
  // COMPAT(modelGatewayModels): old hosts omit public model details and read errors.
  models: z.array(ModelGatewayModelSchema).optional(),
  modelsError: z.string().optional(),
  running: z.boolean(),
  supported: z.boolean(),
  error: z.string().optional(),
  // COMPAT(modelGatewayDiagnostics): older hosts omit failure stage, diagnostics and health checks.
  errorStage: ModelGatewayFailureStageSchema.optional(),
  diagnostics: z.string().optional(),
  failureSnapshot: z.string().optional(),
  checks: z.array(ModelGatewayDiagnosticCheckSchema).optional(),
  directory: z.string(),
  // COMPAT(modelGatewayStatusPaths): older hosts omit effective installation paths.
  paths: ModelGatewayInstallPathsSchema.optional(),
  profilePath: z.string().optional(),
  profilePaths: z.array(z.string()).optional(),
  logs: z.string().optional(),
  // COMPAT(modelGatewayInstallPaths): older hosts omit installation inspection.
  installation: ModelGatewayInstallationSchema.optional(),
});
export const ModelGatewayRequestSchema = z.object({
  type: z.literal("model_gateway.manage.request"),
  requestId: z.string(),
  action: ModelGatewayActionSchema,
});
export const ModelGatewayResponseSchema = z.object({
  type: z.literal("model_gateway.manage.response"),
  payload: z.object({
    requestId: z.string(),
    result: ModelGatewayStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});
export type ModelGatewayAction = z.infer<typeof ModelGatewayActionSchema>;
export type ModelGatewayModel = z.infer<typeof ModelGatewayModelSchema>;
export type ModelGatewayStatus = z.infer<typeof ModelGatewayStatusSchema>;
export type ModelGatewayInstallPaths = z.infer<typeof ModelGatewayInstallPathsSchema>;
export type ModelGatewayInstallation = z.infer<typeof ModelGatewayInstallationSchema>;
export type ModelGatewayInstallPip = z.infer<typeof ModelGatewayInstallPipSchema>;
export type ModelGatewayFailureStage = z.infer<typeof ModelGatewayFailureStageSchema>;
export type ModelGatewayDiagnosticCheck = z.infer<typeof ModelGatewayDiagnosticCheckSchema>;
