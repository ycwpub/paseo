import { z } from "zod";

const ProjectLifecyclePayloadSchema = z.object({
  projectId: z.string(),
  accepted: z.boolean(),
  workspaceIds: z.array(z.string()),
  error: z.string().nullable(),
  requestId: z.string(),
});

export const ProjectArchiveRequestSchema = z.object({
  type: z.literal("project.archive.request"),
  projectId: z.string(),
  requestId: z.string(),
});
export const ProjectRestoreRequestSchema = z.object({
  type: z.literal("project.restore.request"),
  projectId: z.string(),
  requestId: z.string(),
});
export const ProjectArchiveResponseSchema = z.object({
  type: z.literal("project.archive.response"),
  payload: ProjectLifecyclePayloadSchema,
});
export const ProjectRestoreResponseSchema = z.object({
  type: z.literal("project.restore.response"),
  payload: ProjectLifecyclePayloadSchema,
});
