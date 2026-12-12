import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const text = z.string().trim().min(1);
const stamp = z.string().datetime();
export const taskStateSchema = z.enum([
  "planned",
  "running",
  "review",
  "needs_user",
  "accepted",
  "cancelled",
]);
export const checkSchema = z.object({
  criterion: text,
  met: z.boolean(),
  evidence: z.string().optional(),
});
export const profileSchema = z.object({
  id: text,
  name: text,
  enabled: z.boolean(),
  provider: text,
  cwd: text.optional(),
  thinkingOptionId: z.string().optional(),
  keywords: z.array(text),
});
export const taskRequestSchema = z.object({
  round: z.number().int().positive(),
  messageId: text,
  original: z.object({ title: text, notes: z.string(), doneWhen: z.array(text) }),
  sentPrompt: z.string(),
  acceptedAt: stamp.optional(),
});
export const taskSchema = z.object({
  id: text,
  ownerAgentId: text,
  title: text,
  notes: z.string(),
  doneWhen: z.array(text).min(1),
  state: taskStateSchema,
  round: z.number().int().nonnegative(),
  agentId: text.optional(),
  cwd: text.optional(),
  inheritCwd: z.boolean(),
  profileId: text.optional(),
  adopted: z.boolean(),
  createdAt: stamp,
  updatedAt: stamp,
  startedAt: stamp.optional(),
  runStartedAt: stamp.optional(),
  completedAt: stamp.optional(),
  closedAt: stamp.optional(),
  archivedAt: stamp.optional(),
  restoredAt: stamp.optional(),
  archiveBatchId: text.optional(),
  activeMs: z.number().nonnegative(),
  stopCount: z.number().int().nonnegative(),
  pausedAt: stamp.optional(),
  pauseText: z.string().optional(),
  resumedAt: stamp.optional(),
  lastStopReason: z.enum(["user_stopped", "failed", "interrupted", "timeout"]).optional(),
  releasedAgentId: text.optional(),
  observedTurnId: text.optional(),
  requests: z.array(taskRequestSchema).optional(),
  dispatch: z
    .object({ key: text, text: text, state: z.enum(["prepared", "sent"]), create: z.boolean() })
    .optional(),
  checks: z.array(checkSchema),
});
export const companionSchema = z.object({
  id: text,
  familyId: text,
  generation: z.number().int().positive(),
  agentId: text,
  name: text,
  provider: text,
  cwd: text,
  state: z.enum(["active", "retired", "released", "aborted"]),
  adoptedAt: stamp,
  retiredAt: stamp.optional(),
  predecessorId: text.optional(),
  successorId: text.optional(),
  rounds: z.number().int().nonnegative(),
  compactions: z.number().int().nonnegative(),
  peakAgeScore: z.number().nonnegative(),
  lifeStage: z.enum(["young", "adult", "senior", "elder"]),
});
export const watchSchema = z.object({
  id: text,
  ownerAgentId: text,
  name: text,
  command: text,
  cwd: text,
  mode: z.enum(["once", "repeat"]),
  state: z.enum(["active", "paused", "fired", "expired"]),
  intervalSeconds: z.number().positive(),
  timeoutSeconds: z.number().positive(),
  cooldownSeconds: z.number().nonnegative(),
  expiresAt: stamp.optional(),
  lastRunAt: stamp.optional(),
  lastFireAt: stamp.optional(),
  lastExitCode: z.number().nullable().optional(),
  lastOutput: z.string().optional(),
  fireCount: z.number().int().nonnegative(),
  failCount: z.number().int().nonnegative(),
  createdAt: stamp,
});
export const draftSchema = z.object({
  id: text,
  ownerAgentId: text,
  taskId: text.optional(),
  channel: z.enum(["agent_message", "github_comment", "lark_reply"]),
  target: text,
  body: text,
  payload: z
    .object({
      chat: text.optional(),
      replyTo: text.optional(),
      inThread: z.boolean().optional(),
      at: z.array(text).optional(),
    })
    .optional(),
  state: z.enum(["pending", "sending", "sent", "failed", "discarded", "uncertain"]),
  idempotencyKey: text,
  attempts: z.number().int().nonnegative(),
  createdAt: stamp,
  confirmedAt: stamp.optional(),
  sentAt: stamp.optional(),
  lastError: z.string().optional(),
});
export const metricsSchema = z.object({
  rounds: z.number(),
  compactions: z.number(),
  events: z.number(),
  contextPercent: z.number().optional(),
  openNotes: z.number(),
  closedNotes: z.number(),
  archivedNotes: z.number(),
  uptimeDays: z.number(),
  computedAt: stamp,
});
const thresholdsSchema = z.object({
  tidy: z.number().positive().optional(),
  handoff: z.number().positive().optional(),
});
export const lifecycleConfigSchema = z.object({
  autoMaintenance: z.boolean(),
  autoProposeHandoff: z.boolean(),
  autoFoldClosedNotes: z.boolean(),
  foldClosedAfterHours: z.number().nonnegative(),
  maxAutoRunsPerDay: z.number().int().nonnegative(),
  staleWaitingAfterHours: z.number().positive(),
  staleWaitingSignal: z.boolean().default(true),
  thresholds: z.partialRecord(
    z.enum([
      "rounds",
      "compactions",
      "events",
      "contextPercent",
      "openNotes",
      "closedNotes",
      "archivedNotes",
      "uptimeDays",
    ]),
    thresholdsSchema,
  ),
});
export const defaultLifecycleConfig: z.infer<typeof lifecycleConfigSchema> = {
  autoMaintenance: true,
  autoProposeHandoff: true,
  autoFoldClosedNotes: true,
  foldClosedAfterHours: 12,
  maxAutoRunsPerDay: 2,
  staleWaitingAfterHours: 24,
  staleWaitingSignal: true,
  thresholds: {
    rounds: { tidy: 200, handoff: 600 },
    compactions: { tidy: 3, handoff: 6 },
    events: { tidy: 20000, handoff: 60000 },
    contextPercent: { tidy: 75, handoff: 90 },
    openNotes: { tidy: 15 },
    closedNotes: { tidy: 40 },
    archivedNotes: { tidy: 500 },
    uptimeDays: { tidy: 14, handoff: 45 },
  },
};
export const transferItemSchema = z.object({
  kind: z.enum(["task", "watch", "draft", "chat"]),
  id: text,
  fromAgentId: text,
  toAgentId: text,
  state: z.enum(["pending", "transferred", "skipped"]),
  at: stamp.optional(),
  detail: z.string().optional(),
});
export const handoffSchema = z.object({
  id: text,
  fromCompanionId: text,
  fromAgentId: text,
  toAgentId: text.optional(),
  toCompanionId: text.optional(),
  successorName: text,
  provider: text,
  cwd: text,
  state: z.enum(["proposed", "preparing", "transferring", "completed", "failed", "aborted"]),
  reason: text,
  createdAt: stamp,
  confirmedAt: stamp.optional(),
  completedAt: stamp.optional(),
  error: z.string().optional(),
  package: z
    .object({
      summary: z.string(),
      taskIds: z.array(text),
      watchIds: z.array(text),
      draftIds: z.array(text),
      chatIds: z.array(text),
      fileRefs: z.array(text).default([]),
    })
    .optional(),
  items: z.array(transferItemSchema).default([]),
  retirement: z.enum(["pending", "archived", "failed"]).default("pending"),
  briefing: z
    .object({
      messageId: text.optional(),
      state: z.enum(["pending", "enqueued", "completed", "failed", "interrupted"]),
      enqueuedAt: stamp.optional(),
      completedAt: stamp.optional(),
      turnId: text.optional(),
      summary: z.string().optional(),
      error: z.string().optional(),
    })
    .default({ state: "pending" }),
  steps: z.array(
    z.object({ step: text, at: stamp, ok: z.boolean(), detail: z.string().optional() }),
  ),
});
export const companionStateSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  mainAgentId: text.optional(),
  companions: z.array(companionSchema),
  tasks: z.array(taskSchema),
  watches: z.array(watchSchema),
  drafts: z.array(draftSchema),
  reviews: z.array(
    z.object({
      id: text,
      taskId: text,
      verdict: taskStateSchema,
      checks: z.array(checkSchema),
      note: z.string(),
      createdAt: stamp,
    }),
  ),
  sideChats: z.array(
    z.object({
      id: text,
      ownerAgentId: text,
      agentId: text,
      title: text,
      cwd: text,
      provider: text.optional(),
      thinkingOptionId: text.optional(),
      profileId: text.optional(),
      createdAt: stamp,
      dispatch: z.object({ key: text, text: text, create: z.boolean() }).optional(),
    }),
  ),
  handoffs: z.array(handoffSchema),
  takeovers: z
    .array(
      z.object({
        id: text,
        fromAgentId: text,
        toAgentId: text,
        at: stamp,
        items: z.array(transferItemSchema),
      }),
    )
    .default([]),
  recoveryAudit: z
    .array(
      z.object({
        id: text,
        subjectId: text,
        key: text,
        action: z.enum(["reconstructed", "deferred", "failed", "replayed"]),
        detail: z.string(),
        at: stamp,
        turnId: text.optional(),
        epoch: text.optional(),
        seq: z.number().optional(),
      }),
    )
    .default([]),
  maintenance: z.array(
    z.object({
      id: text,
      agentId: text,
      trigger: z.enum(["auto", "manual"]),
      state: z.enum(["running", "completed", "failed", "interrupted"]),
      createdAt: stamp,
      completedAt: stamp.optional(),
      summary: z.string().optional(),
      error: z.string().optional(),
    }),
  ),
  archiveBatches: z.array(
    z.object({
      id: text,
      source: z.enum(["manual", "maintenance", "handoff", "ttl"]),
      taskIds: z.array(text),
      createdAt: stamp,
      undoneAt: stamp.optional(),
    }),
  ),
  signals: z.array(
    z.object({
      id: text,
      kind: text,
      title: text,
      detail: z.string(),
      taskId: text.optional(),
      createdAt: stamp,
      deliveredAt: stamp.optional(),
    }),
  ),
  processedTurns: z.array(text),
  metrics: metricsSchema.optional(),
  timelineProgress: z
    .object({
      agentId: text,
      epoch: text,
      seq: z.number().int().nonnegative(),
      events: z.number().int().nonnegative(),
      compactions: z.number().int().nonnegative(),
      eventKeys: z.array(z.number()),
      compactionKeys: z.array(z.number()),
    })
    .optional(),
  permissions: z
    .array(z.object({ agentId: text, requestId: text, title: z.string(), createdAt: stamp }))
    .default([]),
  routing: z.object({
    defaultSideCwd: text.optional(),
    defaultProfileId: text.optional(),
    profiles: z.array(profileSchema),
  }),
  lifecycle: lifecycleConfigSchema,
});
export type CompanionState = z.infer<typeof companionStateSchema>;
export type CompanionTask = z.infer<typeof taskSchema>;
export type CompanionWatch = z.infer<typeof watchSchema>;
export type CompanionDraft = z.infer<typeof draftSchema>;
export type CompanionHandoff = z.infer<typeof handoffSchema>;

