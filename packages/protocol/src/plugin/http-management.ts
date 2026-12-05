import { z } from "zod";
import { WorkflowStepSchema } from "../workflow/types.js";
import { PluginHttpJobSchema, PluginHttpJobStatusSchema } from "./types.js";

const HttpPathSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => value.startsWith("/"), "HTTP path must start with /");

export const PluginHttpHandlerSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("workflow"),
      workflowPath: z.string().trim().min(1),
      targetNodeId: z.string().trim().optional(),
    })
    .passthrough(),
  z
    .object({
      mode: z.literal("custom_node"),
      step: WorkflowStepSchema,
    })
    .passthrough(),
]);
export type PluginHttpHandler = z.infer<typeof PluginHttpHandlerSchema>;

function migrateLegacyHandler(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (record.handler !== undefined || typeof record.workflowPath !== "string") return value;
  return {
    ...record,
    handler: {
      mode: "workflow",
      workflowPath: record.workflowPath,
      ...(typeof record.targetNodeId === "string" ? { targetNodeId: record.targetNodeId } : {}),
    },
  };
}

export const PluginHttpRouteSchema = z.preprocess(
  migrateLegacyHandler,
  z.object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
    enabled: z.boolean().default(true),
    method: z.enum(["POST"]).default("POST"),
    path: HttpPathSchema,
    requestTemplate: z.string().default(""),
    responseTemplate: z.string().default(""),
    handler: PluginHttpHandlerSchema,
    maxBodyBytes: z
      .number()
      .int()
      .positive()
      .max(10 * 1024 * 1024)
      .default(1024 * 1024),
  }),
);
export type PluginHttpRoute = z.infer<typeof PluginHttpRouteSchema>;

export const PluginHttpDefaultJobApiSchema = z.preprocess(
  migrateLegacyHandler,
  z.object({
    enabled: z.boolean().default(true),
    submitPath: HttpPathSchema.default("/jobs"),
    queryPath: HttpPathSchema.default("/jobs"),
    deletePath: HttpPathSchema.default("/jobs"),
    handler: PluginHttpHandlerSchema,
    requestTemplate: z.string().default(""),
    responseTemplate: z.string().default(""),
  }),
);
export type PluginHttpDefaultJobApi = z.infer<typeof PluginHttpDefaultJobApiSchema>;

export const PluginHttpRetentionSchema = z.object({
  enabled: z.boolean().default(false),
  maxAgeSeconds: z
    .number()
    .int()
    .positive()
    .default(7 * 24 * 60 * 60),
  statuses: z
    .array(PluginHttpJobStatusSchema)
    .default(["succeeded", "failed", "cancelled", "timed_out"]),
});
export type PluginHttpRetention = z.infer<typeof PluginHttpRetentionSchema>;

export const PluginHttpListenerSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  enabled: z.boolean().default(true),
  host: z.string().trim().min(1).default("127.0.0.1"),
  port: z.number().int().nonnegative().max(65_535),
  authTokenEnv: z.string().trim().min(1).optional(),
  defaultJobApi: PluginHttpDefaultJobApiSchema.optional(),
  routes: z.array(PluginHttpRouteSchema).default([]),
  retention: PluginHttpRetentionSchema.default({
    enabled: false,
    maxAgeSeconds: 7 * 24 * 60 * 60,
    statuses: ["succeeded", "failed", "cancelled", "timed_out"],
  }),
});
export type PluginHttpListener = z.infer<typeof PluginHttpListenerSchema>;

export const PluginHttpProjectConfigSchema = z.object({
  version: z.literal(1),
  pluginId: z.string().trim().min(1),
  projectId: z.string().trim().min(1),
  listeners: z.array(PluginHttpListenerSchema),
  updatedAt: z.string(),
});
export type PluginHttpProjectConfig = z.infer<typeof PluginHttpProjectConfigSchema>;

export const PluginHttpListenerRuntimeSchema = z.object({
  listenerId: z.string(),
  status: z.enum(["running", "stopped", "error"]),
  boundPort: z.number().int().positive().max(65_535).nullable(),
  error: z.string().nullable(),
});
export type PluginHttpListenerRuntime = z.infer<typeof PluginHttpListenerRuntimeSchema>;

export const PluginHttpLocalAddressSchema = z.object({
  address: z.string().min(1),
  interfaceName: z.string().min(1).nullable(),
  kind: z.enum(["loopback", "network"]),
});
export type PluginHttpLocalAddress = z.infer<typeof PluginHttpLocalAddressSchema>;

export const PluginHttpTestTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("default_submit") }),
  z.object({
    kind: z.literal("default_query"),
    requestId: z.string().trim().min(1),
  }),
  z.object({
    kind: z.literal("default_delete"),
    requestId: z.string().trim().min(1),
  }),
  z.object({
    kind: z.literal("route"),
    routeId: z.string().trim().min(1),
  }),
]);
export type PluginHttpTestTarget = z.infer<typeof PluginHttpTestTargetSchema>;

