import { z } from "zod";

export const DomainId = z.string().trim().min(1).max(200);
export const DomainText = z.string().trim().min(1).max(2000);
export const DomainTime = z.iso.datetime({ offset: true });
export const DomainVersion = z.number().int().positive();
export const DomainPermission = z.enum([
  "domains.read",
  "domains.write",
  "health.read",
  "health.write",
  "health.manage",
]);
// Principals are supplied by the trusted caller, never deserialized from RPC parameters.
export const DomainPrincipalSchema = z.strictObject({
  ownerId: DomainId,
  actorId: DomainId,
  scope: z.enum(["personal", "project", "task", "health"]),
  permissions: z.array(DomainPermission).max(5),
  healthGrantId: DomainId.optional(),
});
export type DomainPrincipal = z.infer<typeof DomainPrincipalSchema>;
export const DomainErrorCode = z.enum([
  "INVALID_INPUT",
  "NOT_FOUND",
  "FORBIDDEN",
  "CONFLICT",
  "CYCLE",
  "IN_USE",
  "CROSS_BOOK",
  "SLOT_CONFLICT",
  "UNCONFIRMED",
  "STALE_BINDING",
  "NOT_KEPT",
  "PAUSED",
  "UNKNOWN_METHOD",
]);
export const DomainIdentity = z.strictObject({ id: DomainId });
export const DomainMutation = z.strictObject({
  id: DomainId,
  expectedVersion: DomainVersion,
});
export const DomainCreate = z.strictObject({
  id: DomainId,
  expectedVersion: z.literal(0),
});
export const DomainEmpty = z.strictObject({});
export const DirectionFields = z.strictObject({
  title: DomainText,
  parentId: DomainId.nullable(),
  managerId: DomainId.nullable(),
  archived: z.boolean().default(false),
});
export const DirectionSchema = DirectionFields.extend({
  id: DomainId,
  ownerId: DomainId,
  version: DomainVersion,
});
export const CreateDirectionSchema = DomainCreate.extend(DirectionFields.shape);
export const UpdateDirectionSchema = DomainMutation.extend(DirectionFields.partial().shape);
export const GoalStateSchema = z.enum([
  "planned",
  "running",
  "waiting_user",
  "waiting_external",
  "paused",
  "budget_exhausted",
  "review",
  "completed",
  "canceled",
]);
export const GoalFields = z.strictObject({
  directionId: DomainId,
  taskId: DomainId.nullable(),
  agentId: DomainId.nullable(),
  title: DomainText,
  managerId: DomainId.nullable(),
  state: GoalStateSchema,
  progress: z.number().min(0).max(1),
  waitReason: z.string().max(2000).nullable(),
});
export const GoalSchema = GoalFields.extend({
  id: DomainId,
  ownerId: DomainId,
  version: DomainVersion,
});
export const CreateGoalSchema = DomainCreate.extend(GoalFields.shape);
export const UpdateGoalSchema = DomainMutation.extend(GoalFields.partial().shape);
export const DomainEventSchema = z.strictObject({
  sequence: DomainVersion,
  ownerId: DomainId,
  entityId: DomainId,
  kind: z.enum([
    "direction.created",
    "direction.updated",
    "direction.removed",
    "direction.succeeded",
    "direction.taken_over",
    "goal.created",
    "goal.updated",
    "goal.removed",
    "goal.handed_over",
    "goal.transferred",
  ]),
  version: DomainVersion,
  at: DomainTime,
  fromManagerId: DomainId.nullable(),
  toManagerId: DomainId.nullable(),
});
export type Direction = z.infer<typeof DirectionSchema>;
export type Goal = z.infer<typeof GoalSchema>;
export type GoalState = z.infer<typeof GoalStateSchema>;
export type DomainEvent = z.infer<typeof DomainEventSchema>;
export interface DirectionProjection extends Direction {
  goals: Goal[];
  children: DirectionProjection[];
  progress: number;
  counts: Record<GoalState, number>;
}