const taskInput = z.object({
  title: text,
  notes: z.string().default(""),
  doneWhen: z.array(text).min(1),
  cwd: text.optional(),
  inheritCwd: z.boolean().default(false),
  profileId: text.optional(),
});
export const companionCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("main.adopt"), agentId: text, name: text }),
  z.object({ type: z.literal("main.rename"), name: text }),
  z.object({ type: z.literal("main.release"), confirmed: z.boolean() }),
  z.object({ type: z.literal("main.takeover"), fromAgentId: text, confirmed: z.boolean() }),
  z.object({ type: z.literal("agent.archive"), agentId: text }),
  taskInput.extend({ type: z.literal("task.plan") }),
  taskInput.extend({ type: z.literal("task.adopt"), agentId: text }),
  z.object({ type: z.literal("task.start"), taskId: text, consent: z.boolean().default(false) }),
  z.object({
    type: z.literal("task.review"),
    taskId: text,
    verdict: z.enum(["accepted", "rework", "needs_user", "cancelled"]),
    checks: z.array(checkSchema),
    note: z.string().default(""),
  }),
  z.object({ type: z.literal("task.reopen"), taskId: text, consent: z.boolean().default(false) }),
  z.object({ type: z.literal("task.stop"), taskId: text, reason: text.default("用户停止") }),
  z.object({ type: z.literal("task.release"), taskId: text }),
  z.object({ type: z.literal("task.archive"), taskId: text }),
  z.object({ type: z.literal("task.restore"), taskId: text }),
  z.object({ type: z.literal("archive.undo"), batchId: text }),
  z.object({
    type: z.literal("chat.open"),
    title: text,
    text: text,
    cwd: text.optional(),
    inheritCwd: z.boolean().default(false),
    profileId: text.optional(),
  }),
  z.object({ type: z.literal("chat.send"), chatId: text, text: text }),
  z.object({ type: z.literal("routing.set"), routing: companionStateSchema.shape.routing }),
  watchSchema
    .pick({
      name: true,
      command: true,
      cwd: true,
      mode: true,
      intervalSeconds: true,
      timeoutSeconds: true,
      cooldownSeconds: true,
      expiresAt: true,
    })
    .extend({ type: z.literal("watch.create"), confirmed: z.boolean() }),
  z.object({ type: z.literal("watch.run"), watchId: text }),
  z.object({ type: z.literal("watch.state"), watchId: text, state: z.enum(["active", "paused"]) }),
  draftSchema
    .pick({ taskId: true, channel: true, target: true, body: true, payload: true })
    .extend({ type: z.literal("draft.create") }),
  z.object({
    type: z.literal("draft.send"),
    draftId: text,
    confirmed: z.boolean(),
    retryUncertain: z.boolean().default(false),
  }),
  z.object({ type: z.literal("draft.discard"), draftId: text }),
  z.object({ type: z.literal("lifecycle.configure"), config: lifecycleConfigSchema }),
  z.object({ type: z.literal("maintenance.run") }),
  z.object({
    type: z.literal("handoff.propose"),
    reason: text,
    name: text.optional(),
    provider: text.optional(),
    cwd: text.optional(),
  }),
  z.object({ type: z.literal("handoff.confirm"), handoffId: text, confirmed: z.boolean() }),
  z.object({ type: z.literal("handoff.abort"), handoffId: text }),
  z.object({ type: z.literal("handoff.briefing.retry"), handoffId: text, confirmed: z.boolean() }),
  z.object({
    type: z.literal("permission.respond"),
    agentId: text,
    requestId: text,
    decision: z.enum(["allow", "deny"]),
    confirmed: z.boolean(),
  }),
]);
export type CompanionCommand = z.infer<typeof companionCommandSchema>;
export const companionSnapshotRpc = defineRpc({
  name: "companion.snapshot",
  input: z.object({}),
  output: companionStateSchema,
});
export const companionCommandRpc = defineRpc({
  name: "companion.command",
  input: companionCommandSchema,
  output: companionStateSchema,
});

