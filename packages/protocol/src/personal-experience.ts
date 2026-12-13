import { z } from "zod";

const Id = z.string().min(1).max(200);
const FieldId = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z_][A-Za-z0-9_-]*$/)
  .refine((id) => !["__proto__", "constructor", "prototype"].includes(id));
const Revision = z.number().int().positive();
const Time = z.number().int().nonnegative();
export const ExperienceModeSchema = z.enum(["demo", "live"]);
export const AvatarStateSchema = z.enum(["idle", "thinking", "working", "needs_you", "offline"]);
export const AvatarPackManifestSchema = z
  .object({
    format: z.literal(1),
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/),
    name: z.string().refine((value) => value.trim().length > 0),
    avatar: z
      .object({
        sizes: z.record(z.string(), z.string()).refine((value) => Object.keys(value).length > 0),
      })
      .passthrough(),
    dot: z
      .object({
        states: z
          .partialRecord(AvatarStateSchema, z.object({ file: z.string() }).passthrough())
          .refine((value) => !!value.idle),
      })
      .passthrough(),
    tiers: z
      .object({
        source: z.object({
          kind: z.literal("nwverse-board"),
          url: z.string().url().startsWith("https://"),
        }),
        default: z.string().min(1),
        levels: z
          .array(
            z.object({
              key: z.string().min(1),
              name: z.string(),
              when: z.object({ level: z.number().int().optional(), newbie: z.string().optional() }),
              manifest: z.string(),
            }),
          )
          .min(1),
      })
      .optional(),
  })
  .passthrough();
export type AvatarPackManifest = z.infer<typeof AvatarPackManifestSchema>;
export const AvatarPackInfoSchema = z.object({
  id: Id,
  rev: z.string().regex(/^[a-f0-9]{16}$/),
  bytes: Time,
  manifest: AvatarPackManifestSchema,
});
export type AvatarPackInfo = z.infer<typeof AvatarPackInfoSchema>;
export interface AvatarPackApi {
  list(): Promise<AvatarPackInfo[]>;
}
export const CreateAssistantShareSchema = z
  .object({
    conversationId: Id,
    expectedSourceVersion: Id,
    kind: z.enum(["conversation", "reply"]),
    replyId: Id.optional(),
    expiresAt: Time,
    password: z.string().min(8).max(128).optional(),
  })
  .strict()
  .refine((input) => (input.kind === "reply" ? !!input.replyId : input.replyId === undefined));
export const AssistantShareViewSchema = z.object({
  id: Id,
  title: z.string(),
  kind: z.enum(["conversation", "reply"]),
  replies: z.array(z.object({ id: Id, role: z.enum(["user", "assistant"]), text: z.string() })),
  createdAt: Time,
  expiresAt: Time,
});
export type AssistantShareView = z.infer<typeof AssistantShareViewSchema>;
export interface AssistantShareApi {
  create(input: z.input<typeof CreateAssistantShareSchema>): Promise<{ id: string; token: string }>;
  revoke(id: string): Promise<void>;
}
export const HtmlTierSchema = z.enum(["static", "interactive", "application"]);
export const ExperienceValuesSchema = z.record(
  z.string().min(1).max(100),
  z.union([z.string().max(4000), z.boolean(), z.number().finite()]),
);
export const ExperienceFieldSchema = z
  .object({
    id: FieldId,
    label: z.string().min(1).max(200),
    required: z.boolean().optional(),
    kind: z.enum(["text", "choice", "toggle"]),
    options: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
  })
  .strict()
  .superRefine((field, ctx) => {
    if (
      (field.kind === "choice" && !field.options) ||
      (field.kind !== "choice" && field.options !== undefined) ||
      (field.options && new Set(field.options).size !== field.options.length)
    )
      ctx.addIssue({ code: "custom", message: "Invalid field options" });
  });
