import { z } from "zod";
import {
  PERMISSION_LAYER_IDS,
  type ProjectHttpsControlLevel,
} from "../project-call-permissions.js";

export const SecurityRequestHistoryKindSchema = z.enum(["external_proxy", "tool_audit"]);

// Keep the event in the existing reason field so older clients can still read the history.
const HTTPS_DECRYPTION_FAILED = "https_decryption_failed";

export function formatHttpsInspectionFailureReason(
  level: ProjectHttpsControlLevel,
  code: string,
): string {
  return `${HTTPS_DECRYPTION_FAILED}:${level}:${code}`;
}

export function parseHttpsInspectionFailureReason(
  reason: string,
): { level: ProjectHttpsControlLevel; code: string } | null {
  const [kind, level, code] = reason.split(":");
  if (kind !== HTTPS_DECRYPTION_FAILED || (level !== "weak" && level !== "strong") || !code) {
    return null;
  }
  return { level, code };
}

export const SecurityHttpRequestTypeSchema = z
  .object({
    kind: z.literal("http"),
    method: z.string().trim().min(1),
    protocol: z.enum(["http", "https"]),
    host: z.string().trim().min(1),
    port: z.number().int().min(1).max(65_535),
    path: z.string().min(1),
  })
  .passthrough();

export const SecurityToolRequestTypeSchema = z
  .object({
    kind: z.literal("tool"),
    provider: z.string().trim().min(1),
    toolName: z.string().trim().min(1),
    parameters: z.string().optional(),
  })
  .passthrough();

export const SecurityRequestTypeSchema = z.discriminatedUnion("kind", [
  SecurityHttpRequestTypeSchema,
  SecurityToolRequestTypeSchema,
]);

export const SecurityHttpRequestContentSchema = z
  .object({
    query: z.string().max(16_384),
    body: z.string().max(16_384).nullable(),
    contentType: z.string().max(256).nullable(),
    bodyBytes: z.number().int().nonnegative().nullable(),
    bodyStatus: z.enum(["captured", "empty", "binary", "encoded", "unavailable", "encrypted"]),
    truncated: z.boolean(),
    redacted: z.boolean(),
  })
  .passthrough();

export const SecurityRequestHistoryRecordSchema = z
  .object({
    id: z.string().min(1),
    timestamp: z.string().min(1),
    projectId: z.string().min(1).nullable(),
    projectName: z.string().min(1).nullable(),
    workspaceId: z.string().min(1).optional(),
    agentId: z.string().min(1).optional(),
    kind: SecurityRequestHistoryKindSchema,
    requestType: SecurityRequestTypeSchema,
    httpRequestContent: SecurityHttpRequestContentSchema.optional(),
    source: z.string().min(1).optional(),
    allowed: z.boolean(),
    reason: z.string().min(1),
    matchedRuleId: z.string().min(1).nullable(),
    deniedLayer: z.enum(PERMISSION_LAYER_IDS).nullable(),
    enforcement: z.enum(["managed", "strict"]).optional(),
    hookStatus: z.enum(["not_run", "allowed", "denied", "failed"]).optional(),
    durationMs: z.number().int().nonnegative(),
  })
  .passthrough();

export const SecurityRequestTypeSummarySchema = z
  .object({
    requestType: SecurityRequestTypeSchema,
    count: z.number().int().positive(),
    latestTimestamp: z.string().min(1),
    latestProjectId: z.string().min(1).nullable(),
    latestProjectName: z.string().min(1).nullable(),
    latestAllowed: z.boolean(),
  })
  .passthrough();

export const SecurityRequestHistoryListRequestSchema = z.object({
  type: z.literal("security.request_history.list.request"),
  requestId: z.string(),
  scope: z.enum(["global", "project"]),
  projectId: z.string().trim().min(1).optional(),
  workspaceId: z.string().trim().min(1).optional(),
  kind: SecurityRequestHistoryKindSchema,
  includeHttpRequestContent: z.boolean().optional(),
  view: z.enum(["history", "types"]).optional(),
  query: z.string().trim().min(1).optional(),
  fromTimestamp: z.string().min(1).optional(),
  toTimestamp: z.string().min(1).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

export const SecurityRequestHistoryDeleteRequestSchema = z.object({
  type: z.literal("security.request_history.delete.request"),
  requestId: z.string(),
  scope: z.enum(["global", "project"]),
  projectId: z.string().trim().min(1).optional(),
  kind: SecurityRequestHistoryKindSchema,
  recordIds: z.array(z.string().min(1)).min(1).max(500),
});

export const SecurityRequestHistoryListResponseSchema = z.object({
  type: z.literal("security.request_history.list.response"),
  payload: z
    .object({
      requestId: z.string(),
      records: z.array(SecurityRequestHistoryRecordSchema),
      summaries: z.array(SecurityRequestTypeSummarySchema),
      nextCursor: z.string().nullable(),
      retentionDays: z.number().int().positive(),
      error: z.string().nullable(),
    })
    .passthrough(),
});

export const SecurityRequestHistoryDeleteResponseSchema = z.object({
  type: z.literal("security.request_history.delete.response"),
  payload: z
    .object({
      requestId: z.string(),
      deletedCount: z.number().int().nonnegative(),
      error: z.string().nullable(),
    })
    .passthrough(),
});

export type SecurityRequestHistoryKind = z.infer<typeof SecurityRequestHistoryKindSchema>;
export type SecurityHttpRequestType = z.infer<typeof SecurityHttpRequestTypeSchema>;
export type SecurityHttpRequestContent = z.infer<typeof SecurityHttpRequestContentSchema>;
export type SecurityToolRequestType = z.infer<typeof SecurityToolRequestTypeSchema>;
export type SecurityRequestType = z.infer<typeof SecurityRequestTypeSchema>;
export type SecurityRequestHistoryRecord = z.infer<typeof SecurityRequestHistoryRecordSchema>;
export type SecurityRequestTypeSummary = z.infer<typeof SecurityRequestTypeSummarySchema>;
export type SecurityRequestHistoryListRequest = z.infer<
  typeof SecurityRequestHistoryListRequestSchema
>;
export type SecurityRequestHistoryDeleteRequest = z.infer<
  typeof SecurityRequestHistoryDeleteRequestSchema
>;
export type SecurityRequestHistoryListResponse = z.infer<
  typeof SecurityRequestHistoryListResponseSchema
>;
export type SecurityRequestHistoryDeleteResponse = z.infer<
  typeof SecurityRequestHistoryDeleteResponseSchema
>;