export const BookFields = z.strictObject({
  title: DomainText,
  kind: z.enum(["factbook", "rulebook"]),
  selfWrite: z.boolean(),
});
export const BookSchema = BookFields.extend({
  id: DomainId,
  ownerId: DomainId,
  version: DomainVersion,
});
export const CreateBookSchema = DomainCreate.extend(BookFields.shape);
export const UpdateBookSchema = DomainMutation.extend(
  BookFields.omit({ kind: true }).partial().shape,
);
export const FactValueSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("text"),
    value: z.string().min(1).max(10000),
  }),
  z.strictObject({ type: z.literal("number"), value: z.number().finite() }),
  z.strictObject({ type: z.literal("boolean"), value: z.boolean() }),
  z.strictObject({ type: z.literal("date"), value: z.iso.date() }),
  z.strictObject({
    type: z.literal("list"),
    value: z.array(z.string().max(2000)).max(100),
  }),
]);
export const FactFields = z.strictObject({
  bookId: DomainId,
  slot: DomainId,
  value: FactValueSchema,
  validFrom: DomainTime,
  expiresAt: DomainTime.nullable(),
});
export const FactSchema = FactFields.extend({
  id: DomainId,
  ownerId: DomainId,
  version: DomainVersion,
  publisherId: DomainId,
  supersedesId: DomainId.nullable(),
  supersededBy: DomainId.nullable(),
  withdrawn: z.boolean(),
});
export const WriteFactSchema = DomainCreate.extend(FactFields.shape).extend({
  supersedesId: DomainId.nullable(),
  supersedesVersion: DomainVersion.optional(),
});
export const RuleFields = z.strictObject({
  bookId: DomainId,
  text: z.string().trim().min(1).max(10000),
  roles: z.array(DomainId).min(1).max(30),
  priority: z.number().int().min(-1000).max(1000),
  reviewAt: DomainTime.nullable(),
  expiresAt: DomainTime.nullable(),
});
export const RuleSchema = RuleFields.extend({
  id: DomainId,
  ownerId: DomainId,
  version: DomainVersion,
  withdrawn: z.boolean(),
  publisherId: DomainId,
});
export const WriteRuleSchema = DomainCreate.extend(RuleFields.shape);
export const UpdateRuleSchema = DomainMutation.extend(
  RuleFields.omit({ bookId: true }).partial().shape,
);
export type Book = z.infer<typeof BookSchema>;
export type Fact = z.infer<typeof FactSchema>;
export type Rule = z.infer<typeof RuleSchema>;

export const ToneFields = z.strictObject({
  title: DomainText,
  instruction: z.string().trim().min(1).max(10000),
  guardrails: z.array(DomainText).min(1).max(30),
  confirmed: z.boolean(),
});
export const ToneSchema = ToneFields.extend({
  id: DomainId,
  ownerId: DomainId,
  version: DomainVersion,
});
export const CreateToneSchema = DomainCreate.extend(ToneFields.shape);
export const UpdateToneSchema = DomainMutation.extend(ToneFields.partial().shape);
export const ToneLevelSchema = z.enum(["owner", "direction", "task", "agent"]);
export const ToneTargetSchema = z.strictObject({
  level: ToneLevelSchema,
  targetId: DomainId,
});
export const ToneBindingSchema = ToneTargetSchema.extend({
  ownerId: DomainId,
  version: DomainVersion,
  cardId: DomainId.nullable(),
  cardVersion: DomainVersion.nullable(),
});
export const BindToneSchema = ToneTargetSchema.extend({
  expectedVersion: z.number().int().nonnegative(),
  cardId: DomainId.nullable(),
  cardVersion: DomainVersion.nullable(),
});
export const ResolveToneSchema = z.strictObject({
  directionId: DomainId.optional(),
  taskId: DomainId.optional(),
  agentId: DomainId.optional(),
});
export type Tone = z.infer<typeof ToneSchema>;
export type ToneBinding = z.infer<typeof ToneBindingSchema>;
export interface ToneResolution {
  card: Tone | null;
  explicitNone: boolean;
  binding: ToneBinding | null;
  instruction: string;
}

