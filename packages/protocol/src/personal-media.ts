import { z } from "zod";

export const MediaIdSchema = z.string().min(1).max(200);
export const MediaRevisionSchema = z.number().int().nonnegative();
export const MediaTimeSchema = z.iso.datetime({ offset: true });
export const MediaDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const MediaTimezoneSchema = z.string().min(1).max(100);
export const MediaListSchema = z.object({
  ownerId: MediaIdSchema,
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(100000).optional(),
});
export const MediaMutationSchema = z.object({
  ownerId: MediaIdSchema,
  id: MediaIdSchema,
  expectedRevision: MediaRevisionSchema,
});
export const MediaBaseSchema = z.object({
  ownerId: MediaIdSchema,
  id: MediaIdSchema,
  revision: MediaRevisionSchema,
  deleted: z.boolean(),
  updatedAt: MediaTimeSchema,
});
export const CreateRecordingSchema = z.object({
  ownerId: MediaIdSchema,
  id: MediaIdSchema,
  title: z.string().min(1).max(1000),
  kind: z.enum(["meeting", "note", "day"]),
  startedAt: MediaTimeSchema,
});
export const RecordingSegmentSchema = z
  .object({
    sequence: z.number().int().min(0).max(100000),
    startMs: z.number().int().min(0).max(172800000),
    endMs: z.number().int().positive().max(172800000),
    mime: z.enum(["audio/pcm", "audio/wav", "audio/mp4", "audio/ogg", "video/mp4"]),
    text: z.string().max(20000).optional(),
    speakerId: MediaIdSchema.optional(),
  })
  .refine((v) => v.endMs > v.startMs, {
    message: "Segment end must follow start",
  });
