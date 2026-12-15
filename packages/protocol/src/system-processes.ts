import { z } from "zod";

export const SystemProcessSchema = z.object({
  pid: z.number().int().positive(),
  parentPid: z.number().int().nonnegative(),
  user: z.string(),
  uid: z.number().int().nonnegative(),
  application: z.string(),
  command: z.string(),
  startedAt: z.string(),
  cpuPercent: z.number(),
  memoryBytes: z.number(),
  state: z.string(),
  identityToken: z.string().regex(/^[a-f0-9]{64}$/),
  canKill: z.boolean(),
  protectedReason: z.string().nullable(),
});
export const SystemPortSchema = z.object({
  pid: z.number().int().positive(),
  application: z.string(),
  protocol: z.enum(["TCP", "UDP"]),
  address: z.string(),
  port: z.number().int().min(1).max(65535),
});
export const SystemInspectionSchema = z.object({
  processes: z.array(SystemProcessSchema),
  ports: z.array(SystemPortSchema),
  checkedAt: z.string(),
  portError: z.string().nullable(),
  processError: z.string().optional(),
  killResult: z
    .object({ pid: z.number().int().positive(), signal: z.enum(["SIGTERM", "SIGKILL"]) })
    .optional(),
});
export const SystemProcessActions = [
  z.object({ type: z.literal("system-list") }),
  z.object({
    type: z.literal("system-kill"),
    pid: z.number().int().min(2),
    identityToken: z.string().regex(/^[a-f0-9]{64}$/),
    signal: z.enum(["SIGTERM", "SIGKILL"]),
  }),
] as const;
export type SystemProcess = z.infer<typeof SystemProcessSchema>;
export type SystemPort = z.infer<typeof SystemPortSchema>;
export type SystemInspection = z.infer<typeof SystemInspectionSchema>;
