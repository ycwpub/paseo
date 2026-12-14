import { z } from "zod";

export const ProviderModelManagementShape = {
  modelLabels: z.record(z.string().min(1), z.string().min(1)).optional(),
  excludedModels: z.array(z.string().min(1)).optional(),
  excluded: z.boolean().optional(),
  // Executable restoration aliases remain configured but are not offered in pickers.
  selectable: z.boolean().optional(),
};

export const ProviderModelManagementSchema = z.object(ProviderModelManagementShape);
export type ProviderModelManagement = z.infer<typeof ProviderModelManagementSchema>;

// Patch-only operations; hosts advertising modelProviderManagement apply these atomically.
export const ProviderModelExclusionPatchShape = {
  addExcludedModels: z.array(z.string().min(1)).optional(),
  removeExcludedModels: z.array(z.string().min(1)).optional(),
};

// Ordinary providers currently have no native writer. Consumers must not offer a native-sync action.
export const ProviderNativeSyncSupportSchema = z.object({
  status: z.literal("unsupported"),
  source: z.enum(["builtin", "custom", "unknown"]),
  reason: z.string().min(1),
});
export type ProviderNativeSyncSupport = z.infer<typeof ProviderNativeSyncSupportSchema>;
