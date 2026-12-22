import { z } from "zod";

export const DaemonResourcesRefreshRequestSchema = z.object({
  type: z.literal("daemon.resources.refresh.request"),
  requestId: z.string(),
});

export const DaemonResourcesRefreshResponseSchema = z.object({
  type: z.literal("daemon.resources.refresh.response"),
  payload: z
    .object({
      requestId: z.string(),
      skills: z.number().int().nonnegative(),
      mcpServers: z.number().int().nonnegative(),
      updatedSkills: z.number().int().nonnegative(),
    })
    .passthrough(),
});

export type DaemonResourcesRefreshRequest = z.infer<typeof DaemonResourcesRefreshRequestSchema>;
export type DaemonResourcesRefreshResponse = z.infer<typeof DaemonResourcesRefreshResponseSchema>;