export const PageElementSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    key: DomainId,
    kind: z.literal("metric"),
    label: DomainText,
    value: z.number().finite(),
  }),
  z.strictObject({
    key: DomainId,
    kind: z.literal("text"),
    label: DomainText,
    value: z.string().max(10000),
  }),
]);
export const PageElementsSchema = z
  .array(PageElementSchema)
  .min(1)
  .max(50)
  .refine(
    (items) => new Set(items.map((item) => item.key)).size === items.length,
    "Duplicate page element key",
  );
export const PageWatchSchema = z.strictObject({
  key: DomainId,
  operator: z.enum(["gt", "lt", "eq"]),
  threshold: z.number().finite(),
  cooldownSeconds: z.number().int().min(0).max(604800),
});
export const PageFields = z.strictObject({
  title: DomainText,
  scopeId: DomainId,
  elements: PageElementsSchema,
  watch: PageWatchSchema.nullable(),
});
export const PageSchema = PageFields.extend({
  id: DomainId,
  ownerId: DomainId,
  version: DomainVersion,
  status: z.enum(["draft", "kept"]),
  paused: z.boolean(),
  routineId: DomainId.nullable(),
});
export const CreatePageSchema = DomainCreate.extend(PageFields.shape);
export const PageIdentitySchema = DomainIdentity.extend({ scopeId: DomainId });
export const ListPageReadingsSchema = PageIdentitySchema.extend({
  afterReadingId: DomainId.optional(),
  limit: z.number().int().positive().optional(),
});
export const PageMutationSchema = DomainMutation.extend({ scopeId: DomainId });
export const PagePatchSchema = PageMutationSchema.extend({
  title: DomainText.optional(),
  elements: z
    .array(
      z.strictObject({
        key: DomainId,
        value: z.union([z.string().max(10000), z.number().finite()]),
      }),
    )
    .max(50)
    .optional(),
  watch: PageWatchSchema.nullable().optional(),
});
export const PageReadingSchema = z.strictObject({
  id: DomainId,
  pageId: DomainId,
  key: DomainId,
  value: z.number().finite(),
  at: DomainTime,
  routineId: DomainId.nullable(),
});
export const WriteReadingSchema = PageReadingSchema.omit({
  routineId: true,
}).extend({
  scopeId: DomainId,
  expectedVersion: DomainVersion,
  routineId: DomainId.optional(),
});
export const RestorePageSchema = PageMutationSchema.extend({
  restoreVersion: DomainVersion,
});
export const PausePageSchema = PageMutationSchema.extend({
  paused: z.boolean(),
});
export const BindPageRoutineSchema = PageMutationSchema.extend({
  routineId: DomainId.nullable(),
});
export const PageAlertSchema = z.strictObject({
  sequence: DomainVersion,
  pageId: DomainId,
  readingId: DomainId,
  at: DomainTime,
  kind: z.literal("page.alert"),
});
export type Page = z.infer<typeof PageSchema>;
export type PageReading = z.infer<typeof PageReadingSchema>;

