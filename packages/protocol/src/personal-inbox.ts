import { z } from "zod";

const id = z.string().min(1);
export const InboxContextSchema = z.object({ ownerId: id, scopeId: id });
export const InboxSourceSchema = z.object({ kind: id, account: id, item: id });
export const InboxSourceTriageTierSchema = z.enum(["needs_you", "fyi", "noise", "model"]);
export const InboxSourceTriageSchema = z.object({
  tier: InboxSourceTriageTierSchema,
  reason: id,
  summary: z.string().max(200).optional(),
});
export const InboxSettlementSchema = z.enum(["merged", "closed", "read", "request_withdrawn"]);
export const InboxAttachmentSchema = z.object({
  id,
  name: z.string(),
  mediaType: z.string(),
  url: z.string(),
  size: z.number().int().nonnegative().optional(),
  digest: z.string().optional(),
  sourceRef: z.string().optional(),
});
export const InboxEventSchema = z.object({
  source: InboxSourceSchema,
  version: id,
  changedAt: z.number().int().nonnegative(),
  sourceUrl: z.string(),
  body: z.string(),
  attachments: z.array(InboxAttachmentSchema),
  raw: z.json().optional(),
  sourceTriage: InboxSourceTriageSchema.optional(),
  settlement: InboxSettlementSchema.optional(),
  provenance: z
    .object({
      occurredAt: z.number().int().nonnegative().optional(),
      sender: z.string().optional(),
      fromSelf: z.boolean().optional(),
      threadId: z.string().optional(),
      deleted: z.boolean().optional(),
      chats: z.array(z.string()).optional(),
    })
    .optional(),
});
export const InboxBatchSchema = InboxContextSchema.extend({
  kind: id,
  account: id,
  expectedCursor: z.string().nullable(),
  cursor: z.string(),
  events: z.array(InboxEventSchema).max(1000),
});
export const InboxTierSchema = z.enum(["needs_you", "fyi", "noise"]);
export const InboxClassificationSchema = z.object({
  tier: InboxTierSchema,
  by: z.enum(["manual", "rule", "ai", "connector", "default"]),
  reason: z.string(),
  summary: z.string().max(200).optional(),
  urgent: z.boolean().optional(),
  triageRev: z.number().int().nonnegative().optional(),
});
export const InboxFollowStatusSchema = z.enum([
  "waiting",
  "claimed",
  "settled",
  "failed",
  "unknown",
]);
export const InboxFollowSchema = z.object({
  followupId: id,
  targetType: z.enum(["task", "agent"]),
  targetId: id,
  status: InboxFollowStatusSchema,
  version: id,
  at: z.number(),
  reason: z.string().optional(),
  url: id.optional(),
});
export const InboxFollowupTargetSchema = z.object({
  targetType: z.enum(["task", "agent"]),
  targetId: id,
  url: id.optional(),
  reason: z.string().optional(),
});
export const InboxFollowupSchema = InboxContextSchema.extend({
  followupId: id,
  key: id,
  targetType: z.enum(["task", "agent"]),
  targetId: id,
  status: InboxFollowStatusSchema,
  version: id,
  revision: z.number().int().positive(),
  at: z.number(),
  reason: z.string().optional(),
  url: id.optional(),
});
export const InboxRuleSchema = z.object({
  id,
  kind: id.optional(),
  account: id.optional(),
  bodyIncludes: z.string().optional(),
  tier: InboxTierSchema,
});
export const InboxFolderSchema = z.object({ id, name: id });
export const InboxSettingsSchema = z.object({
  rules: z.array(InboxRuleSchema),
  folders: z.array(InboxFolderSchema),
  revision: z.number().int(),
});
export const InboxJournalSchema = InboxContextSchema.extend({
  sequence: z.number().int(),
  actionId: id,
  kind: z.string(),
  at: z.number(),
  data: z.unknown(),
});
export const InboxTargetSchema = InboxContextSchema.extend({
  key: id,
  expectedVersion: id,
  expectedRevision: z.number().int().positive().optional(),
});
export const InboxUpdateSchema = InboxTargetSchema.extend({
  tier: InboxTierSchema.nullable().optional(),
  folderId: id.nullable().optional(),
  muted: z.boolean().optional(),
});
export const InboxActionSchema = InboxContextSchema.extend({ actionId: id });
export const InboxTargetsSchema = InboxActionSchema.extend({
  targets: z
    .array(InboxTargetSchema.pick({ key: true, expectedVersion: true, expectedRevision: true }))
    .min(1)
    .max(1000),
});
export const InboxDraftSchema = InboxTargetSchema.extend({ body: z.string() });
export const InboxListSchema = InboxContextSchema.extend({
  limit: z.number().int().min(1).max(200).optional(),
  afterKey: z.string().optional(),
  includeMerged: z.boolean().optional(),
  tier: InboxTierSchema.optional(),
  folderId: id.optional(),
  muted: z.boolean().optional(),
  done: z.boolean().optional(),
});
export const InboxHistorySchema = InboxContextSchema.extend({
  key: id,
  limit: z.number().int().min(1).max(200).optional(),
  beforeSequence: z.number().int().positive().optional(),
});
export const InboxJournalQuerySchema = InboxContextSchema.extend({
  afterSequence: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});
