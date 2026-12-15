import { z } from "zod";
import {
  INVOCATION_ROW_LIMIT,
  UsageEpochSchema,
  UsageTotalsSchema,
  UsageReportSchema,
} from "./usage-messages.js";

const identity = z.string().min(1).max(512);
const count = z.number().int().nonnegative();
export const UsageScopeSchema = z.enum(["project", "bot", "task"]);
export const UsageTaskTypeSchema = z.enum([
  "agent",
  "lark-command",
  "personal-agent",
  "group-handler",
]);
export type UsageTaskType = z.infer<typeof UsageTaskTypeSchema>;
export const UsageScopeQuerySchema = z
  .object({
    from: UsageEpochSchema,
    to: UsageEpochSchema,
    scope: UsageScopeSchema,
    projectId: identity.nullable().optional(),
    botId: identity.nullable().optional(),
    taskId: identity.nullable().optional(),
    taskType: UsageTaskTypeSchema.optional(),
    provider: identity.optional(),
    model: identity.optional(),
    rankBy: z.enum(["inputTokens", "outputTokens", "totalCostUsd", "calls"]).default("inputTokens"),
  })
  .strict()
  .refine((q) => q.from < q.to, { message: "from must precede to" })
  .refine((q) => !q.taskType || typeof q.taskId === "string", {
    message: "taskType requires taskId",
  })
  .refine((q) => typeof q.taskId !== "string" || !!q.taskType, {
    message: "taskId requires taskType",
  });
export type UsageScopeQuery = z.input<typeof UsageScopeQuerySchema>;
export const UsageScopeTotalsSchema = UsageTotalsSchema.extend({
  // A known subtotal is accompanied by its row coverage; caches are never added to this value.
  totalTokens: z.number().finite().nonnegative().nullable(),
  totalTokensRows: count,
});
export type UsageScopeTotals = z.infer<typeof UsageScopeTotalsSchema>;
const object = z
  .object({
    id: identity.nullable(),
    name: identity.nullable(),
    taskType: UsageTaskTypeSchema.nullable(),
  })
  .strict();
export const UsageScopeReportSchema = z
  .object({
    source: z.literal("invocation-ledger-attempts"),
    from: UsageEpochSchema,
    to: UsageEpochSchema,
    scope: UsageScopeSchema,
    totals: UsageScopeTotalsSchema,
    groups: z
      .array(object.extend({ totals: UsageScopeTotalsSchema }).strict())
      .max(INVOCATION_ROW_LIMIT),
    objects: z
      .object({
        projects: z.array(object).max(INVOCATION_ROW_LIMIT),
        bots: z.array(object).max(INVOCATION_ROW_LIMIT),
        tasks: z.array(object).max(INVOCATION_ROW_LIMIT),
        providers: z.array(identity).max(INVOCATION_ROW_LIMIT),
        models: z.array(identity).max(INVOCATION_ROW_LIMIT),
      })
      .strict(),
    attribution: z
      .object({ projectUnknownRows: count, botUnknownRows: count, taskUnknownRows: count })
      .strict(),
    retention: UsageReportSchema.shape.retention,
  })
  .strict();
export type UsageScopeReport = z.infer<typeof UsageScopeReportSchema>;
export const UsageScopeQueryRequestSchema = z
  .object({
    type: z.literal("usage.scopes.query.request"),
    requestId: identity,
    query: UsageScopeQuerySchema,
  })
  .strict();
export const UsageScopeQueryResponseSchema = z
  .object({
    type: z.literal("usage.scopes.query.response"),
    payload: z.object({ requestId: identity, report: UsageScopeReportSchema }).strict(),
  })
  .strict();
export const UsageScopeInboundSchemas = [UsageScopeQueryRequestSchema] as const;
export const UsageScopeOutboundSchemas = [UsageScopeQueryResponseSchema] as const;