export const HealthPermissionSchema = z.enum(["health.read", "health.write"]);
export const HealthGrantSchema = z.strictObject({
  id: DomainId,
  ownerId: DomainId,
  actorId: DomainId,
  version: DomainVersion,
  permissions: z.array(HealthPermissionSchema).min(1).max(2),
  revoked: z.boolean(),
});
export const AuthorizeHealthSchema = DomainCreate.extend({
  actorId: DomainId,
  permissions: z.array(HealthPermissionSchema).min(1).max(2),
});
export const IntakeFields = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("water"),
    amount: z.number().min(1).max(3000),
    unit: z.literal("ml"),
    at: DomainTime,
    note: z.string().max(4096),
  }),
  z.strictObject({
    kind: z.literal("protein"),
    amount: z.number().min(0.1).max(200),
    unit: z.literal("g"),
    at: DomainTime,
    note: z.string().max(4096),
  }),
]);
export const IntakeSchema = z.union(
  IntakeFields.options.map((schema) =>
    schema.extend({ id: DomainId, ownerId: DomainId, version: DomainVersion }),
  ),
);
export const CreateIntakeSchema = z.union(
  IntakeFields.options.map((schema) => DomainCreate.extend(schema.shape)),
);
export const UpdateIntakeSchema = DomainMutation.extend({
  amount: z.number().positive().optional(),
  at: DomainTime.optional(),
  note: z.string().max(4096).optional(),
});
export const WorkoutFields = z.strictObject({
  activity: DomainText,
  durationMinutes: z.number().positive().max(1440),
  at: DomainTime,
  note: z.string().max(4096),
});
export const WorkoutSchema = WorkoutFields.extend({
  id: DomainId,
  ownerId: DomainId,
  version: DomainVersion,
});
export const CreateWorkoutSchema = DomainCreate.extend(WorkoutFields.shape);
export const UpdateWorkoutSchema = DomainMutation.extend(WorkoutFields.partial().shape);
export const ProfileFields = z.strictObject({
  birthYear: z.number().int().min(1900).max(2100),
  heightCm: z.number().min(20).max(300),
  note: z.string().max(4096),
});
export const ProfileSchema = ProfileFields.extend({
  id: DomainId,
  ownerId: DomainId,
  version: DomainVersion,
});
export const CreateProfileSchema = DomainCreate.extend(ProfileFields.shape);
export const UpdateProfileSchema = DomainMutation.extend(ProfileFields.partial().shape);
export const HealthNoticeSchema = z.strictObject({
  sequence: DomainVersion,
  entityId: DomainId,
  kind: z.enum(["intake", "workout", "profile"]),
  action: z.enum(["created", "updated", "removed"]),
  version: DomainVersion,
  at: DomainTime,
});
export type HealthGrant = z.infer<typeof HealthGrantSchema>;
export type Intake = z.infer<typeof IntakeSchema>;
export type Workout = z.infer<typeof WorkoutSchema>;
export type HealthProfile = z.infer<typeof ProfileSchema>;

// --- Agent behavior (gap 10): authoritative state, prompt fragments, routine/watch, Codex goals ---

/** Authoritative task state supplied by the parent task service; never persisted by this module. */
export const AuthoritativeTaskSchema = z.strictObject({
  id: DomainId,
  ownerId: DomainId,
  managerId: DomainId.nullable(),
  state: z.enum(["planned", "running", "waiting", "done", "canceled"]),
  progress: z.number().min(0).max(1),
  doneAt: DomainTime.nullable(),
  waitReason: z.string().max(2000).nullable(),
});
export type AuthoritativeTask = z.infer<typeof AuthoritativeTaskSchema>;

/** Authoritative Agent state supplied by the parent Agent service; never persisted by this module. */
export const AuthoritativeAgentSchema = z.strictObject({
  id: DomainId,
  ownerId: DomainId,
  managerId: DomainId.nullable(),
  releasedAt: DomainTime.nullable(),
  dismissedAt: DomainTime.nullable(),
  sessionId: DomainId.nullable(),
  goalSync: z.boolean(),
});
export type AuthoritativeAgent = z.infer<typeof AuthoritativeAgentSchema>;

export const GoalAuthoritySchema = z.strictObject({
  goalId: DomainId,
  ownerId: DomainId,
  taskId: DomainId.nullable(),
  agentId: DomainId.nullable(),
  missingTask: z.boolean(),
  missingAgent: z.boolean(),
  crossOwner: z.boolean(),
  authoritative: z.boolean(),
  state: GoalStateSchema,
  progress: z.number().min(0).max(1),
  managerId: DomainId.nullable(),
});
export type GoalAuthority = z.infer<typeof GoalAuthoritySchema>;

export const AuthorityReportSchema = z.strictObject({
  ownerId: DomainId,
  goals: z.array(GoalAuthoritySchema),
  active: z.number().int().nonnegative(),
  waiting: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  progress: z.number().min(0).max(1),
});
export type AuthorityReport = z.infer<typeof AuthorityReportSchema>;

