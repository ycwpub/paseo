import { z } from "zod";

export const ARK_AGENTS = ["codex", "claude", "traecli", "opencode"] as const;
export const ARK_PROVIDER_TYPES = ["ark"] as const;
export const ARK_DEFAULT_PROVIDER_TYPE = "ark";
export const ARK_WIRE_APIS = ["responses", "chat_completions", "messages"] as const;
export const ARK_DEFAULT_BASE_URL = "https://ark-cn-beijing.bytedance.net/api";
export const ARK_DEFAULT_WIRE_API = "responses";
export const ARK_DEFAULT_ADD_TERMINAL = false;
export const ARK_DEFAULT_OVERLOAD_AUTO_CONTINUE_SECONDS = 60;
export const ARK_OVERLOAD_AUTO_CONTINUE_SECONDS_MAX = 3600;
export const ARK_MODEL_TOKENS_PER_MINUTE_MAX = 100_000_000;
export const ARK_MODEL_MAX_CONCURRENCY_MAX = 10_000;

export const ArkAgentSchema = z.enum(ARK_AGENTS);
export const ArkProviderTypeSchema = z.enum(ARK_PROVIDER_TYPES);
export type ArkProviderType = z.infer<typeof ArkProviderTypeSchema>;
export const WireApiSchema = z.enum(ARK_WIRE_APIS);
export const ArkConnectionIdSchema = z
  .string()
  .regex(/^ark-[a-z0-9-]+$/)
  .refine((id) => id.trim() === id);
export const ArkCredentialEnvVarSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
  .refine((name) => name.trim() === name);
