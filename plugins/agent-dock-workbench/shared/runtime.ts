import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const metricSchema = z.object({
  agentId: z.string(),
  turnId: z.string().nullable(),
  startedAt: z.number(),
  finishedAt: z.number(),
  firstTokenAt: z.number().nullable(),
  outputTokens: z.number().nullable(),
  ttftMs: z.number().nullable(),
  tokensPerSecond: z.number().nullable(),
});
export const deferredSchema = z.object({
  agentId: z.string(),
  options: z.record(z.string(), z.unknown()),
  requestedAt: z.number(),
  error: z.string().optional(),
});
export const runtimeStateSchema = z.object({
  revision: z.number().int(),
  metrics: z.array(metricSchema),
  deferred: z.array(deferredSchema),
  keepAwake: z.object({ enabled: z.boolean(), keepDisplay: z.boolean() }),
});
export const runtimeStateRpc = defineRpc({
  name: "runtime.state",
  input: z.object({}),
  output: runtimeStateSchema.extend({
    keepAwakeSupported: z.boolean(),
    keepAwakeActive: z.boolean(),
  }),
});
export const deferredOptionsRpc = defineRpc({
  name: "runtime.options.defer",
  input: z.object({
    agentId: z.string().min(1),
    options: z.record(z.string(), z.unknown()),
    action: z.enum(["set", "cancel"]).default("set"),
  }),
  output: deferredSchema.nullable(),
});
export const keepAwakeRpc = defineRpc({
  name: "runtime.keep-awake.set",
  input: z.object({ enabled: z.boolean(), keepDisplay: z.boolean().default(false) }),
  output: runtimeStateRpc.output,
});
export const autostartStatusSchema = z.object({
  supported: z.boolean(),
  enabled: z.boolean(),
  reason: z.string().optional(),
  plistPath: z.string().optional(),
});
export const autostartStatusRpc = defineRpc({
  name: "runtime.autostart.status",
  input: z.object({}),
  output: autostartStatusSchema,
});
export const autostartSetRpc = defineRpc({
  name: "runtime.autostart.set",
  input: z.object({ enabled: z.boolean(), entrypoint: z.string().optional() }),
  output: autostartStatusSchema,
});
export type RuntimeState = z.infer<typeof runtimeStateSchema>;
export type RuntimeMetric = z.infer<typeof metricSchema>;
