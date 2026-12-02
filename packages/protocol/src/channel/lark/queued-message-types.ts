import { z } from "zod";

export const LarkQueuedMessageSchema = z.object({
  agentId: z.string(),
  botId: z.string(),
  messageId: z.string(),
  text: z.string(),
  createdAt: z.string(),
  // COMPAT(larkRelayQueueEditing): added in v0.7.0, remove optional parsing after 2027-06-02.
  editing: z.boolean().optional(),
});
export type LarkQueuedMessage = z.infer<typeof LarkQueuedMessageSchema>;