export const ArkBaseUrlSchema = z.string().refine((value) => {
  if (/\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !!url.hostname &&
      !url.username &&
      !url.password &&
      !value.includes("?") &&
      !value.includes("#") &&
      !/\/(?:responses|chat\/completions|messages)\/*$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}, "Expected an HTTP(S) base URL without credentials, query, fragment or complete request path");

export const ArkModelMetadataSchema = z.object({
  model: z.string().min(1).optional(),
  contextWindow: z.number().int().positive().optional(),
  source: z.enum(["local", "manual", "response"]).optional(),
  inputModalities: z.array(z.enum(["text", "image", "audio", "video"])).optional(),
  reasoningEfforts: z.array(z.string().min(1)).optional(),
});

export const ArkModelIdSchema = z.string().min(1).regex(/^\S+$/);
const ArkAgentBindingsSchema = z
  .array(ArkAgentSchema)
  .refine((agents) => new Set(agents).size === agents.length, "Agents must be unique");

// Record keys are stable local IDs; endpoint is the case-sensitive upstream model ID.
export const ArkProxySchema = z.object({
  mode: z.enum(["direct", "local", "external"]),
  base_url: ArkBaseUrlSchema.optional(),
  api_key: ArkCredentialEnvVarSchema.optional(),
  models: z.record(z.string(), z.string().min(1)).optional(),
});
export const ArkAgentSettingsSchema = z.object({
  addTerminal: z.boolean().optional(),
  proxy: ArkProxySchema.optional(),
});
export const ArkModelSchema = z.object({
  endpoint: z.string().min(1).regex(/^\S+$/),
  name: z.string().min(1).optional(),
  metadata: ArkModelMetadataSchema.optional(),
  contextWindow: z.number().int().positive().optional(),
  // Optional per-model rate limits; blank/absent means unlimited.
  tokensPerMinute: z.number().int().min(1).max(ARK_MODEL_TOKENS_PER_MINUTE_MAX).optional(),
  maxConcurrency: z.number().int().min(1).max(ARK_MODEL_MAX_CONCURRENCY_MAX).optional(),
  agents: ArkAgentBindingsSchema.optional(),
  // COMPAT(modelAgentSettings): absent bindings inherit legacy provider settings.
  agentSettings: z.partialRecord(ArkAgentSchema, ArkAgentSettingsSchema).optional(),
});

export const ArkLegacyModelReferenceSchema = z.object({
  connectionId: ArkConnectionIdSchema,
  providerId: z.string().min(1).optional(),
  agent: ArkAgentSchema.optional(),
  modelId: ArkModelIdSchema,
  targetModelId: ArkModelIdSchema,
  // Historical omitted-model selection for this connection/provider alias.
  isDefault: z.boolean().optional(),
});

export const ArkLegacyAliasesSchema = z.object({
  connectionIds: z.array(ArkConnectionIdSchema).optional(),
  providerIds: z.array(z.string().min(1)).optional(),
  modelRefs: z.array(ArkLegacyModelReferenceSchema).optional(),
});

export const ArkConnectionInputSchema = z.object({
  id: ArkConnectionIdSchema.optional(),
  /** 内置 API 提供方类型；旧连接缺省归为方舟。 */
  providerType: ArkProviderTypeSchema.default(ARK_DEFAULT_PROVIDER_TYPE),
  // Default-model projection for legacy consumers; empty providers project an empty string.
  endpoint: z.string().regex(/^\S*$/).default(""),
  // This is a reference, never the credential value.
  api_key: ArkCredentialEnvVarSchema,
  base_url: ArkBaseUrlSchema.default(ARK_DEFAULT_BASE_URL),
  wire_api: WireApiSchema.default(ARK_DEFAULT_WIRE_API),
  agents: ArkAgentBindingsSchema,
  name: z.string().min(1).optional(),
  contextWindow: z.number().int().positive().optional(),
  addTerminal: z.boolean().default(ARK_DEFAULT_ADD_TERMINAL),
  metadata: ArkModelMetadataSchema.optional(),
  providerName: z.string().min(1).optional(),
  models: z.record(ArkModelIdSchema, ArkModelSchema).optional(),
  defaultModelId: ArkModelIdSchema.optional(),
  legacyAliases: ArkLegacyAliasesSchema.optional(),
  // COMPAT(arkOverloadAutoContinue): optional; runtime default is 60 seconds when omitted.
  overloadAutoContinueSeconds: z
    .number()
    .int()
    .min(1)
    .max(ARK_OVERLOAD_AUTO_CONTINUE_SECONDS_MAX)
    .optional(),
  // COMPAT(modelGateway): optional for existing hosts and stored connections.
  proxy: z
    .object({
      mode: z.enum(["direct", "local", "external"]),
      base_url: ArkBaseUrlSchema.optional(),
      api_key: ArkCredentialEnvVarSchema.optional(),
      models: z.record(z.string(), z.string().min(1)).optional(),
    })
    .optional(),
});

export const ArkConnectionSchema = ArkConnectionInputSchema.extend({ id: ArkConnectionIdSchema });
export const ArkConnectionsSchema = z
  .record(ArkConnectionIdSchema, ArkConnectionSchema)
  .superRefine((connections, ctx) => {
    for (const [id, connection] of Object.entries(connections)) {
      if (id !== connection.id) {
        ctx.addIssue({
          code: "custom",
          path: [id, "id"],
          message: "Connection id must match its record key",
        });
      }
    }
  });
// Zod partial() preserves inner defaults; a merge patch must not reset omitted fields.
export const ArkConnectionsPatchSchema = z
  .record(
    ArkConnectionIdSchema,
    ArkConnectionSchema.partial().extend({
      providerType: ArkProviderTypeSchema.optional(),
      endpoint: z.string().regex(/^\S*$/).optional(),
      base_url: ArkBaseUrlSchema.optional(),
      wire_api: WireApiSchema.optional(),
      addTerminal: z.boolean().optional(),
    }),
  )
  .superRefine((connections, ctx) => {
    for (const [id, connection] of Object.entries(connections)) {
      if (connection.id !== undefined && id !== connection.id) {
        ctx.addIssue({
          code: "custom",
          path: [id, "id"],
          message: "Connection id must match its record key",
        });
      }
    }
  });

export const ArkConnectionOperationSchema = z
  .object({
    action: z.enum([
      "check",
      "test",
      "save",
      "remove",
      "remove-agent",
      "rename-provider",
      "rename-model",
      "profile",
    ]),
    // COMPAT(modelAgentSettings): scoped verification does not probe sibling bindings.
    target: z.enum(["provider", "model", "agent"]).optional(),
    connection: ArkConnectionInputSchema.optional(),
    expectedConnection: ArkConnectionSchema.optional(),
    connectionId: ArkConnectionIdSchema.optional(),
    modelId: ArkModelIdSchema.optional(),
    name: z.string().min(1).optional(),
    scope: z.enum(["paseo", "agent"]).optional(),
    agent: ArkAgentSchema.optional(),
    // COMPAT(modelGatewayRouting): per-model launcher generation is capability gated.
    makeDefault: z.boolean().optional(),
  })
  .superRefine((operation, ctx) => {
    if (["remove-agent", "profile"].includes(operation.action) || operation.target === "agent") {
      if (!operation.agent || !operation.modelId)
        ctx.addIssue({
          code: "custom",
          path: ["agent"],
          message: "Agent operation requires agent and modelId",
        });
    }
    if (operation.scope === "agent" && !operation.agent) {
      ctx.addIssue({ code: "custom", path: ["agent"], message: "Agent scope requires an agent" });
    }
    if (operation.action === "rename-provider" || operation.action === "rename-model") {
      if (!operation.connectionId)
        ctx.addIssue({
          code: "custom",
          path: ["connectionId"],
          message: "Rename requires a connectionId",
        });
      if (!operation.name)
        ctx.addIssue({ code: "custom", path: ["name"], message: "Rename requires a name" });
      if (operation.action === "rename-model" && !operation.modelId)
        ctx.addIssue({
          code: "custom",
          path: ["modelId"],
          message: "Rename model requires a modelId",
        });
    } else if (operation.action === "remove" || operation.action === "remove-agent") {
      if (!operation.connectionId)
        ctx.addIssue({
          code: "custom",
          path: ["connectionId"],
          message: "Remove requires a connectionId",
        });
    } else if (operation.action === "save") {
      if (!operation.connection)
        ctx.addIssue({
          code: "custom",
          path: ["connection"],
          message: "Save requires a connection",
        });
    } else if (!operation.connection && !operation.connectionId) {
      ctx.addIssue({
        code: "custom",
        path: ["connection"],
        message: "Check/test requires a connection or connectionId",
      });
    }
  });

export const ArkCredentialDiagnosticSchema = z.object({
  envVar: ArkCredentialEnvVarSchema,
  status: z.enum(["available", "missing", "empty", "error"]),
  message: z.string().optional(),
});

export const ArkAgentDiagnosticSchema = z.object({
  agent: ArkAgentSchema,
  status: z.enum(["available", "missing", "unsupported", "error"]),
  providerId: z.string().min(1).optional(),
  configPath: z.string().min(1).optional(),
  message: z.string().optional(),
});

export const ArkConnectionDiagnosticSchema = z.object({
  credential: ArkCredentialDiagnosticSchema,
  agents: z.array(ArkAgentDiagnosticSchema),
  model: ArkModelMetadataSchema.optional(),
  warnings: z.array(z.string()),
  verified: z.boolean(),
});

export const ArkConnectionCleanupSchema = z.object({
  scope: z.enum(["paseo", "agent"]).optional(),
  agent: ArkAgentSchema.optional(),
  removedProviderIds: z.array(z.string().min(1)).optional(),
  removedModelIds: z.array(ArkModelIdSchema).optional(),
  removedTerminalIds: z.array(z.string().min(1)).optional(),
  warnings: z.array(z.string()).optional(),
});

export const ArkConnectionResultSchema = z.object({
  connections: ArkConnectionsSchema,
  diagnostic: ArkConnectionDiagnosticSchema.optional(),
  providerIds: z.array(z.string().min(1)),
  saved: z.boolean(),
  reused: z.boolean().optional(),
  connectionId: ArkConnectionIdSchema.optional(),
  cleanup: ArkConnectionCleanupSchema.optional(),
  // COMP(modelGatewayRouting): older clients ignore standalone launcher results.
  profilePath: z.string().optional(),
});

export const ArkConnectionRequestSchema = z.object({
  type: z.literal("ark_connection_request"),
  requestId: z.string(),
  operation: ArkConnectionOperationSchema,
});

export const ArkConnectionResponseSchema = z.object({
  type: z.literal("ark_connection_response"),
  payload: z.object({
    requestId: z.string(),
    result: ArkConnectionResultSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export type ArkAgent = z.infer<typeof ArkAgentSchema>;
export type WireApi = z.infer<typeof WireApiSchema>;
export type ArkModelMetadata = z.infer<typeof ArkModelMetadataSchema>;
export type ArkModel = z.infer<typeof ArkModelSchema>;
export type ArkLegacyModelReference = z.infer<typeof ArkLegacyModelReferenceSchema>;
export type ArkLegacyAliases = z.infer<typeof ArkLegacyAliasesSchema>;
export type ArkConnectionInput = z.input<typeof ArkConnectionInputSchema>;
export type ArkConnection = z.infer<typeof ArkConnectionSchema>;
export type ArkConnectionOperation = z.input<typeof ArkConnectionOperationSchema>;
export type ArkCredentialDiagnostic = z.infer<typeof ArkCredentialDiagnosticSchema>;
export type ArkAgentDiagnostic = z.infer<typeof ArkAgentDiagnosticSchema>;
export type ArkConnectionDiagnostic = z.infer<typeof ArkConnectionDiagnosticSchema>;
export type ArkConnectionResult = z.infer<typeof ArkConnectionResultSchema>;
export type ArkConnectionCleanup = z.infer<typeof ArkConnectionCleanupSchema>;
export type ArkConnectionRequest = z.infer<typeof ArkConnectionRequestSchema>;
export type ArkConnectionResponse = z.infer<typeof ArkConnectionResponseSchema>;
