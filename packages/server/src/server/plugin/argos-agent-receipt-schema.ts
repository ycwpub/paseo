import { z } from "zod";
import { AlertTaskOriginalResourcesSchema } from "@getpaseo/protocol/messages";

export const ReceiptSchema = z.object({
  version: z.literal(1),
  taskId: z.string(),
  resultId: z.string(),
  resources: AlertTaskOriginalResourcesSchema,
  agents: AlertTaskOriginalResourcesSchema.shape.stageAgents.unwrap(),
  round: z.number().int().positive(),
  operations: z.record(
    z.string(),
    z.object({
      complete: z.boolean(),
      hashes: z.record(z.string(), z.string()),
    }),
  ),
});
