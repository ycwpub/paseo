import { z } from "zod";
import {
  AgentRunLivenessSchema,
  NativeProviderWaitSchema,
  ProviderWaitSubtypeSchema,
} from "./agent-wait-state.js";

const interval = z.number().int().positive().max(86_400_000);
export const RunLivenessConfigSchema = z
  .object({
    enabled: z.boolean(),
    inactivityMs: interval,
    checkIntervalMs: interval,
  })
  .strict();
export type RunLivenessConfig = z.infer<typeof RunLivenessConfigSchema>;
const requestId = z.string().min(1).max(512);
export const RunLivenessConfigGetRequestSchema = z
  .object({
    type: z.literal("run_liveness.config.get.request"),
    requestId,
  })
  .strict();
export const RunLivenessConfigSetRequestSchema = z
  .object({
    type: z.literal("run_liveness.config.set.request"),
    requestId,
    config: RunLivenessConfigSchema,
  })
  .strict();
export const RunLivenessConfigGetResponseSchema = z
  .object({
    type: z.literal("run_liveness.config.get.response"),
    payload: z.object({ requestId, config: RunLivenessConfigSchema }).strict(),
  })
  .strict();
export const RunLivenessConfigSetResponseSchema = z
  .object({
    type: z.literal("run_liveness.config.set.response"),
    payload: z.object({ requestId, config: RunLivenessConfigSchema }).strict(),
  })
  .strict();
export const RunLivenessReminderSchema = z
  .object({
    type: z.literal("run_liveness.reminder"),
    payload: z
      .object({
        id: z.string().min(1).max(240),
        agentId: z.string().min(1).max(512),
        liveness: AgentRunLivenessSchema,
        wait: z
          .object({
            subtype: ProviderWaitSubtypeSchema,
            code: NativeProviderWaitSchema.shape.code.optional(),
          })
          .strict()
          .optional(),
      })
      .strict(),
  })
  .strict();
export type RunLivenessReminder = z.infer<typeof RunLivenessReminderSchema>["payload"];
export const RunLivenessInboundSchemas = [
  RunLivenessConfigGetRequestSchema,
  RunLivenessConfigSetRequestSchema,
] as const;
export const RunLivenessOutboundSchemas = [
  RunLivenessConfigGetResponseSchema,
  RunLivenessConfigSetResponseSchema,
  RunLivenessReminderSchema,
] as const;
export const RunLivenessInboundSchema = z.discriminatedUnion("type", RunLivenessInboundSchemas);
