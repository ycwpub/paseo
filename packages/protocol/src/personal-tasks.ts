import { z } from "zod";

export const PersonalTaskStateSchema = z.enum([
  "draft",
  "ready",
  "running",
  "waiting_user",
  "waiting_external",
  "review",
  "completed",
  "canceled",
]);
export const PersonalTaskIdSchema = z.string().trim().min(1).max(200);
export const PersonalTaskRevisionSchema = z.number().int().positive();
export const PersonalTaskTimeSchema = z.iso.datetime({ offset: true });
export const PersonalTaskPrioritySchema = z.enum(["low", "normal", "high", "urgent"]);
export const PersonalTaskDependencySchema = z.object({
  kind: z.enum(["after", "part_of"]),
  todoId: PersonalTaskIdSchema,
});

export const CreatePersonalTodoSchema = z.object({
  ownerId: PersonalTaskIdSchema,
  title: z.string().trim().min(1).max(2000),
  description: z.string().max(20000).optional(),
  dueAt: PersonalTaskTimeSchema.optional(),
  reminderAt: PersonalTaskTimeSchema.optional(),
  priority: PersonalTaskPrioritySchema.optional(),
  someday: z.boolean().optional(),
  projectId: PersonalTaskIdSchema.optional(),
  assistantId: PersonalTaskIdSchema.optional(),
  inboxItemId: PersonalTaskIdSchema.optional(),
});

export const PersonalTodoSchema = CreatePersonalTodoSchema.extend({
  id: PersonalTaskIdSchema,
  state: PersonalTaskStateSchema,
  revision: PersonalTaskRevisionSchema,
  priority: PersonalTaskPrioritySchema,
  someday: z.boolean(),
  createdAt: PersonalTaskTimeSchema,
  updatedAt: PersonalTaskTimeSchema,
  dependencies: z.array(PersonalTaskDependencySchema).max(100),
  blockedByDependencies: z.boolean(),
  acceptedReviewId: PersonalTaskIdSchema.optional(),
  completionKind: z.enum(["manual", "review"]).optional(),
  activeRunId: PersonalTaskIdSchema.optional(),
  latestRunId: PersonalTaskIdSchema.optional(),
});

export const UpdatePersonalTodoSchema = z.object({
  title: z.string().trim().min(1).max(2000).optional(),
  description: z.string().max(20000).nullable().optional(),
  dueAt: PersonalTaskTimeSchema.nullable().optional(),
  reminderAt: PersonalTaskTimeSchema.nullable().optional(),
  priority: PersonalTaskPrioritySchema.optional(),
  someday: z.boolean().optional(),
  projectId: PersonalTaskIdSchema.nullable().optional(),
  assistantId: PersonalTaskIdSchema.nullable().optional(),
  inboxItemId: PersonalTaskIdSchema.nullable().optional(),
});

export const PersonalTaskEventSchema = z.object({
  sequence: z.number().int().positive(),
  ownerId: PersonalTaskIdSchema,
  entityId: PersonalTaskIdSchema,
  kind: z.string().min(1),
  revision: PersonalTaskRevisionSchema,
  at: PersonalTaskTimeSchema,
  detail: z.record(z.string(), z.unknown()),
});

export const PersonalTaskPlanItemSchema = z.object({
  todoId: PersonalTaskIdSchema,
  expectedRevision: PersonalTaskRevisionSchema,
});
export const CreatePersonalTaskPlanSchema = z.object({
  ownerId: PersonalTaskIdSchema,
  title: z.string().trim().min(1).max(2000),
  items: z.array(PersonalTaskPlanItemSchema).min(1).max(100),
});
export const PersonalTaskPlanSchema = CreatePersonalTaskPlanSchema.extend({
  id: PersonalTaskIdSchema,
  version: PersonalTaskRevisionSchema,
  revision: PersonalTaskRevisionSchema,
  state: z.enum(["draft", "published"]),
  createdAt: PersonalTaskTimeSchema,
  updatedAt: PersonalTaskTimeSchema,
  publishedAt: PersonalTaskTimeSchema.optional(),
});