export const PromptContextSchema = z.strictObject({
  facts: z.string(),
  rules: z.string(),
  tone: z.string(),
  toneExplicitNone: z.boolean(),
  directions: z.array(
    z.strictObject({
      id: DomainId,
      title: DomainText,
      managerId: DomainId.nullable(),
    }),
  ),
});
export type PromptContext = z.infer<typeof PromptContextSchema>;

export const RoutineRunSchema = z.strictObject({
  routineId: DomainId,
  readingId: DomainId,
  at: DomainTime.optional(),
});
export const RoutineRunResultSchema = z.strictObject({
  routineId: DomainId,
  pageId: DomainId,
  readingId: DomainId,
  at: DomainTime,
  alerts: z.array(PageAlertSchema),
});
export type RoutineRunResult = z.infer<typeof RoutineRunResultSchema>;

export const PageWatchStateSchema = z.strictObject({
  pageId: DomainId,
  title: DomainText,
  key: DomainId,
  operator: z.enum(["gt", "lt", "eq"]),
  threshold: z.number().finite(),
  value: z.number().nullable(),
  tripped: z.boolean(),
  lastAlertAt: DomainTime.nullable(),
});
export type PageWatchState = z.infer<typeof PageWatchStateSchema>;

export const CodexGoalSyncSchema = z.strictObject({
  goalId: DomainId,
  agentId: DomainId,
  waiting: z.boolean(),
  generation: z.string(),
});
export type CodexGoalSync = z.infer<typeof CodexGoalSyncSchema>;

export const ExportDomainSchema = DomainIdentity.extend({
  source: z.enum(["direction", "book", "tone", "page"]),
  format: z.enum(["docx", "xlsx"]),
  scopeId: DomainId.optional(),
  role: DomainId.optional(),
  history: z.boolean().default(false),
});
export interface DomainExport {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
  sha256: string;
}
export const PersonalDomainMethodSchema = z.enum([
  "directions.create",
  "directions.get",
  "directions.list",
  "directions.update",
  "directions.remove",
  "directions.succeed",
  "directions.createGoal",
  "directions.getGoal",
  "directions.goals",
  "directions.updateGoal",
  "directions.removeGoal",
  "directions.tree",
  "directions.events",
  "books.create",
  "books.get",
  "books.list",
  "books.update",
  "books.remove",
  "books.writeFact",
  "books.getFact",
  "books.facts",
  "books.withdrawFact",
  "books.renderFacts",
  "books.writeRule",
  "books.getRule",
  "books.rules",
  "books.ruleHistory",
  "books.updateRule",
  "books.removeRule",
  "books.renderRules",
  "books.reviewDue",
  "tones.create",
  "tones.get",
  "tones.list",
  "tones.update",
  "tones.remove",
  "tones.bind",
  "tones.bindings",
  "tones.unbind",
  "tones.resolve",
  "pages.create",
  "pages.get",
  "pages.list",
  "pages.keep",
  "pages.patch",
  "pages.restore",
  "pages.history",
  "pages.pause",
  "pages.bindRoutine",
  "pages.writeReading",
  "pages.readings",
  "pages.alerts",
  "pages.remove",
  "health.authorize",
  "health.grants",
  "health.revoke",
  "health.createIntake",
  "health.getIntake",
  "health.listIntakes",
  "health.updateIntake",
  "health.removeIntake",
  "health.createWorkout",
  "health.getWorkout",
  "health.listWorkouts",
  "health.updateWorkout",
  "health.removeWorkout",
  "health.createProfile",
  "health.getProfile",
  "health.updateProfile",
  "health.removeProfile",
  "health.summary",
  "health.notifications",
  "health.tombstones",
  "authority.validate",
  "authority.aggregate",
  "authority.takeover",
  "context",
  "runRoutine",
  "watch",
  "export",
]);
export type PersonalDomainMethod = z.infer<typeof PersonalDomainMethodSchema>;
