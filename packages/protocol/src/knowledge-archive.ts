import { z } from "zod";

const Identifier = z.string().min(1).max(256).regex(/\S/);
export const ArchiveScopeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("owner") }).strict(),
  z.object({ type: z.literal("project"), id: Identifier }).strict(),
  z.object({ type: z.literal("assistant"), id: Identifier }).strict(),
]);
export type ArchiveScope = z.infer<typeof ArchiveScopeSchema>;
export const ArchiveAccessSchema = z
  .object({
    ownerId: Identifier,
    projectIds: z.array(Identifier).max(1024),
    assistantIds: z.array(Identifier).max(1024),
  })
  .strict();
export type ArchiveAccess = z.infer<typeof ArchiveAccessSchema>;
export const ArchiveSourceInputSchema = z
  .object({
    id: Identifier,
    ownerId: Identifier,
    scope: ArchiveScopeSchema,
    enabled: z.boolean(),
  })
  .strict();
export type ArchiveSourceInput = z.infer<typeof ArchiveSourceInputSchema>;
export const ArchiveSourceSchema = ArchiveSourceInputSchema.extend({
  cursor: z.string().max(1024).nullable(),
  revision: z.number().int().positive(),
  forgotten: z.boolean(),
});
export type ArchiveSource = z.infer<typeof ArchiveSourceSchema>;
export const ArchiveEntitySchema = z
  .object({
    kind: z.enum(["person", "chat", "topic", "project"]),
    id: Identifier,
    name: z.string().min(1).max(512),
    aliases: z.array(z.string().min(1).max(512)).max(64),
  })
  .strict();
export type ArchiveEntity = z.infer<typeof ArchiveEntitySchema>;
export const ArchivePointSchema = z
  .object({
    topicId: Identifier,
    id: Identifier,
    kind: z.enum(["concept", "decision", "practice", "pitfall", "fact", "question"]),
    text: z.string().min(1).max(8000),
  })
  .strict();
export type ArchivePoint = z.infer<typeof ArchivePointSchema>;
export const ArchiveEntrySchema = z
  .object({
    id: Identifier,
    version: z.number().int().positive(),
    title: z.string().min(1).max(512),
    category: z.enum(["person", "chat", "topic", "project", "document", "other"]),
    summary: z.string().max(32000),
    body: z.string().max(2_000_000),
    entities: z.array(ArchiveEntitySchema).max(256),
    points: z.array(ArchivePointSchema).max(300),
  })
  .strict();
export type ArchiveEntry = z.infer<typeof ArchiveEntrySchema>;
export const ArchiveAttachmentSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(256)
      .refine(
        (name) =>
          !name.includes("/") && !name.includes("\\") && !name.includes(String.fromCharCode(0)),
        "Invalid attachment name",
      ),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    size: z.number().int().nonnegative(),
  })
  .strict();
export type ArchiveAttachment = z.infer<typeof ArchiveAttachmentSchema>;
export const ArchivedRecordSchema = ArchiveEntrySchema.extend({
  sourceId: Identifier,
  revision: z.number().int().positive(),
  locked: z.boolean(),
  attachments: z.array(ArchiveAttachmentSchema).max(64),
});
export type ArchivedRecord = z.infer<typeof ArchivedRecordSchema>;

export const ArchiveCursorSchema = z
  .object({
    sourceId: Identifier,
    entryId: Identifier,
    key: z.string().max(1024).default(""),
  })
  .strict();
export type ArchiveCursor = z.infer<typeof ArchiveCursorSchema>;
export const ArchivePageInputSchema = z
  .object({
    limit: z.number().int().min(1).max(100).default(50),
    after: ArchiveCursorSchema.optional(),
    sourceId: Identifier.optional(),
    scope: ArchiveScopeSchema.optional(),
  })
  .strict();
