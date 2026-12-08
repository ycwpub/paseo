import { z } from "zod";

export const ProviderWaitSubtypeSchema = z.enum([
  "startup",
  "capacity",
  "limit",
  "preparation",
  "admission",
]);
export type ProviderWaitSubtype = z.infer<typeof ProviderWaitSubtypeSchema>;

export const AgentWaitStateSchema = z.object({
  reason: z.enum(["permission", "question", "queue", "provider", "tool"]),
  subtype: ProviderWaitSubtypeSchema.optional(),
  detail: z.string().optional(),
  since: z.string().datetime(),
});

export type AgentWaitState = z.infer<typeof AgentWaitStateSchema>;

export const AgentRunLivenessSchema = z.object({
  runId: z.string().min(1).max(160),
  runtimeGeneration: z.number().int().positive(),
  turnId: z.string().min(1).max(160).optional(),
  lastProgressAt: z.string().datetime(),
  stalled: z.boolean(),
});
export type AgentRunLiveness = z.infer<typeof AgentRunLivenessSchema>;

export const NativeProviderWaitSchema = z.object({
  subtype: z.enum(["capacity", "limit"]),
  code: z.string().min(1).max(80),
  retryAfterMs: z.number().int().min(0).max(86_400_000).optional(),
});
export type NativeProviderWait = z.infer<typeof NativeProviderWaitSchema>;
