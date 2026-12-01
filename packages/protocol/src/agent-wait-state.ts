import { z } from "zod";

export const AgentWaitStateSchema = z.object({
  reason: z.enum(["permission", "question", "queue", "provider", "tool"]),
  detail: z.string().optional(),
  since: z.string().datetime(),
});

export type AgentWaitState = z.infer<typeof AgentWaitStateSchema>;