export type ArchivePageInput = z.input<typeof ArchivePageInputSchema>;
export const ArchiveEntityQuerySchema = ArchivePageInputSchema.extend({
  kind: ArchiveEntitySchema.shape.kind.optional(),
  id: Identifier.optional(),
  alias: z.string().min(1).max(512).optional(),
});
export type ArchiveEntityQuery = z.input<typeof ArchiveEntityQuerySchema>;
export const ArchiveKnowledgeQuerySchema = ArchivePageInputSchema.extend({
  topicId: Identifier.optional(),
  kind: ArchivePointSchema.shape.kind.optional(),
});
export type ArchiveKnowledgeQuery = z.input<typeof ArchiveKnowledgeQuerySchema>;
export const ArchiveRecordQuerySchema = ArchivePageInputSchema.extend({
  category: ArchiveEntrySchema.shape.category.optional(),
  entity: ArchiveEntitySchema.pick({ kind: true, id: true }).optional(),
});
export type ArchiveRecordQuery = z.input<typeof ArchiveRecordQuerySchema>;
export const ArchiveSearchInputSchema = ArchiveRecordQuerySchema.extend({
  query: z.string().min(1).max(512),
  mode: z.enum(["fulltext", "summary"]).default("fulltext"),
});
export type ArchiveSearchInput = z.input<typeof ArchiveSearchInputSchema>;
export const ArchiveCorrectInputSchema = z
  .object({
    sourceId: Identifier,
    entryId: Identifier,
    expectedRevision: z.number().int().positive(),
    entry: ArchiveEntrySchema,
    locked: z.boolean(),
  })
  .strict();
export type ArchiveCorrectInput = z.infer<typeof ArchiveCorrectInputSchema>;
export interface ArchivePage<T> {
  items: T[];
  next: ArchiveCursor | null;
}
export const ArchiveRecordSummarySchema = ArchivedRecordSchema.omit({
  body: true,
});
export type ArchiveRecordSummary = z.infer<typeof ArchiveRecordSummarySchema>;
const Contribution = {
  sourceId: Identifier,
  entryId: Identifier,
  revision: z.number().int().positive(),
  scope: ArchiveScopeSchema,
};
export const ArchiveEntityContributionSchema = ArchiveEntitySchema.extend(Contribution);
export type ArchiveEntityContribution = z.infer<typeof ArchiveEntityContributionSchema>;
export const ArchiveKnowledgeContributionSchema = ArchivePointSchema.extend(Contribution);
export type ArchiveKnowledgeContribution = z.infer<typeof ArchiveKnowledgeContributionSchema>;

export const ArchiveLearningMemorySchema = z
  .object({
    title: z.string().min(1).max(512),
    category: z.enum(["preference", "fact", "procedure", "decision", "project", "other"]),
    content: z.string().min(1).max(32000),
    keywords: z.array(z.string().min(1).max(128)).max(32),
  })
  .strict();
export const ArchiveLearningInputSchema = z
  .object({
    sourceId: Identifier,
    entryId: Identifier,
    expectedRevision: z.number().int().positive(),
    reviewId: Identifier,
    memory: ArchiveLearningMemorySchema,
  })
  .strict();
export type ArchiveLearningInput = z.infer<typeof ArchiveLearningInputSchema>;
export const ArchiveLearningDecisionSchema = z
  .object({
    proposalId: Identifier,
    expectedRevision: z.number().int().positive(),
    decision: z.enum(["accept", "reject", "revoke"]),
    reason: z.string().min(1).max(2000),
  })
  .strict();
export type ArchiveLearningDecision = z.infer<typeof ArchiveLearningDecisionSchema>;
export const ArchiveLearningStatusSchema = z.enum([
  "pending",
  "applying",
  "accepted",
  "rejected",
  "revoking",
  "revoked",
  "forgetting",
  "forgotten",
]);
export const ArchiveLearningProposalSchema = z
  .object({
    id: Identifier,
    ownerId: Identifier,
    scope: ArchiveScopeSchema,
    sourceId: Identifier,
    entryId: Identifier,
    entryRevision: z.number().int().positive(),
    reviewId: Identifier,
    taskId: Identifier,
    memory: ArchiveLearningMemorySchema.nullable(),
    payloadHash: z.string().regex(/^[a-f0-9]{64}$/),
    revision: z.number().int().positive(),
    status: ArchiveLearningStatusSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
    decision: ArchiveLearningDecisionSchema.nullable(),
  })
  .strict();
export type ArchiveLearningProposal = z.infer<typeof ArchiveLearningProposalSchema>;
export const ArchiveLearningListSchema = z
  .object({
    after: Identifier.optional(),
    limit: z.number().int().min(1).max(100).default(50),
    status: ArchiveLearningStatusSchema.optional(),
    scope: ArchiveScopeSchema.optional(),
  })
  .strict();
