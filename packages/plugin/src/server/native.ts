import { z } from "zod";

export const nativeRecoveryCandidateSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  turnId: z.string(),
  prompt: z.string(),
  startedAt: z.number().finite(),
  lastActivityAt: z.number().finite().optional(),
  owner: z.enum(["normal", "internal"]),
  origin: z.string(),
  outcome: z.enum(["open", "completed", "failed", "canceled"]),
});
export type NativeRecoveryCandidate = z.infer<typeof nativeRecoveryCandidateSchema>;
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
export const nativeRecoveryCardSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  turnId: z.string(),
  prompt: z.string(),
  interruptedAt: z.number(),
  attempt: z.number(),
  status: z.enum([
    "pending_confirm",
    "scheduled",
    "dispatching",
    "resumed",
    "dismissed",
    "skipped",
  ]),
  reason: z.string().nullable(),
});
export type NativeRecoveryCard = z.infer<typeof nativeRecoveryCardSchema>;
export const nativeLarkEventSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  title: z.string(),
  text: z.string(),
  kind: z.enum(["completed", "failed", "waiting_approval", "notify", "canceled"]),
  origin: z.enum(["normal", "scheduled", "internal", "subtask"]),
  ask: z.boolean(),
  urgent: z.boolean(),
  batchCount: z.number(),
  durationMs: z.number().optional(),
});
export type NativeLarkEvent = z.infer<typeof nativeLarkEventSchema>;
export const nativeDeliverySchema = z.object({
  ok: z.boolean(),
  detail: z.string().optional(),
  error: z.string().optional(),
});
export const nativeLarkDraftSchema = z.object({
  ownerAgentId: z.string().trim().min(1),
  chat: z.string().trim().min(1),
  text: z.string().trim().min(1),
  replyTo: z
    .string()
    .trim()
    .regex(/^om_[a-zA-Z0-9_-]+$/)
    .optional(),
  inThread: z.boolean().optional(),
  at: z.array(z.string().trim().min(1)).optional(),
  idempotencyKey: z.string().trim().min(1),
});
export type NativeLarkDraft = z.infer<typeof nativeLarkDraftSchema>;
export const nativeLarkDraftReceiptSchema = z.object({
  messageId: z.string().min(1),
  chatId: z.string().min(1),
});
export const nativeRequestSchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("lark.draft"), input: nativeLarkDraftSchema }),
  z.object({ method: z.literal("recovery.candidates") }),
  z.object({ method: z.literal("recovery.guard"), candidate: nativeRecoveryCandidateSchema }),
  z.object({
    method: z.literal("recovery.cards"),
    config: nativeLarkConfigSchema,
    records: z.array(nativeRecoveryCardSchema),
  }),
  z.object({
    method: z.literal("lark.notify"),
    config: nativeLarkConfigSchema,
    event: nativeLarkEventSchema,
  }),
]);
export type PluginNativeRequest = z.infer<typeof nativeRequestSchema>;
/** Native authority stays in the host. Plugins receive no credentials or raw platform callbacks. */
export interface PluginNativeBridge {
  sendLarkDraft(input: NativeLarkDraft): Promise<z.infer<typeof nativeLarkDraftReceiptSchema>>;
  recoveryCandidates(): Promise<NativeRecoveryCandidate[]>;
  recoveryGuard(candidate: NativeRecoveryCandidate): Promise<string | null>;
  syncRecoveryCards(config: NativeLarkConfig, records: NativeRecoveryCard[]): Promise<void>;
  notifyLark(
    config: NativeLarkConfig,
    event: NativeLarkEvent,
  ): Promise<z.infer<typeof nativeDeliverySchema>>;
}
export function createPluginNativeBridge(
  request: (input: PluginNativeRequest) => Promise<unknown>,
): PluginNativeBridge {
  return {
    async sendLarkDraft(input) {
      return nativeLarkDraftReceiptSchema.parse(
        await request({ method: "lark.draft", input: nativeLarkDraftSchema.parse(input) }),
      );
    },
    async recoveryCandidates() {
      return z
        .array(nativeRecoveryCandidateSchema)
        .parse(await request({ method: "recovery.candidates" }));
    },
    async recoveryGuard(candidate) {
      return z
        .string()
        .nullable()
        .parse(await request({ method: "recovery.guard", candidate }));
    },
    async syncRecoveryCards(config, records) {
      await request({ method: "recovery.cards", config, records });
    },
    async notifyLark(config, event) {
      return nativeDeliverySchema.parse(await request({ method: "lark.notify", config, event }));
    },
  };
}
