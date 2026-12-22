import { z } from "zod";

export const nativeLarkConfigSchema = z.object({
  enabled: z.boolean().default(false),
  appId: z.string().default(""),
  mode: z
    .enum(["auto_handover_then_fallback", "direct_user", "chat"])
    .default("auto_handover_then_fallback"),
  fallbackReceiveId: z.string().default(""),
  fallbackReceiveIdType: z.enum(["open_id", "chat_id"]).default("open_id"),
  skipOriginalLarkChat: z.boolean().default(true),
  includeSummary: z.boolean().default(true),
});
export type NativeLarkConfig = z.infer<typeof nativeLarkConfigSchema>;