export const CreateExperienceCardSchema = z
  .object({
    conversationId: Id,
    title: z.string().min(1).max(500),
    kind: z.enum(["form", "live", "html"]),
    fields: z.array(ExperienceFieldSchema).max(50).optional(),
    values: ExperienceValuesSchema,
    html: z.string().max(64000).optional(),
    htmlTier: HtmlTierSchema.optional(),
    cardKey: z.string().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((card, ctx) => {
    const ids = card.fields?.map((field) => field.id) ?? [];
    if (
      new Set(ids).size !== ids.length ||
      card.fields?.some((field) => field.kind === "choice" && !field.options)
    )
      ctx.addIssue({ code: "custom", message: "Invalid fields" });
    if (
      (card.kind === "form" && !ids.length) ||
      (card.kind !== "form" && ids.length) ||
      (card.kind === "html" && card.html === undefined) ||
      (card.kind !== "html" && (card.html !== undefined || card.htmlTier !== undefined))
    )
      ctx.addIssue({ code: "custom", message: "Invalid card kind" });
  });
export const UpdateExperienceCardSchema = z
  .object({
    cardId: Id,
    expectedRevision: Revision,
    title: z.string().min(1).max(500).optional(),
    values: ExperienceValuesSchema.optional(),
    html: z.string().max(64000).optional(),
  })
  .strict();
export const SubmitExperienceCardSchema = z
  .object({
    cardId: Id,
    expectedRevision: Revision,
    clientSubmitId: Id,
    values: ExperienceValuesSchema,
  })
  .strict();
export const ExperienceSubmissionSchema = SubmitExperienceCardSchema.extend({
  id: Id,
  createdAt: Time,
  delivery: z.literal("local_only"),
});
export type ExperienceSubmission = z.infer<typeof ExperienceSubmissionSchema>;
export const RegisterExperienceActionSchema = z
  .object({
    submissionId: Id,
    clientActionId: Id,
  })
  .strict();
export const ExperienceActionSchema = z.object({
  id: Id,
  submissionId: Id,
  conversationId: Id,
  sourceVersion: Id,
  state: z.enum(["pending", "in_flight", "retryable", "sent", "unknown", "cancelled"]),
  attempts: z.number().int().nonnegative(),
  createdAt: Time,
  updatedAt: Time,
});
export type ExperienceAction = z.infer<typeof ExperienceActionSchema>;
export interface ExperienceActionApi {
  register(input: z.input<typeof RegisterExperienceActionSchema>): Promise<ExperienceAction>;
  get(id: string): Promise<ExperienceAction>;
  deliver(id: string): Promise<ExperienceAction>;
  cancel(id: string): Promise<ExperienceAction>;
}
export const ExperienceCardSchema = z.object({
  id: Id,
  conversationId: Id,
  title: z.string(),
  kind: z.enum(["form", "live", "html"]),
  fields: z.array(ExperienceFieldSchema).optional(),
  values: ExperienceValuesSchema,
  html: z.string().optional(),
  htmlTier: HtmlTierSchema.optional(),
  cardKey: z.string().min(1).max(200).optional(),
  revision: Revision,
  createdAt: Time,
  updatedAt: Time,
  submission: ExperienceSubmissionSchema.optional(),
});
export type ExperienceCard = z.infer<typeof ExperienceCardSchema>;
export type CreateExperienceCard = z.infer<typeof CreateExperienceCardSchema>;
export type ExperienceValues = z.infer<typeof ExperienceValuesSchema>;
export type SubmitExperienceCard = z.infer<typeof SubmitExperienceCardSchema>;
export const ReviewSectionSchema = ExperienceCardSchema.omit({
  conversationId: true,
  submission: true,
  revision: true,
  createdAt: true,
  updatedAt: true,
});
export const ReviewQuoteSchema = z
  .object({
    text: z.string().min(1).max(4000),
    prefix: z.string().max(200).optional(),
    suffix: z.string().max(200).optional(),
    start: z.number().int().nonnegative().optional(),
    end: z.number().int().nonnegative().optional(),
  })
  .strict();
export const ReviewCommentSchema = z.object({
  id: Id,
  sectionId: Id,
  body: z.string().max(4000),
  author: z.string().max(100),
  status: z.enum(["open", "in_progress", "resolved", "wontfix"]),
  revision: Revision,
  createdAt: Time,
  visibility: z.enum(["public", "internal"]).optional(),
  parentId: Id.optional(),
  quote: ReviewQuoteSchema.optional(),
  authorRole: z.enum(["owner", "reviewer"]).optional(),
  resolutionNote: z.string().max(4000).optional(),
  resolvedInSnapshotId: Id.optional(),
  resolvedAt: Time.optional(),
  updatedAt: Time.optional(),
});
export const ReviewSnapshotSchema = z.object({
  id: Id,
  title: z.string().max(500),
  sections: z.array(ReviewSectionSchema).max(50),
  createdAt: Time,
  expiresAt: Time,
  revoked: z.boolean(),
  supersedesSnapshotId: Id.optional(),
});
export const ReviewCommentEventSchema = z.object({
  id: Id,
  reviewId: Id,
  commentId: Id,
  actorRole: z.enum(["owner", "reviewer"]),
  kind: z.enum(["created", "reply", "resolution"]),
  fromStatus: ReviewCommentSchema.shape.status.optional(),
  toStatus: ReviewCommentSchema.shape.status.optional(),
  note: z.string().max(4000).optional(),
  refSnapshotId: Id.optional(),
  createdAt: Time,
});
export type ReviewCommentEvent = z.infer<typeof ReviewCommentEventSchema>;
export type ReviewSnapshot = z.infer<typeof ReviewSnapshotSchema>;
export type ReviewComment = z.infer<typeof ReviewCommentSchema>;
export const ReviewInviteSchema = z.object({
  id: Id,
  reviewId: Id,
  label: z.string().min(1).max(100),
  permission: z.enum(["read", "comment"]),
  expiresAt: Time,
  revoked: z.boolean(),
  passwordProtected: z.boolean(),
});
export type ReviewInvite = z.infer<typeof ReviewInviteSchema>;
export const CreateReviewSchema = z
  .object({
    title: z.string().min(1).max(500),
    cardIds: z.array(Id).min(1).max(50),
    expiresAt: Time,
    supersedesSnapshotId: Id.optional(),
  })
  .strict();
export const CreateReviewInviteSchema = z
  .object({
    reviewId: Id,
    label: z.string().min(1).max(100),
    permission: z.enum(["read", "comment"]),
    password: z.string().min(8).max(128).optional(),
    expiresAt: Time,
  })
  .strict();
export const UnlockReviewInviteSchema = z
  .object({ token: z.string().min(20).max(100), password: z.string().max(128).optional() })
  .strict();
export const AddReviewCommentSchema = z
  .object({
    sectionId: Id,
    clientSubmitId: Id,
    body: z.string().trim().min(1).max(4000),
    parentId: Id.optional(),
    quote: ReviewQuoteSchema.optional(),
  })
  .strict();
export const AddOwnerReviewCommentSchema = AddReviewCommentSchema.extend({
  reviewId: Id,
  visibility: z.enum(["public", "internal"]).optional(),
}).strict();
export const ResolveReviewCommentSchema = z
  .object({
    reviewId: Id,
    commentId: Id,
    expectedRevision: Revision,
    status: ReviewCommentSchema.shape.status,
    resolutionNote: z.string().max(4000).optional(),
    resolvedInSnapshotId: Id.optional(),
  })
  .strict();
export type PublicReview = ReviewSnapshot & {
  comments: ReviewComment[];
  permission: "read" | "comment";
};
export type OwnerReview = ReviewSnapshot & { comments: ReviewComment[]; invites: ReviewInvite[] };
export interface ExperienceReviewLifecycleApi {
  ownerComment(input: z.input<typeof AddOwnerReviewCommentSchema>): Promise<ReviewComment>;
  events(reviewId: string): Promise<ReviewCommentEvent[]>;
}

// The parent supplies authenticated identity, never an owner ID from a wire request.
export interface ExperiencePrincipal {
  ownerId: string;
  scopes: readonly string[];
}
export interface ExperienceApi {
  info(): { mode: "demo" | "live"; label: string; canSend: false };
  listCards(conversationId: string): Promise<ExperienceCard[]>;
  submitCard(input: SubmitExperienceCard): Promise<ExperienceSubmission>;
  send(text: string): Promise<void>;
  listReviews(): Promise<ReviewSnapshot[]>;
  getReview(id: string): Promise<OwnerReview>;
  createReview(input: z.infer<typeof CreateReviewSchema>): Promise<ReviewSnapshot>;
  createInvite(
    input: z.infer<typeof CreateReviewInviteSchema>,
  ): Promise<ReviewInvite & { token: string }>;
  revokeReview(id: string): Promise<void>;
  revokeInvite(input: { reviewId: string; inviteId: string }): Promise<void>;
  resolveComment(input: z.infer<typeof ResolveReviewCommentSchema>): Promise<void>;
}
