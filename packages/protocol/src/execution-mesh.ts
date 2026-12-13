import { z } from "zod";

export const MeshIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export const MeshNodeSchema = z
  .object({
    id: MeshIdSchema,
    principal: MeshIdSchema,
    pin: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    pool: MeshIdSchema,
    platform: z.enum(["darwin", "linux", "win32"]),
    arch: z.enum(["arm64", "x64"]),
    capacity: z.number().int().min(1).max(10000),
    quota: z.number().nonnegative().max(1e12),
    version: z.string().min(1).max(100),
    capabilities: z.array(MeshIdSchema).max(64),
    heartbeatAt: z.number().int().nonnegative(),
    revoked: z.boolean(),
  })
  .strict();
export type MeshNode = z.infer<typeof MeshNodeSchema>;
export const MeshReservationRequestSchema = z
  .object({
    taskId: MeshIdSchema,
    principal: MeshIdSchema,
    pool: MeshIdSchema,
    capabilities: z.array(MeshIdSchema).max(64),
    cost: z.number().nonnegative().max(1e9),
    ttlMs: z.number().int().min(100).max(300000),
  })
  .strict();
export type MeshReservationRequest = z.infer<typeof MeshReservationRequestSchema>;
export const MeshHistoryQuerySchema = z
  .object({
    since: z.number().int().nonnegative().default(0),
    until: z.number().int().nonnegative(),
    limit: z.number().int().min(1).max(500).default(100),
    cursor: z.string().max(2048).optional(),
  })
  .strict()
  .refine((v) => v.until >= v.since, "Invalid history window");
export type MeshHistoryQuery = z.input<typeof MeshHistoryQuerySchema>;
export const MeshHistoryItemSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_#-]{1,128}$/),
    sessionId: MeshIdSchema,
    parentId: MeshIdSchema.optional(),
    at: z.number().int().nonnegative(),
    text: z.string().max(64000),
    deleted: z.boolean().optional(),
  })
  .strict();
export type MeshHistoryItem = z.infer<typeof MeshHistoryItemSchema>;
export const MeshMutationSchema = z
  .object({
    id: MeshIdSchema,
    principal: MeshIdSchema,
    adapter: MeshIdSchema,
    sessionId: MeshIdSchema,
    method: z.enum(["prompt", "cancel", "approve", "takeover"]),
    expectedRevision: z.number().int().nonnegative(),
    params: z.unknown(),
  })
  .strict();
export type MeshMutation = z.infer<typeof MeshMutationSchema>;

export const ResidentSessionSchema = z
  .object({
    sessionId: MeshIdSchema,
    parentId: MeshIdSchema.optional(),
    cwd: z.string().max(4096),
    title: z.string().max(1000),
    busy: z.boolean(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();
export type ResidentSession = z.infer<typeof ResidentSessionSchema>;
export const ResidentSessionListSchema = z
  .object({ sessions: z.array(ResidentSessionSchema).max(128) })
  .strict();
export const ResidentHistoryEventSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_#-]{1,128}$/),
    sessionId: MeshIdSchema,
    parentId: MeshIdSchema.optional(),
    at: z.number().int().nonnegative(),
    text: z.string().max(64000),
    deleted: z.boolean().optional(),
  })
  .strict();
export const AntigravitySessionIdentitySchema = z
  .object({
    home: z.string().max(4096),
    project: z.boolean(),
    sessionId: MeshIdSchema,
  })
  .strict();
export type AntigravitySessionIdentity = z.infer<typeof AntigravitySessionIdentitySchema>;

export const MeshResumeFrameSchema = z
  .object({
    sessionId: MeshIdSchema,
    cursor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
export const MeshForwardFrameSchema = z
  .object({
    operationId: MeshIdSchema,
    group: MeshIdSchema,
    term: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    route: z
      .array(MeshIdSchema)
      .min(1)
      .max(8)
      .refine((v) => new Set(v).size === v.length),
    payload: z.unknown(),
  })
  .strict();
export type MeshResumeFrame = z.infer<typeof MeshResumeFrameSchema>;
export type MeshForwardFrame = z.infer<typeof MeshForwardFrameSchema>;
