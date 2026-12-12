import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { LarkAgentDockSettingsSchema } from "@getpaseo/protocol/channel/lark/agent-dock-types";

export const diagnosticInputSchema = z
  .object({
    pattern: z.string().min(1).max(1024),
    flags: z
      .string()
      .regex(/^[imsu]*$/)
      .default("i"),
    text: z.string().max(8000),
  })
  .strict();
export const diagnosticSchema = z.object({
  valid: z.boolean(),
  error: z.string().optional(),
  spans: z
    .array(z.object({ start: z.number().int(), end: z.number().int(), text: z.string() }))
    .max(50),
});
export const channelBotSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  connectionStatus: z.string(),
  error: z.string().nullable(),
  agentDock: LarkAgentDockSettingsSchema.optional(),
});
export const channelsStateSchema = z.object({
  available: z.boolean(),
  error: z.string().nullable(),
  bots: z.array(channelBotSchema),
  activeBotId: z.string().nullable(),
  preferences: diagnosticInputSchema,
  diagnostics: z.array(z.record(z.string(), z.unknown())).max(200),
});
export const channelsStateRpc = defineRpc({
  name: "channels.state",
  input: z.object({ botId: z.string().optional() }),
  output: channelsStateSchema,
});
export const channelsConfigureRpc = defineRpc({
  name: "channels.configure",
  input: z.object({ botId: z.string().min(1), settings: LarkAgentDockSettingsSchema }),
  output: channelsStateSchema,
});
export const channelsDiagnoseRpc = defineRpc({
  name: "channels.regex.diagnose",
  input: diagnosticInputSchema,
  output: diagnosticSchema,
});
export const channelsPreferencesRpc = defineRpc({
  name: "channels.preferences.set",
  input: diagnosticInputSchema,
  output: diagnosticInputSchema,
});
export { LarkAgentDockSettingsSchema };
export type ChannelDiagnosticInput = z.infer<typeof diagnosticInputSchema>;
export type ChannelsState = z.infer<typeof channelsStateSchema>;

/** Root SDK seam: authenticated native RPC projections, not a channel implementation in the plugin. */
export interface NativeChannelsBridge {
  lark: {
    status?(): Promise<unknown>;
    configure?(input: {
      botId: string;
      agentDock: z.infer<typeof LarkAgentDockSettingsSchema>;
    }): Promise<unknown>;
    diagnostics?(input: { botId?: string }): Promise<{ records: Record<string, unknown>[] }>;
  };
}