export const RecordingAckSchema = z.object({
  sequence: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive(),
  revision: MediaRevisionSchema,
});
export const TranscriptLineSchema = z.object({
  sequence: z.number().int().nonnegative(),
  text: z.string().max(20000),
  speakerId: MediaIdSchema.optional(),
});
export const SpeakerSchema = z.object({
  id: MediaIdSchema,
  name: z.string().min(1).max(300),
});
export const MeetingMaterialSchema = z.object({
  id: MediaIdSchema,
  kind: z.enum(["document", "image", "link", "file"]),
  title: z.string().min(1).max(1000),
  url: z
    .string()
    .url()
    .max(2000)
    .regex(/^https:\/\//)
    .optional(),
  sharer: z.string().max(300).optional(),
  atMs: z.number().int().min(0).max(172800000).optional(),
  text: z.string().max(30000).optional(),
});
export const MinutesCitationSchema = z
  .object({
    sequence: z.number().int().nonnegative().optional(),
    materialId: MediaIdSchema.optional(),
    atMs: z.number().int().min(0).max(172800000).optional(),
  })
  .refine((v) => v.sequence !== undefined || v.materialId !== undefined, {
    message: "Citation needs a transcript or material",
  });
const minutesPointSchema = z.object({
  text: z.string().min(1).max(2000),
  who: z.string().max(300).optional(),
  citations: z.array(MinutesCitationSchema).max(100),
});
export const StructuredMinutesActionSchema = z.object({
  id: MediaIdSchema,
  what: z.string().min(1).max(2000),
  owner: z.string().max(300).optional(),
  deadline: z.string().max(300).optional(),
  dueDate: MediaDateSchema.optional(),
  citations: z.array(MinutesCitationSchema).max(100),
});
export const RecordingSchema = MediaBaseSchema.extend({
  title: z.string().min(1).max(1000),
  kind: z.enum(["meeting", "note", "day"]),
  startedAt: MediaTimeSchema,
  state: z.enum(["recording", "paused", "stopped", "final"]),
  textRevision: MediaRevisionSchema,
  bookmarks: z
    .array(
      z.object({
        positionMs: z.number().int().min(0).max(172800000),
        label: z.string().max(500),
      }),
    )
    .max(500),
  speakers: z.array(SpeakerSchema).max(100),
  finalLines: z.array(TranscriptLineSchema).max(5000),
  materials: z.array(MeetingMaterialSchema).max(100).optional(),
});
export const SetRecordingMaterialsSchema = MediaMutationSchema.extend({
  materials: z.array(MeetingMaterialSchema).max(100),
});
export const RecordingControlSchema = MediaMutationSchema.extend({
  operation: z.enum(["pause", "resume", "stop"]),
});
export const RecordingBookmarkSchema = MediaMutationSchema.extend({
  positionMs: z.number().int().min(0).max(172800000),
  label: z.string().max(500),
});
export const FinalizeRecordingSchema = MediaMutationSchema.extend({
  lines: z.array(TranscriptLineSchema).max(5000),
  speakers: z.array(SpeakerSchema).max(100),
});
export const UpdateRecordingSchema = MediaMutationSchema.extend({
  title: z.string().min(1).max(1000),
});
export const SaveMinutesSchema = MediaMutationSchema.extend({
  title: z.string().min(1).max(1000),
  summary: z.string().max(30000),
  citations: z.array(z.number().int().nonnegative()).max(5000),
  actions: z.array(z.string().min(1).max(2000)).max(100),
  structuredActions: z.array(StructuredMinutesActionSchema).max(100).optional(),
  points: z.array(minutesPointSchema).max(100).optional(),
  decisions: z.array(minutesPointSchema).max(100).optional(),
  openQuestions: z.array(minutesPointSchema).max(100).optional(),
  references: z.array(MeetingMaterialSchema).max(100).optional(),
});
export const MinutesSchema = SaveMinutesSchema.omit({
  expectedRevision: true,
}).extend({
  version: z.number().int().positive(),
  sourceTextRevision: MediaRevisionSchema,
  createdAt: MediaTimeSchema,
});
export const MediaSyncSchema = z.object({
  ownerId: MediaIdSchema,
  after: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(100).optional(),
});
export const ReviewCitationSchema = z.object({
  recordingId: MediaIdSchema,
  sequence: z.number().int().nonnegative(),
});
export const ReviewNoteSchema = z.object({
  summary: z.string().max(20000),
  citations: z.array(ReviewCitationSchema).max(500),
  actions: z.array(z.string().min(1).max(2000)).max(100),
});
export const DayReviewInputSchema = z.object({
  ownerId: MediaIdSchema,
  date: MediaDateSchema,
  timezone: MediaTimezoneSchema,
});
export const ReviewTodoSchema = z.object({
  id: MediaIdSchema,
  title: z.string().min(1).max(2000),
  state: z.enum(["open", "done", "canceled"]),
  project: z.string().max(300).optional(),
  createdAt: MediaTimeSchema,
  updatedAt: MediaTimeSchema,
  closedAt: MediaTimeSchema.optional(),
});
export const AssistantRhythmMessageSchema = z.object({ id: MediaIdSchema, at: MediaTimeSchema });
export const ReviewPageSchema = z.object({
  kind: z.enum(["summary", "stuck", "effort", "rhythm"]),
  measures: z
    .object({
      completed: z.number().int().nonnegative(),
      created: z.number().int().nonnegative(),
      messages: z.number().int().nonnegative(),
    })
    .optional(),
  items: z.array(ReviewTodoSchema).max(100).optional(),
  bars: z
    .array(z.object({ project: z.string().max(300), count: z.number().int().nonnegative() }))
    .max(100)
    .optional(),
  days: z
    .array(
      z.object({
        date: MediaDateSchema,
        hours: z.array(z.number().int().nonnegative()).length(24),
      }),
    )
    .max(7)
    .optional(),
});
export const ReviewDigestSchema = z.object({
  date: MediaDateSchema,
  signature: z.string().max(64),
  note: ReviewNoteSchema,
});
export const ReviewSchema = MediaBaseSchema.extend({
  kind: z.enum(["day", "week"]),
  date: MediaDateSchema,
  timezone: MediaTimezoneSchema,
  from: MediaTimeSchema,
  to: MediaTimeSchema,
  state: z.enum(["ready", "stale"]),
  summary: z.string().max(30000),
  blocks: z
    .array(
      z.object({
        key: z.string().max(300),
        signature: z.string().max(64),
        note: ReviewNoteSchema,
      }),
    )
    .max(100),
  gaps: z.array(z.object({ from: MediaTimeSchema, to: MediaTimeSchema })).max(5000),
  sources: z
    .array(
      z.object({
        id: MediaIdSchema,
        status: z.enum(["ok", "off", "failed"]),
        detail: z.string().max(2000).optional(),
      }),
    )
    .max(100),
  actions: z
    .array(
      z.object({
        id: MediaIdSchema,
        title: z.string().max(2000),
        status: z.enum(["proposed", "claiming", "confirmed", "unknown"]),
        receiptId: MediaIdSchema.optional(),
      }),
    )
    .max(100),
  fingerprint: z.string().max(64),
  pages: z.array(ReviewPageSchema).max(4).optional(),
  digests: z.array(ReviewDigestSchema).max(7).optional(),
});
export const ReviewScheduleSchema = z.object({
  ownerId: MediaIdSchema,
  id: MediaIdSchema,
  date: MediaDateSchema,
  timezone: MediaTimezoneSchema,
  localTime: z.string().regex(/^\d{2}:\d{2}$/),
  durationMinutes: z.number().int().min(1).max(120),
  reviewId: MediaIdSchema,
});
export const UrgentRuleSchema = z
  .object({
    ownerId: MediaIdSchema,
    id: MediaIdSchema,
    enabled: z.boolean(),
    timezone: MediaTimezoneSchema,
    minSeverity: z.number().int().min(0).max(10),
    maxAttempts: z.number().int().min(1).max(5),
    dailyLimit: z.number().int().min(1).max(20),
    spacingMs: z.number().int().min(1000).max(86400000),
    ringTimeoutMs: z.number().int().min(1000).max(300000).optional(),
    quietStartHour: z.number().int().min(0).max(23).optional(),
    quietEndHour: z.number().int().min(0).max(23).optional(),
  })
  .refine((v) => (v.quietStartHour === undefined) === (v.quietEndHour === undefined), {
    message: "Both quiet hours are required",
  });
export const CreateUrgentCallSchema = z.object({
  ownerId: MediaIdSchema,
  id: MediaIdSchema,
  key: MediaIdSchema,
  ruleId: MediaIdSchema,
  severity: z.number().int().min(0).max(10),
  title: z.string().min(1).max(1000),
});
export const UrgentCallSchema = MediaBaseSchema.extend({
  key: MediaIdSchema,
  ruleId: MediaIdSchema,
  title: z.string().max(1000),
  severity: z.number().int(),
  state: z.enum([
    "pending",
    "dispatching",
    "ringing",
    "picked_up",
    "fallback",
    "completed",
    "canceled",
    "suppressed",
    "unknown",
  ]),
  attempts: z.number().int().nonnegative(),
  nextAt: MediaTimeSchema,
  dayKey: z.string().max(20),
  pickupDeviceId: MediaIdSchema.optional(),
  fallbackState: z.enum(["none", "claiming", "sent", "unknown"]),
  error: z.string().max(2000).optional(),
  externalId: MediaIdSchema.optional(),
  lastAttemptAt: MediaTimeSchema.optional(),
  lastOutcome: z
    .enum(["missed", "declined", "ring_timeout", "answered", "failed", "unavailable"])
    .optional(),
});
export const UrgentCallEventSchema = z.object({
  ownerId: MediaIdSchema,
  id: MediaIdSchema,
  eventId: MediaIdSchema,
  attempt: z.number().int().positive(),
  externalId: MediaIdSchema,
  outcome: z.enum(["missed", "declined", "ring_timeout", "answered", "failed"]),
});
export const SubscriptionGroupBySchema = z.enum(["thing", "thread", "source"]);
export const SubscriptionDestinationsSchema = z.object({ inbox: z.boolean(), kb: z.boolean() });
export const RecipePathSchema = z
  .string()
  .max(500)
  .regex(/^\$(?:\.[A-Za-z_][A-Za-z0-9_-]*|\[\d+\])*$/);
export const SubscriptionRecipeSchema = z
  .object({
    mode: z.enum(["items", "snapshot", "things"]),
    tool: z.string().min(1).max(100),
    args: z.record(z.string().max(100), z.unknown()),
    itemsPath: RecipePathSchema,
    fields: z.object({
      id: RecipePathSchema.optional(),
      title: RecipePathSchema,
      body: RecipePathSchema.optional(),
      time: RecipePathSchema.optional(),
      attachments: RecipePathSchema.optional(),
      sourceId: RecipePathSchema.optional(),
      sourceItemId: RecipePathSchema.optional(),
      threadId: RecipePathSchema.optional(),
      thingId: RecipePathSchema.optional(),
      read: RecipePathSchema.optional(),
      settled: RecipePathSchema.optional(),
    }),
    groupBy: SubscriptionGroupBySchema.optional(),
    cursorArg: z.string().min(1).max(100).optional(),
    nextCursorPath: RecipePathSchema.optional(),
    sinceArg: z.string().min(1).max(100).optional(),
  })
  .refine((v) => !!v.cursorArg === !!v.nextCursorPath, {
    message: "Cursor argument and path must be paired",
  })
  .refine((v) => v.mode !== "things" || !!v.fields.id, {
    message: "Things recipes require stable item IDs",
  });
export const AttachmentSchema = z.object({
  id: MediaIdSchema,
  mime: z.enum([
    "video/mp4",
    "audio/mp4",
    "audio/ogg",
    "image/jpeg",
    "image/png",
    "application/pdf",
  ]),
  url: z
    .string()
    .url()
    .max(2000)
    .regex(/^https:\/\//),
  title: z.string().max(500).optional(),
});
export const SubscriptionItemSchema = z.object({
  id: MediaIdSchema,
  title: z.string().min(1).max(2000),
  body: z.string().max(30000),
  time: MediaTimeSchema,
  attachments: z.array(AttachmentSchema).max(20),
  sourceId: MediaIdSchema.optional(),
  sourceItemId: MediaIdSchema.optional(),
  threadId: MediaIdSchema.optional(),
  thingId: MediaIdSchema.optional(),
  read: z.boolean().optional(),
  settled: z.boolean().optional(),
});
export const SetSubscriptionItemStateSchema = z
  .object({
    ownerId: MediaIdSchema,
    id: MediaIdSchema,
    itemId: MediaIdSchema,
    signature: z.string().regex(/^[a-f0-9]{64}$/),
    read: z.boolean().optional(),
    settled: z.boolean().optional(),
  })
  .refine((v) => v.read !== undefined || v.settled !== undefined, {
    message: "Item state required",
  });
export const SubscriptionDestinationHealthSchema = z.object({
  id: MediaIdSchema,
  signature: z.string().max(64),
  destination: z.enum(["inbox", "kb"]),
  status: z.enum(["pending", "claiming", "done", "unknown"]),
  receiptId: MediaIdSchema.optional(),
});
export const SubscriptionGroupSchema = z.object({
  key: MediaIdSchema,
  items: z.array(SubscriptionItemSchema).max(100),
});
export const CreateSubscriptionSchema = z
  .object({
    ownerId: MediaIdSchema,
    id: MediaIdSchema,
    sourceId: MediaIdSchema,
    mode: z.enum(["poll", "push"]),
    recipe: SubscriptionRecipeSchema.optional(),
    intervalMs: z.number().int().min(1000).max(604800000).optional(),
    enabled: z.boolean(),
    groupBy: SubscriptionGroupBySchema.optional(),
    destinations: SubscriptionDestinationsSchema.optional(),
  })
  .refine((v) => (v.mode === "poll" ? !!v.recipe && !!v.intervalMs : !v.recipe && !v.intervalMs), {
    message: "Poll needs recipe/interval; push forbids them",
  });
export const SubscriptionSchema = MediaBaseSchema.extend({
  sourceId: MediaIdSchema,
  groupBy: SubscriptionGroupBySchema.optional(),
  destinations: SubscriptionDestinationsSchema.optional(),
  mode: z.enum(["poll", "push"]),
  recipe: SubscriptionRecipeSchema.optional(),
  intervalMs: z.number().int().positive().optional(),
  enabled: z.boolean(),
  health: z.enum(["idle", "running", "healthy", "backoff", "needs_recipe", "unknown"]),
  failures: z.number().int().nonnegative(),
  nextAt: MediaTimeSchema,
  cursor: z.string().max(2000).optional(),
  seenCursors: z.array(z.string().max(2000)).max(100),
  pages: z.number().int().nonnegative(),
  sinceAt: MediaTimeSchema,
  runId: MediaIdSchema.optional(),
  lastSuccessAt: MediaTimeSchema.optional(),
  error: z.string().max(2000).optional(),
  cycleStartedAt: MediaTimeSchema.optional(),
});
export type Recording = z.infer<typeof RecordingSchema>;
export type RecordingSegment = z.infer<typeof RecordingSegmentSchema>;
export type RecordingAck = z.infer<typeof RecordingAckSchema>;
export type TranscriptLine = z.infer<typeof TranscriptLineSchema>;
export type Minutes = z.infer<typeof MinutesSchema>;
export type Review = z.infer<typeof ReviewSchema>;
export type ReviewNote = z.infer<typeof ReviewNoteSchema>;
export type UrgentCall = z.infer<typeof UrgentCallSchema>;
export type UrgentRule = z.infer<typeof UrgentRuleSchema>;
export type Subscription = z.infer<typeof SubscriptionSchema>;
export type SubscriptionItem = z.infer<typeof SubscriptionItemSchema>;
export type SubscriptionRecipe = z.infer<typeof SubscriptionRecipeSchema>;
export type MediaMutation = z.infer<typeof MediaMutationSchema>;

export const MediaGetSchema = z.object({
  ownerId: MediaIdSchema,
  id: MediaIdSchema,
});
export const MediaChildListSchema = MediaListSchema.extend({
  id: MediaIdSchema,
});
export const AppendRecordingSchema = MediaMutationSchema.extend({
  segment: RecordingSegmentSchema,
  bytesBase64: z
    .string()
    .min(4)
    .max(1398104)
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
});
export const ReadRecordingSchema = MediaGetSchema.extend({
  sequence: z.number().int().nonnegative().max(100000),
  offset: z.number().int().nonnegative().max(16777216),
  length: z.number().int().min(1).max(1048576),
});
export const ReadRecordingResultSchema = z.object({
  bytesBase64: z.string().max(1398104),
  totalBytes: z.number().int().nonnegative(),
  eof: z.boolean(),
});
export const WeekReviewInputSchema = DayReviewInputSchema.extend({
  sourceIds: z.array(MediaIdSchema).max(100),
});
export const EditReviewSchema = MediaMutationSchema.extend({
  summary: z.string().max(30000),
});
export const PushSubscriptionSchema = MediaGetSchema.extend({
  key: MediaIdSchema,
  items: z.array(SubscriptionItemSchema).max(100),
});
export const ScheduleEntitySchema = MediaBaseSchema.extend({
  from: MediaTimeSchema,
  to: MediaTimeSchema,
  reviewId: MediaIdSchema,
  state: z.enum(["claiming", "ready", "unknown"]),
  receiptId: MediaIdSchema.optional(),
  error: z.string().max(2000).optional(),
});
export const UrgentRuleEntitySchema = UrgentRuleSchema.and(MediaBaseSchema);
export const EffectHealthSchema = z.object({
  kind: z.string().max(200),
  key: z.string().max(200),
  requestHash: z.string().max(64),
  status: z.enum(["claiming", "unknown", "done"]),
});
export const MediaSyncResultSchema = z.object({
  cursor: z.number().int().nonnegative(),
  changes: z
    .array(
      z.object({
        sequence: z.number().int().positive(),
        kind: z.string().max(50),
        entityId: MediaIdSchema,
        revision: MediaRevisionSchema,
        deleted: z.boolean(),
        entity: z.unknown(),
      }),
    )
    .max(100),
});
const ReceiptSchema = z.object({ receiptId: MediaIdSchema });
const storedSegmentSchema = z.object({
  segment: RecordingSegmentSchema,
  ack: RecordingAckSchema,
});
const boundedArray = <T extends z.ZodType>(schema: T) => z.array(schema).max(100);

// Parent registry can validate inputs without importing the server or claiming UI support.
export const PersonalMediaRequests = {
  "personal_media.recordings.create": CreateRecordingSchema,
  "personal_media.recordings.sync_create": CreateRecordingSchema.extend({
    key: MediaIdSchema,
  }),
  "personal_media.recordings.get": MediaGetSchema,
  "personal_media.recordings.list": MediaListSchema,
  "personal_media.recordings.update": UpdateRecordingSchema,
  "personal_media.recordings.materials": SetRecordingMaterialsSchema,
  "personal_media.recordings.append": AppendRecordingSchema,
  "personal_media.recordings.segments": MediaChildListSchema,
  "personal_media.recordings.read": ReadRecordingSchema,
  "personal_media.recordings.control": RecordingControlSchema,
  "personal_media.recordings.sync_control": RecordingControlSchema.extend({
    key: MediaIdSchema,
  }),
  "personal_media.recordings.bookmark": RecordingBookmarkSchema,
  "personal_media.recordings.finalize": FinalizeRecordingSchema,
  "personal_media.recordings.edit_transcript": FinalizeRecordingSchema,
  "personal_media.recordings.transcribe": MediaMutationSchema,
  "personal_media.recordings.delete": MediaMutationSchema,
  "personal_media.minutes.save": SaveMinutesSchema,
  "personal_media.minutes.list": MediaChildListSchema,
  "personal_media.minutes.generate": MediaMutationSchema,
  "personal_media.sync": MediaSyncSchema,
  "personal_media.health": MediaListSchema,
  "personal_media.effects.reconcile": z.object({
    ownerId: MediaIdSchema,
    kind: MediaIdSchema,
    key: MediaIdSchema,
  }),
  "personal_media.reviews.get": MediaGetSchema,
  "personal_media.reviews.list": MediaListSchema,
  "personal_media.reviews.day": DayReviewInputSchema,
  "personal_media.reviews.week": WeekReviewInputSchema,
  "personal_media.reviews.update": EditReviewSchema,
  "personal_media.reviews.delete": MediaMutationSchema,
  "personal_media.reviews.confirm_action": MediaMutationSchema.extend({
    actionId: MediaIdSchema,
  }),
  "personal_media.reviews.voice": MediaMutationSchema,
  "personal_media.reviews.schedule": ReviewScheduleSchema,
  "personal_media.schedules.create": ReviewScheduleSchema,
  "personal_media.schedules.get": MediaGetSchema,
  "personal_media.schedules.list": MediaListSchema,
  "personal_media.schedules.delete": MediaMutationSchema,
  "personal_media.rules.create": UrgentRuleSchema,
  "personal_media.rules.get": MediaGetSchema,
  "personal_media.rules.list": MediaListSchema,
  "personal_media.rules.update": UrgentRuleSchema.and(MediaMutationSchema),
  "personal_media.rules.delete": MediaMutationSchema,
  "personal_media.calls.create": CreateUrgentCallSchema,
  "personal_media.calls.get": MediaGetSchema,
  "personal_media.calls.list": MediaListSchema,
  "personal_media.calls.dispatch": MediaGetSchema,
  "personal_media.calls.event": UrgentCallEventSchema,
  "personal_media.calls.reconcile": MediaMutationSchema,
  "personal_media.calls.pickup": MediaMutationSchema.extend({
    deviceId: MediaIdSchema,
  }),
  "personal_media.calls.cancel": MediaMutationSchema,
  "personal_media.calls.delete": MediaMutationSchema,
  "personal_media.subscriptions.create": CreateSubscriptionSchema,
  "personal_media.subscriptions.get": MediaGetSchema,
  "personal_media.subscriptions.list": MediaListSchema,
  "personal_media.subscriptions.update": CreateSubscriptionSchema.and(MediaMutationSchema),
  "personal_media.subscriptions.delete": MediaMutationSchema,
  "personal_media.subscriptions.poll": MediaGetSchema,
  "personal_media.subscriptions.push": PushSubscriptionSchema,
  "personal_media.subscriptions.items": MediaChildListSchema,
  "personal_media.subscriptions.groups": MediaChildListSchema,
  "personal_media.subscriptions.item_state": SetSubscriptionItemStateSchema,
  "personal_media.subscriptions.destination_health": MediaChildListSchema,
  "personal_media.subscriptions.deliver": MediaGetSchema.extend({
    limit: z.number().int().min(1).max(100).optional(),
  }),
  "personal_media.subscriptions.recover_poll": MediaMutationSchema,
  "personal_media.subscriptions.delivery_health": MediaChildListSchema,
  "personal_media.subscriptions.reconcile_deliveries": MediaGetSchema.extend({
    limit: z.number().int().min(1).max(100).optional(),
  }),
} as const;

export const PersonalMediaResponses = {
  "personal_media.recordings.create": RecordingSchema,
  "personal_media.recordings.sync_create": RecordingSchema,
  "personal_media.recordings.get": RecordingSchema,
  "personal_media.recordings.list": boundedArray(RecordingSchema),
  "personal_media.recordings.update": RecordingSchema,
  "personal_media.recordings.materials": RecordingSchema,
  "personal_media.recordings.append": RecordingAckSchema,
  "personal_media.recordings.segments": boundedArray(storedSegmentSchema),
  "personal_media.recordings.read": ReadRecordingResultSchema,
  "personal_media.recordings.control": RecordingSchema,
  "personal_media.recordings.sync_control": RecordingSchema,
  "personal_media.recordings.bookmark": RecordingSchema,
  "personal_media.recordings.finalize": RecordingSchema,
  "personal_media.recordings.edit_transcript": RecordingSchema,
  "personal_media.recordings.transcribe": RecordingSchema,
  "personal_media.recordings.delete": RecordingSchema,
  "personal_media.minutes.save": MinutesSchema,
  "personal_media.minutes.list": boundedArray(MinutesSchema),
  "personal_media.minutes.generate": MinutesSchema,
  "personal_media.sync": MediaSyncResultSchema,
  "personal_media.health": boundedArray(EffectHealthSchema),
  "personal_media.effects.reconcile": EffectHealthSchema,
  "personal_media.reviews.get": ReviewSchema,
  "personal_media.reviews.list": boundedArray(ReviewSchema),
  "personal_media.reviews.day": ReviewSchema,
  "personal_media.reviews.week": ReviewSchema,
  "personal_media.reviews.update": ReviewSchema,
  "personal_media.reviews.delete": ReviewSchema,
  "personal_media.reviews.confirm_action": ReviewSchema,
  "personal_media.reviews.voice": ReceiptSchema,
  "personal_media.reviews.schedule": ScheduleEntitySchema,
  "personal_media.schedules.create": ScheduleEntitySchema,
  "personal_media.schedules.get": ScheduleEntitySchema,
  "personal_media.schedules.list": boundedArray(ScheduleEntitySchema),
  "personal_media.schedules.delete": ScheduleEntitySchema,
  "personal_media.rules.create": UrgentRuleEntitySchema,
  "personal_media.rules.get": UrgentRuleEntitySchema,
  "personal_media.rules.list": boundedArray(UrgentRuleEntitySchema),
  "personal_media.rules.update": UrgentRuleEntitySchema,
  "personal_media.rules.delete": UrgentRuleEntitySchema,
  "personal_media.calls.create": UrgentCallSchema,
  "personal_media.calls.get": UrgentCallSchema,
  "personal_media.calls.list": boundedArray(UrgentCallSchema),
  "personal_media.calls.dispatch": UrgentCallSchema,
  "personal_media.calls.event": UrgentCallSchema,
  "personal_media.calls.reconcile": UrgentCallSchema,
  "personal_media.calls.pickup": UrgentCallSchema,
  "personal_media.calls.cancel": UrgentCallSchema,
  "personal_media.calls.delete": UrgentCallSchema,
  "personal_media.subscriptions.create": SubscriptionSchema,
  "personal_media.subscriptions.get": SubscriptionSchema,
  "personal_media.subscriptions.list": boundedArray(SubscriptionSchema),
  "personal_media.subscriptions.update": SubscriptionSchema,
  "personal_media.subscriptions.delete": SubscriptionSchema,
  "personal_media.subscriptions.poll": SubscriptionSchema,
  "personal_media.subscriptions.push": SubscriptionSchema,
  "personal_media.subscriptions.items": boundedArray(SubscriptionItemSchema),
  "personal_media.subscriptions.groups": boundedArray(SubscriptionGroupSchema),
  "personal_media.subscriptions.item_state": SubscriptionItemSchema,
  "personal_media.subscriptions.destination_health": boundedArray(
    SubscriptionDestinationHealthSchema,
  ),
  "personal_media.subscriptions.deliver": boundedArray(
    z.object({ id: MediaIdSchema, status: z.enum(["done", "unknown"]) }),
  ),
  "personal_media.subscriptions.recover_poll": SubscriptionSchema,
  "personal_media.subscriptions.delivery_health": boundedArray(
    z.object({
      id: MediaIdSchema,
      signature: z.string().max(64),
      status: z.enum(["pending", "claiming", "done", "unknown"]),
    }),
  ),
  "personal_media.subscriptions.reconcile_deliveries": z.number().int().min(0).max(100),
} as const satisfies Record<keyof typeof PersonalMediaRequests, z.ZodType>;
export type PersonalMediaMethod = keyof typeof PersonalMediaRequests;
export type PersonalMediaInput<M extends PersonalMediaMethod> = Omit<
  z.input<(typeof PersonalMediaRequests)[M]>,
  "ownerId"
>;
export type PersonalMediaOutput<M extends PersonalMediaMethod> = z.output<
  (typeof PersonalMediaResponses)[M]
>;