const PluginHttpConfigPayloadSchema = z.object({
  requestId: z.string(),
  config: PluginHttpProjectConfigSchema.nullable(),
  runtimes: z.array(PluginHttpListenerRuntimeSchema),
  error: z.string().nullable(),
});

export const PluginHttpConfigGetRequestSchema = z.object({
  type: z.literal("plugin.http.config.get.request"),
  requestId: z.string(),
  pluginId: z.string().min(1),
  projectId: z.string().min(1),
});
export const PluginHttpConfigGetResponseSchema = z.object({
  type: z.literal("plugin.http.config.get.response"),
  payload: PluginHttpConfigPayloadSchema,
});

export const PluginHttpConfigSaveRequestSchema = z.object({
  type: z.literal("plugin.http.config.save.request"),
  requestId: z.string(),
  config: PluginHttpProjectConfigSchema.omit({ updatedAt: true }),
});
export const PluginHttpConfigSaveResponseSchema = z.object({
  type: z.literal("plugin.http.config.save.response"),
  payload: PluginHttpConfigPayloadSchema,
});

export const PluginHttpLocalAddressesGetRequestSchema = z.object({
  type: z.literal("plugin.http.local_addresses.get.request"),
  requestId: z.string(),
});
export const PluginHttpLocalAddressesGetResponseSchema = z.object({
  type: z.literal("plugin.http.local_addresses.get.response"),
  payload: z.object({
    requestId: z.string(),
    addresses: z.array(PluginHttpLocalAddressSchema),
    error: z.string().nullable(),
  }),
});

export const PluginHttpTestRequestSchema = z.object({
  type: z.literal("plugin.http.test.request"),
  requestId: z.string(),
  pluginId: z.string().min(1),
  projectId: z.string().min(1),
  listenerId: z.string().min(1),
  target: PluginHttpTestTargetSchema,
  body: z.record(z.string(), z.unknown()).optional(),
});
export const PluginHttpTestResponseSchema = z.object({
  type: z.literal("plugin.http.test.response"),
  payload: z.object({
    requestId: z.string(),
    requestUrl: z.string().nullable(),
    statusCode: z.number().int().nonnegative().nullable(),
    durationMs: z.number().int().nonnegative(),
    headers: z.record(z.string(), z.string()),
    bodyText: z.string(),
    bodyJson: z.unknown().optional(),
    error: z.string().nullable(),
  }),
});

export const PluginHttpJobDeleteManyRequestSchema = z.object({
  type: z.literal("plugin.http.job.delete_many.request"),
  requestId: z.string(),
  processIds: z.array(z.string().min(1)).min(1).max(500),
});
export const PluginHttpJobDeleteManyResponseSchema = z.object({
  type: z.literal("plugin.http.job.delete_many.response"),
  payload: z.object({
    requestId: z.string(),
    deleted: z.array(z.string()),
    skipped: z.array(z.object({ processId: z.string(), reason: z.string() })),
    error: z.string().nullable(),
  }),
});

export const PluginHttpJobCleanupRequestSchema = z.object({
  type: z.literal("plugin.http.job.cleanup.request"),
  requestId: z.string(),
  pluginId: z.string().min(1),
  projectId: z.string().min(1),
});
export const PluginHttpJobCleanupResponseSchema = z.object({
  type: z.literal("plugin.http.job.cleanup.response"),
  payload: z.object({
    requestId: z.string(),
    deleted: z.array(z.string()),
    error: z.string().nullable(),
  }),
});

export const PluginHttpJobListFilterSchema = z.object({
  statuses: z.array(PluginHttpJobStatusSchema).optional(),
  listenerId: z.string().min(1).optional(),
  routeId: z.string().min(1).optional(),
  createdBefore: z.string().optional(),
  createdAfter: z.string().optional(),
});

export type PluginHttpJobDeleteManyResponse = z.infer<
  typeof PluginHttpJobDeleteManyResponseSchema
>["payload"];
export type PluginHttpConfigGetResponse = z.infer<
  typeof PluginHttpConfigGetResponseSchema
>["payload"];
export type PluginHttpConfigSaveResponse = z.infer<
  typeof PluginHttpConfigSaveResponseSchema
>["payload"];
export type PluginHttpLocalAddressesGetResponse = z.infer<
  typeof PluginHttpLocalAddressesGetResponseSchema
>["payload"];
export type PluginHttpTestResponse = z.infer<typeof PluginHttpTestResponseSchema>["payload"];
export type PluginHttpJobCleanupResponse = z.infer<
  typeof PluginHttpJobCleanupResponseSchema
>["payload"];

export const PluginHttpManagedJobSchema = PluginHttpJobSchema;