export type ArchiveLearningList = z.input<typeof ArchiveLearningListSchema>;
export const ArchiveLearningAuditQuerySchema = z
  .object({
    proposalId: Identifier.optional(),
    after: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(100).default(100),
  })
  .strict();
export type ArchiveLearningAuditQuery = z.input<typeof ArchiveLearningAuditQuerySchema>;
export const ArchiveLearningAuditSchema = z
  .object({
    sequence: z.number().int().positive(),
    proposalId: Identifier,
    actorId: Identifier,
    action: Identifier,
    timestamp: z.string(),
    payloadHash: z.string().regex(/^[a-f0-9]{64}$/),
    reasonHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
  })
  .strict();
export type ArchiveLearningAudit = z.infer<typeof ArchiveLearningAuditSchema>;

export const ArchiveSourceRefSchema = z.object({ sourceId: Identifier }).strict();
export const ArchiveRecordRefSchema = ArchiveSourceRefSchema.extend({
  entryId: Identifier,
  revision: z.number().int().positive().optional(),
});
export const ArchiveAttachmentRefSchema = ArchiveRecordRefSchema.extend({
  name: ArchiveAttachmentSchema.shape.name,
});
export const ArchiveSetSourceEnabledSchema = ArchiveSourceRefSchema.extend({
  expectedRevision: z.number().int().positive(),
  enabled: z.boolean(),
});
function archivePage<S extends z.ZodTypeAny>(schema: S) {
  return z
    .object({
      items: z.array(schema).max(100),
      next: ArchiveCursorSchema.nullable(),
    })
    .strict();
}
export const ArchiveSearchResultSchema = archivePage(ArchiveRecordSummarySchema).extend({
  scanned: z.number().int().min(0).max(200),
});
export const ArchiveRebuildResultSchema = z
  .object({
    scanned: z.number().int().min(0).max(100),
    next: ArchiveCursorSchema.nullable(),
  })
  .strict();
export const ArchiveLearningPageSchema = z
  .object({
    items: z.array(ArchiveLearningProposalSchema).max(100),
    next: Identifier.nullable(),
  })
  .strict();

// The parent registers these contracts; access comes from its authenticated session, never RPC input.
export const knowledgeArchiveRpcSchemas = {
  registerSource: {
    input: ArchiveSourceInputSchema,
    output: ArchiveSourceSchema,
  },
  getSource: { input: ArchiveSourceRefSchema, output: ArchiveSourceSchema },
  listSources: {
    input: ArchivePageInputSchema,
    output: archivePage(ArchiveSourceSchema),
  },
  setSourceEnabled: {
    input: ArchiveSetSourceEnabledSchema,
    output: ArchiveSourceSchema,
  },
  forgetSource: { input: ArchiveSourceRefSchema, output: z.null() },
  listRecords: {
    input: ArchiveRecordQuerySchema,
    output: archivePage(ArchiveRecordSummarySchema),
  },
  readRecord: { input: ArchiveRecordRefSchema, output: ArchivedRecordSchema },
  readAttachment: {
    input: ArchiveAttachmentRefSchema,
    output: z.object({ base64: z.string().max(44_739_244) }).strict(),
  },
  correctRecord: {
    input: ArchiveCorrectInputSchema,
    output: ArchivedRecordSchema,
  },
  listEntities: {
    input: ArchiveEntityQuerySchema,
    output: archivePage(ArchiveEntityContributionSchema),
  },
  listKnowledge: {
    input: ArchiveKnowledgeQuerySchema,
    output: archivePage(ArchiveKnowledgeContributionSchema),
  },
  search: {
    input: ArchiveSearchInputSchema,
    output: ArchiveSearchResultSchema,
  },
  rebuildSearchIndex: {
    input: ArchivePageInputSchema,
    output: ArchiveRebuildResultSchema,
  },
  proposeLearning: {
    input: ArchiveLearningInputSchema,
    output: ArchiveLearningProposalSchema,
  },
  decideLearning: {
    input: ArchiveLearningDecisionSchema,
    output: ArchiveLearningProposalSchema,
  },
  getLearning: {
    input: z.object({ proposalId: Identifier }).strict(),
    output: ArchiveLearningProposalSchema,
  },
  listLearning: {
    input: ArchiveLearningListSchema,
    output: ArchiveLearningPageSchema,
  },
  learningAudit: {
    input: ArchiveLearningAuditQuerySchema,
    output: z.array(ArchiveLearningAuditSchema).max(100),
  },
} as const;
export type KnowledgeArchiveRpcMethod = keyof typeof knowledgeArchiveRpcSchemas;
export type KnowledgeArchiveRpcInput<K extends KnowledgeArchiveRpcMethod> = z.input<
  (typeof knowledgeArchiveRpcSchemas)[K]["input"]
