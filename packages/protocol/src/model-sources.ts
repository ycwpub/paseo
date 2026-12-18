import { z } from "zod";

export const MODEL_SOURCE_FORMATS = ["ferry", "openai", "custom"] as const;
export const ModelSourceFormatSchema = z.enum(MODEL_SOURCE_FORMATS);
export type ModelSourceFormat = z.infer<typeof ModelSourceFormatSchema>;

const ModelSourceUrlSchema = z
  .string()
  .min(1)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  }, "Model source URL must use http or https");

export const ModelSourceMappingSchema = z.object({
  items: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  contextWindow: z.string().min(1).optional(),
  efforts: z.string().min(1).optional(),
  hidden: z.string().min(1).optional(),
});
export type ModelSourceMapping = z.infer<typeof ModelSourceMappingSchema>;

export const ModelSourceConfigSchema = z.object({
  id: z.string().min(1),
  enabled: z.boolean().optional(),
  url: ModelSourceUrlSchema,
  format: ModelSourceFormatSchema,
  refreshIntervalMinutes: z.number().int().min(5).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  mapping: ModelSourceMappingSchema.optional(),
  labelPrefix: z.string().optional(),
});
export type ModelSourceConfig = z.infer<typeof ModelSourceConfigSchema>;

export const ModelSourcesSchema = z.array(ModelSourceConfigSchema).superRefine((sources, ctx) => {
  const seen = new Set<string>();
  for (const [index, source] of sources.entries()) {
    if (seen.has(source.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [index, "id"],
        message: `Duplicate model source id "${source.id}".`,
      });
    }
    seen.add(source.id);
  }
});

export const ModelAliasesSchema = z.record(z.string().min(1), z.string().min(1));
export type ModelAliases = z.infer<typeof ModelAliasesSchema>;

/** Cache file payload; never written back to config.json. */
export const ModelSourceCacheSchema = z.object({
  sourceId: z.string().min(1),
  providerId: z.string().min(1),
  url: z.string(),
  format: ModelSourceFormatSchema,
  fetchedAt: z.string().nullable(),
  ok: z.boolean(),
  error: z.string().optional(),
  models: z.array(
    z
      .object({
        id: z.string().min(1),
        label: z.string().min(1),
        description: z.string().optional(),
        isDefault: z.boolean().optional(),
        hidden: z.boolean().optional(),
        contextWindow: z.number().int().positive().optional(),
        thinkingOptions: z
          .array(
            z
              .object({
                id: z.string().min(1),
                label: z.string().min(1),
                description: z.string().optional(),
                isDefault: z.boolean().optional(),
              })
              .passthrough(),
          )
          .optional(),
      })
      .passthrough(),
  ),
});
export type ModelSourceCache = z.infer<typeof ModelSourceCacheSchema>;

export const ModelSourceStatusSchema = z.object({
  provider: z.string().min(1),
  sourceId: z.string().min(1),
  url: z.string(),
  format: ModelSourceFormatSchema,
  enabled: z.boolean(),
  refreshIntervalMinutes: z.number().int(),
  fetchedAt: z.string().nullable(),
  ok: z.boolean(),
  error: z.string().nullable(),
  modelCount: z.number().int().nonnegative(),
  stale: z.boolean(),
  nextSyncAt: z.string().nullable().optional(),
});
export type ModelSourceStatus = z.infer<typeof ModelSourceStatusSchema>;

export const ModelSourceSyncReportSchema = z.object({
  provider: z.string().min(1),
  sourceId: z.string().min(1),
  ok: z.boolean(),
  error: z.string().nullable(),
  added: z.array(z.string()),
  removed: z.array(z.string()),
  updated: z.array(
    z.object({
      id: z.string().min(1),
      changes: z.array(z.string()),
    }),
  ),
  affectedAgents: z.object({
    active: z.number().int().nonnegative(),
    archived: z.number().int().nonnegative(),
  }),
  aliasSuggestions: z.array(
    z.object({
      from: z.string().min(1),
      to: z.string().min(1),
      reason: z.string().min(1),
    }),
  ),
});
export type ModelSourceSyncReport = z.infer<typeof ModelSourceSyncReportSchema>;

export const ModelSourceAgentRewriteSchema = z.object({
  agentId: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
});
export type ModelSourceAgentRewrite = z.infer<typeof ModelSourceAgentRewriteSchema>;
