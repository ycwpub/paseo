import { z } from "zod";

export const LarkQueuedMessageSchema = z.object({
  agentId: z.string(),
  botId: z.string(),
  messageId: z.string(),
  text: z.string(),
  createdAt: z.string(),
});
export type LarkQueuedMessage = z.infer<typeof LarkQueuedMessageSchema>;