export const petSchema = z.object({
  id: text,
  name: text,
  description: z.string().optional(),
  columns: z.literal(8),
  rows: z.literal(9),
  cellWidth: z.number().int().positive(),
  cellHeight: z.number().int().positive(),
  frameCounts: z.array(z.number().int().min(1).max(8)).length(9),
  mime: z.enum(["image/png", "image/webp"]),
  assetVersion: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  previewMime: z.enum(["image/png", "image/webp"]).optional(),
  previewVersion: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export const petsStateSchema = z.object({ pets: z.array(petSchema), selectedId: text });
export const petsRpc = defineRpc({
  name: "companion.pets",
  input: z.discriminatedUnion("action", [
    z.object({ action: z.literal("list") }),
    z.object({
      action: z.literal("import"),
      archiveBase64: z
        .string()
        .max(34 * 1024 * 1024)
        .optional(),
      filePath: text.optional(),
      confirmed: z.boolean(),
    }),
    z.object({ action: z.literal("select"), id: text }),
    z.object({ action: z.literal("delete"), id: text, confirmed: z.boolean() }),
  ]),
  output: petsStateSchema,
});
export const petAssetRpc = defineRpc({
  name: "companion.pet_asset",
  input: z.object({ id: text, kind: z.enum(["spritesheet", "preview"]).optional() }),
  output: z.object({ dataUri: z.string() }),
});