export const InboxTodoRequestSchema = InboxTargetSchema.extend({
  actionId: id,
  title: id.optional(),
});
export const InboxSendSchema = InboxTargetSchema.extend({
  actionId: id,
  permissionRequestId: id,
  body: id,
  destination: id.optional(),
});
export const InboxFollowupRequestSchema = InboxTargetSchema.extend({
  followupId: id.optional(),
});
export const InboxTodoLinkSchema = InboxContextSchema.extend({
  key: id,
  todoId: id,
  sourceVersion: id,
  idempotencyKey: id,
});
export const InboxExternalOperationSchema = InboxActionSchema.extend({
  kind: z.enum(["todo", "reply", "forward", "followup"]),
  key: id,
  version: id,
  revision: z.number().int().positive(),
  fingerprint: id,
  status: z.enum(["claimed", "succeeded", "failed", "unknown"]),
  at: z.number(),
  externalId: id.optional(),
  error: z.string().optional(),
});
export const InboxItemSchema = InboxEventSchema.extend({
  ownerId: id,
  scopeId: id,
  key: id,
  tier: InboxTierSchema,
  classification: InboxClassificationSchema,
  manualTier: InboxTierSchema.nullable(),
  automaticClassification: InboxClassificationSchema.nullable().optional(),
  folderId: id.nullable(),
  muted: z.boolean(),
  revision: z.number().int(),
  mergedInto: id.nullable(),
  members: z.array(id).max(20),
  mergeActionId: id.nullable(),
  done: z.object({ actionId: id, version: id, at: z.number() }).nullable(),
  draft: z.object({ body: z.string(), version: id }).nullable(),
  follow: InboxFollowSchema.nullable(),
});
export const InboxListPageSchema = z.object({
  items: z.array(InboxItemSchema),
  nextAfterKey: id.nullable(),
});
export const InboxHistoryPageSchema = z.object({
  entries: z.array(z.object({ sequence: z.number().int().positive(), event: InboxEventSchema })),
  nextBeforeSequence: z.number().int().positive().nullable(),
});
export const InboxMutationReceiptSchema = z.object({ item: InboxItemSchema, actionId: id });
export type InboxContext = z.infer<typeof InboxContextSchema>;
export type InboxSource = z.infer<typeof InboxSourceSchema>;
export type InboxEvent = z.infer<typeof InboxEventSchema>;
export type InboxBatch = z.infer<typeof InboxBatchSchema>;
export type InboxTier = z.infer<typeof InboxTierSchema>;
export type InboxSourceTriage = z.infer<typeof InboxSourceTriageSchema>;
export type InboxSettlement = z.infer<typeof InboxSettlementSchema>;
export type InboxItem = z.infer<typeof InboxItemSchema>;
export type InboxClassification = z.infer<typeof InboxClassificationSchema>;
export type InboxFollow = z.infer<typeof InboxFollowSchema>;
export type InboxFollowup = z.infer<typeof InboxFollowupSchema>;
export type InboxFollowupTarget = z.infer<typeof InboxFollowupTargetSchema>;
export type InboxRule = z.infer<typeof InboxRuleSchema>;
export type InboxSettings = z.infer<typeof InboxSettingsSchema>;
export type InboxTarget = z.infer<typeof InboxTargetSchema>;
export type InboxUpdate = z.infer<typeof InboxUpdateSchema>;
export type InboxAction = z.infer<typeof InboxActionSchema>;
export type InboxTargets = z.infer<typeof InboxTargetsSchema>;
export type InboxDraft = z.infer<typeof InboxDraftSchema>;
export type InboxList = z.infer<typeof InboxListSchema>;
export type InboxHistory = z.infer<typeof InboxHistorySchema>;
export type InboxJournalQuery = z.infer<typeof InboxJournalQuerySchema>;
export type InboxTodoRequest = z.infer<typeof InboxTodoRequestSchema>;
export type InboxTodoLink = z.infer<typeof InboxTodoLinkSchema>;
export type InboxSend = z.infer<typeof InboxSendSchema>;
export type InboxFollowupRequest = z.infer<typeof InboxFollowupRequestSchema>;
export type InboxExternalOperation = z.infer<typeof InboxExternalOperationSchema>;