>;
export type KnowledgeArchiveRpcOutput<K extends KnowledgeArchiveRpcMethod> = z.output<
  (typeof knowledgeArchiveRpcSchemas)[K]["output"]
>;

// ── Trusted ingestion / context / loop additions ─────────────────────────────
// These are bootstrap/connector/Agent contracts, not session RPC inputs. Paths and
// bytes never cross an authenticated client boundary; the parent wires these into
// trusted adapters exactly like `service.ingest` already does.

export const ArchiveDocumentInputSchema = z
  .object({
    sourceId: Identifier,
    entryId: Identifier,
    version: z.number().int().positive().default(1),
    title: z.string().min(1).max(512),
    category: ArchiveEntrySchema.shape.category,
    summary: z.string().max(32000).default(""),
    body: z.string().max(2_000_000),
    entities: z.array(ArchiveEntitySchema).max(256).default([]),
    points: z.array(ArchivePointSchema).max(300).default([]),
    cursor: z.string().max(1024),
  })
  .strict();
export type ArchiveDocumentInput = z.infer<typeof ArchiveDocumentInputSchema>;

export const ArchiveLoopAttachmentSchema = z
  .object({
    name: ArchiveAttachmentSchema.shape.name,
    mediaType: z.string().min(1).max(128),
    size: z.number().int().nonnegative(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    contentBase64: z.string().max(44_739_244),
  })
  .strict();
export type ArchiveLoopAttachment = z.infer<typeof ArchiveLoopAttachmentSchema>;
export const ArchiveLoopItemSchema = z
  .object({
    entryId: Identifier,
    version: z.number().int().positive().default(1),
    title: z.string().min(1).max(512),
    category: ArchiveEntrySchema.shape.category,
    summary: z.string().max(32000).default(""),
    body: z.string().max(2_000_000),
    entities: z.array(ArchiveEntitySchema).max(256).default([]),
    points: z.array(ArchivePointSchema).max(300).default([]),
    cursor: z.string().max(1024).optional(),
    attachments: z.array(ArchiveLoopAttachmentSchema).max(64).default([]),
  })
  .strict();
export type ArchiveLoopItem = z.infer<typeof ArchiveLoopItemSchema>;
export const ArchiveLoopPageSchema = z
  .object({
    items: z.array(ArchiveLoopItemSchema).max(200),
    cursor: z.string().min(1).max(2048),
    hasMore: z.boolean(),
  })
  .strict();
export type ArchiveLoopPage = z.infer<typeof ArchiveLoopPageSchema>;
export const ArchiveLoopResultSchema = z
  .object({
    pages: z.number().int().nonnegative(),
    ingested: z.number().int().nonnegative(),
    replayed: z.number().int().nonnegative(),
    hasMore: z.boolean(),
  })
  .strict();
export type ArchiveLoopResult = z.infer<typeof ArchiveLoopResultSchema>;

export const ArchiveContextTopicSchema = z
  .object({
    topicId: Identifier,
    name: z.string().max(512),
    aliases: z.array(z.string().min(1).max(512)).max(64),
    kinds: z.array(ArchivePointSchema.shape.kind),
    points: z.array(ArchiveKnowledgeContributionSchema),
  })
  .strict();
export type ArchiveContextTopic = z.infer<typeof ArchiveContextTopicSchema>;
export const ArchiveContextProjectionSchema = z
  .object({
    ownerId: Identifier,
    generatedAt: z.string(),
    topics: z.array(ArchiveContextTopicSchema),
    entities: z.array(ArchiveEntityContributionSchema),
    records: z.array(ArchiveRecordSummarySchema),
  })
  .strict();
export type ArchiveContextProjection = z.infer<typeof ArchiveContextProjectionSchema>;

export const AcceptanceLearningTriggerInputSchema = z
  .object({
    reviewId: Identifier,
    memory: ArchiveLearningMemorySchema,
  })
  .strict();
export type AcceptanceLearningTriggerInput = z.infer<typeof AcceptanceLearningTriggerInputSchema>;
