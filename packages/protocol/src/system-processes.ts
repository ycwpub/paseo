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
  // COMPAT(systemProcessClass): added in v0.19.2, old hosts omit the classification.
  system: z.boolean().optional(),
});
export const SystemPortSchema = z.object({
  pid: z.number().int().positive(),
  application: z.string(),
  protocol: z.enum(["TCP", "UDP"]),
  address: z.string(),
  port: z.number().int().min(1).max(65535),
  system: z.boolean().optional(),
});
export const SystemHostSchema = z.object({
  hostname: z.string(),
  platform: z.string(),
  arch: z.string(),
});
export const SystemCpuCoreSchema = z.object({
  index: z.number().int().nonnegative(),
  usagePercent: z.number().min(0).max(100),
});
export const SystemCpuSchema = z.object({
  usagePercent: z.number().min(0).max(100),
  coreCount: z.number().int().nonnegative(),
  cores: z.array(SystemCpuCoreSchema),
  loadAverage: z.tuple([z.number(), z.number(), z.number()]),
  memoryTotalBytes: z.number().nonnegative(),
  memoryAvailableBytes: z.number().nonnegative(),
  uptimeSeconds: z.number().nonnegative(),
});
export const SystemDiskVolumeSchema = z.object({
  filesystem: z.string(),
  mountPoint: z.string(),
  totalBytes: z.number().nonnegative(),
  usedBytes: z.number().nonnegative(),
  availableBytes: z.number().nonnegative(),
  usagePercent: z.number().min(0).max(100),
});
export const SystemDiskSchema = z.object({
  volumes: z.array(SystemDiskVolumeSchema),
});
export const DiskCleanupCategorySchema = z.enum([
  "paseo-log",
  "paseo-cache",
  "paseo-recovery",
  "paseo-deployment",
  "paseo-backup",
  "package-cache",
  "system-cache",
  "developer-cache",
]);
export const DiskCleanupRiskSchema = z.enum(["safe", "caution"]);
export const DiskCleanupSuggestionSchema = z.object({
  id: z.string(),
  category: DiskCleanupCategorySchema,
  path: z.string(),
  sizeBytes: z.number().nonnegative().nullable(),
  risk: DiskCleanupRiskSchema,
});
export const DiskCleanupScanSchema = z.object({
  scannedAt: z.string(),
  suggestions: z.array(DiskCleanupSuggestionSchema),
  scanError: z.string().nullable(),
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
  host: SystemHostSchema.optional(),
  cpu: SystemCpuSchema.optional(),
  disk: SystemDiskSchema.optional(),
  diskError: z.string().nullable().optional(),
});
export const SystemProcessActions = [
  z.object({ type: z.literal("system-list") }),
  z.object({
    type: z.literal("system-kill"),
    pid: z.number().int().min(2),
    identityToken: z.string().regex(/^[a-f0-9]{64}$/),
    signal: z.enum(["SIGTERM", "SIGKILL"]),
  }),
  z.object({ type: z.literal("system-disk-scan"), refresh: z.boolean().optional() }),
] as const;
export type SystemProcess = z.infer<typeof SystemProcessSchema>;
export type SystemPort = z.infer<typeof SystemPortSchema>;
export type SystemHost = z.infer<typeof SystemHostSchema>;
export type SystemCpuCore = z.infer<typeof SystemCpuCoreSchema>;
export type SystemCpu = z.infer<typeof SystemCpuSchema>;
export type SystemDiskVolume = z.infer<typeof SystemDiskVolumeSchema>;
export type SystemDisk = z.infer<typeof SystemDiskSchema>;
export type DiskCleanupCategory = z.infer<typeof DiskCleanupCategorySchema>;
export type DiskCleanupRisk = z.infer<typeof DiskCleanupRiskSchema>;
export type DiskCleanupSuggestion = z.infer<typeof DiskCleanupSuggestionSchema>;
export type DiskCleanupScan = z.infer<typeof DiskCleanupScanSchema>;
export type SystemInspection = z.infer<typeof SystemInspectionSchema>;
