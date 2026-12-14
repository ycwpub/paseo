import { z } from "zod";

export const ARK_AGENTS = ["codex", "claude", "traecli", "opencode"] as const;
export const ARK_WIRE_APIS = ["responses", "chat_completions", "messages"] as const;
export const ARK_DEFAULT_BASE_URL = "https://ark-cn-beijing.bytedance.net/api/v3";
export const ARK_DEFAULT_WIRE_API = "responses";
export const ARK_DEFAULT_ADD_TERMINAL = false;

export const ArkAgentSchema = z.enum(ARK_AGENTS);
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

export const ArkModelMetadataSchema = z.strictObject({
  model: z.string().min(1).optional(),
  contextWindow: z.number().int().positive().optional(),
  source: z.enum(["local", "manual", "response"]).optional(),
  inputModalities: z.array(z.enum(["text", "image", "audio", "video"])).optional(),
  reasoningEfforts: z.array(z.string().min(1)).optional(),
});

export const ArkConnectionInputSchema = z.strictObject({
  id: ArkConnectionIdSchema.optional(),
  endpoint: z
    .string()
    .regex(/^ep-[A-Za-z0-9][A-Za-z0-9-]*$/)
    .refine((endpoint) => endpoint.trim() === endpoint),
  // This is a reference, never the credential value.
  api_key: ArkCredentialEnvVarSchema,
  base_url: ArkBaseUrlSchema.default(ARK_DEFAULT_BASE_URL),
  wire_api: WireApiSchema.default(ARK_DEFAULT_WIRE_API),
  agents: z
    .array(ArkAgentSchema)
    .min(1)
    .refine((agents) => new Set(agents).size === agents.length, "Agents must be unique"),
  name: z.string().min(1).optional(),
  contextWindow: z.number().int().positive().optional(),
  addTerminal: z.boolean().default(ARK_DEFAULT_ADD_TERMINAL),
  metadata: ArkModelMetadataSchema.optional(),
});

export const ArkConnectionSchema = ArkConnectionInputSchema.extend({ id: ArkConnectionIdSchema });
// AOT omits record superRefine checks; transform validation retains the identity invariant on wire reads.
export const ArkConnectionsSchema = z
  .record(ArkConnectionIdSchema, ArkConnectionSchema)
  .transform((connections, ctx) => {
    for (const [id, connection] of Object.entries(connections)) {
      if (id !== connection.id) {
        ctx.addIssue({
          code: "custom",
          path: [id, "id"],
          message: "Connection id must match its record key",
        });
      }
    }
    return connections;
  });
// Zod partial() preserves inner defaults; a merge patch must not reset omitted fields.
export const ArkConnectionsPatchSchema = z
  .record(
    ArkConnectionIdSchema,
    ArkConnectionSchema.partial().extend({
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
  .strictObject({
    action: z.enum(["check", "test", "save", "remove"]),
    connection: ArkConnectionInputSchema.optional(),
    connectionId: ArkConnectionIdSchema.optional(),
  })
  .superRefine((operation, ctx) => {
    if (operation.action === "remove") {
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

export const ArkCredentialDiagnosticSchema = z.strictObject({
  envVar: ArkCredentialEnvVarSchema,
  status: z.enum(["available", "missing", "empty", "error"]),
  message: z.string().optional(),
});

export const ArkAgentDiagnosticSchema = z.strictObject({
  agent: ArkAgentSchema,
  status: z.enum(["available", "missing", "unsupported", "error"]),
  providerId: z.string().min(1).optional(),
  configPath: z.string().min(1).optional(),
  message: z.string().optional(),
});

export const ArkConnectionDiagnosticSchema = z.strictObject({
  credential: ArkCredentialDiagnosticSchema,
  agents: z.array(ArkAgentDiagnosticSchema),
  model: ArkModelMetadataSchema.optional(),
  warnings: z.array(z.string()),
  verified: z.boolean(),
});

export const ArkConnectionResultSchema = z.strictObject({
  connections: ArkConnectionsSchema,
  diagnostic: ArkConnectionDiagnosticSchema.optional(),
  providerIds: z.array(z.string().min(1)),
  saved: z.boolean(),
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
export type ArkConnectionInput = z.input<typeof ArkConnectionInputSchema>;
export type ArkConnection = z.infer<typeof ArkConnectionSchema>;
export type ArkConnectionOperation = z.input<typeof ArkConnectionOperationSchema>;
export type ArkCredentialDiagnostic = z.infer<typeof ArkCredentialDiagnosticSchema>;
export type ArkAgentDiagnostic = z.infer<typeof ArkAgentDiagnosticSchema>;
export type ArkConnectionDiagnostic = z.infer<typeof ArkConnectionDiagnosticSchema>;
export type ArkConnectionResult = z.infer<typeof ArkConnectionResultSchema>;
export type ArkConnectionRequest = z.infer<typeof ArkConnectionRequestSchema>;
export type ArkConnectionResponse = z.infer<typeof ArkConnectionResponseSchema>;