export const PersonalTaskMutationSchema = z.object({
  ownerId: PersonalTaskIdSchema,
  todoId: PersonalTaskIdSchema,
  expectedRevision: PersonalTaskRevisionSchema,
});
export const LaunchPersonalTaskSchema = PersonalTaskMutationSchema.extend({
  idempotencyKey: PersonalTaskIdSchema,
});
export const UpdatePersonalTodoInputSchema = PersonalTaskMutationSchema.extend({
  patch: UpdatePersonalTodoSchema,
});
export const SetPersonalTaskDependenciesSchema = PersonalTaskMutationSchema.extend({
  dependencies: z.array(PersonalTaskDependencySchema).max(100),
});
export const TransitionPersonalTodoSchema = PersonalTaskMutationSchema.extend({
  state: PersonalTaskStateSchema,
});
export const EditPersonalTaskPlanSchema = z.object({
  ownerId: PersonalTaskIdSchema,
  planId: PersonalTaskIdSchema,
  expectedRevision: PersonalTaskRevisionSchema,
  title: z.string().trim().min(1).max(2000),
  items: z.array(PersonalTaskPlanItemSchema).min(1).max(100),
});
export const PublishPersonalTaskPlanSchema = EditPersonalTaskPlanSchema.pick({
  ownerId: true,
  planId: true,
  expectedRevision: true,
});
export const RecoverPersonalTasksSchema = z.object({
  ownerId: PersonalTaskIdSchema,
  runId: PersonalTaskIdSchema.optional(),
});
export const ListPersonalTaskRunsSchema = z.object({
  ownerId: PersonalTaskIdSchema,
  todoId: PersonalTaskIdSchema.optional(),
  afterRunId: PersonalTaskIdSchema.optional(),
  limit: z.number().int().positive().optional(),
});
export const ClaimPersonalTaskTimesSchema = z.object({
  ownerId: PersonalTaskIdSchema,
  now: PersonalTaskTimeSchema,
  limit: z.number().int().positive().optional(),
});
export const LaunchPersonalTaskPlanSchema = z.object({
  ownerId: PersonalTaskIdSchema,
  planId: PersonalTaskIdSchema,
  version: PersonalTaskRevisionSchema,
  idempotencyKey: PersonalTaskIdSchema,
});
export const PersonalTaskEvidenceSchema = z.object({
  id: PersonalTaskIdSchema,
  kind: z.enum(["artifact", "test", "link", "note"]),
  description: z.string().trim().min(1).max(20000),
  uri: z.string().trim().min(1).max(4000).optional(),
});
export const PersonalTaskAcceptanceSchema = z.object({
  criterion: z.string().trim().min(1).max(2000),
  passed: z.boolean(),
  evidenceIds: z.array(PersonalTaskIdSchema).max(100),
});
export const PersonalTaskRunStatusSchema = z.enum([
  "claimed",
  "running",
  "uncertain",
  "succeeded",
  "failed",
  "parked",
  "taken_over",
  "canceled",
  "superseded",
]);
export const PersonalTaskRunSchema = z.object({
  id: PersonalTaskIdSchema,
  ownerId: PersonalTaskIdSchema,
  todoId: PersonalTaskIdSchema,
  agentId: PersonalTaskIdSchema,
  idempotencyKey: PersonalTaskIdSchema,
  revision: PersonalTaskRevisionSchema,
  todoRevision: PersonalTaskRevisionSchema,
  status: PersonalTaskRunStatusSchema,
  createdAt: PersonalTaskTimeSchema,
  updatedAt: PersonalTaskTimeSchema,
  dispatchedAt: PersonalTaskTimeSchema.optional(),
  finishedAt: PersonalTaskTimeSchema.optional(),
  planId: PersonalTaskIdSchema.optional(),
  planVersion: PersonalTaskRevisionSchema.optional(),
  summary: z.string().max(20000).optional(),
  error: z.string().max(20000).optional(),
  evidence: z.array(PersonalTaskEvidenceSchema).max(100),
  todoSnapshot: PersonalTodoSchema,
});
export const RecordPersonalTaskResultSchema = z.object({
  ownerId: PersonalTaskIdSchema,
  runId: PersonalTaskIdSchema,
  agentId: PersonalTaskIdSchema,
  expectedRevision: PersonalTaskRevisionSchema,
  outcome: z.enum(["succeeded", "failed"]),
  summary: z.string().trim().min(1).max(20000),
  evidence: z.array(PersonalTaskEvidenceSchema).max(100),
});
export const ReviewPersonalTaskSchema = PersonalTaskMutationSchema.extend({
  runId: PersonalTaskIdSchema,
  decision: z.enum(["accept", "rework", "park", "takeover", "cancel"]),
  reason: z.string().trim().min(1).max(20000).optional(),
  acceptance: z.array(PersonalTaskAcceptanceSchema).max(100).optional(),
});
export const PersonalTaskReviewSchema = ReviewPersonalTaskSchema.extend({
  id: PersonalTaskIdSchema,
  runRevision: PersonalTaskRevisionSchema,
  todoRevision: PersonalTaskRevisionSchema,
  at: PersonalTaskTimeSchema,
  acceptance: z.array(PersonalTaskAcceptanceSchema).max(100),
});
export const PersonalTaskControlSchema = PersonalTaskMutationSchema.extend({
  reason: z.string().trim().min(1).max(20000),
});

export type PersonalTaskState = z.infer<typeof PersonalTaskStateSchema>;
export type PersonalTaskDependency = z.infer<typeof PersonalTaskDependencySchema>;
export type CreatePersonalTodo = z.infer<typeof CreatePersonalTodoSchema>;
export type PersonalTodo = z.infer<typeof PersonalTodoSchema>;
export type UpdatePersonalTodo = z.infer<typeof UpdatePersonalTodoSchema>;
export type PersonalTaskEvent = z.infer<typeof PersonalTaskEventSchema>;
export type CreatePersonalTaskPlan = z.infer<typeof CreatePersonalTaskPlanSchema>;
export type PersonalTaskPlan = z.infer<typeof PersonalTaskPlanSchema>;
export type PersonalTaskPlanItem = z.infer<typeof PersonalTaskPlanItemSchema>;
export type LaunchPersonalTask = z.infer<typeof LaunchPersonalTaskSchema>;
export type LaunchPersonalTaskPlan = z.infer<typeof LaunchPersonalTaskPlanSchema>;
export type PersonalTaskEvidence = z.infer<typeof PersonalTaskEvidenceSchema>;
export type PersonalTaskAcceptance = z.infer<typeof PersonalTaskAcceptanceSchema>;
export type PersonalTaskRun = z.infer<typeof PersonalTaskRunSchema>;
export type ListPersonalTaskRuns = z.infer<typeof ListPersonalTaskRunsSchema>;
export type PersonalTaskRunStatus = z.infer<typeof PersonalTaskRunStatusSchema>;
export type RecordPersonalTaskResult = z.infer<typeof RecordPersonalTaskResultSchema>;
export type ReviewPersonalTask = z.infer<typeof ReviewPersonalTaskSchema>;
export type PersonalTaskReview = z.infer<typeof PersonalTaskReviewSchema>;
export type PersonalTaskControl = z.infer<typeof PersonalTaskControlSchema>;
