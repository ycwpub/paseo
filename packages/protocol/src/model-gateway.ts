import { z } from "zod";

const MODEL_GATEWAY_AGENTS = ["claude", "codex", "traecli", "opencode"] as const;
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
    type: z.literal("install"),
    port: z.number().int().min(1024).max(65535),
    // COMPAT(modelGatewayRouting): old clients may still request adapter registrations here.
    providerIds: z.array(z.string().min(1)).max(100).optional(),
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
  directory: z.string(),
  profilePath: z.string().optional(),
  profilePaths: z.array(z.string()).optional(),
  logs: z.string().optional(),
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
