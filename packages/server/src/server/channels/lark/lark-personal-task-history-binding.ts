import { z } from "zod";

/** Pure durable binding schema, kept independent of history readers and transports. */
export const PersonalTaskHistoryBindingSchema = z
  .object({
    kind: z.enum(["substitute", "group_processor"]),
    taskId: z.string().min(1),
    configId: z.string().min(1),
    configUpdatedAt: z.string(),
    accountId: z.string().min(1),
    accountVersion: z.number().int().positive(),
    userId: z.string().min(1),
    region: z.enum(["feishu", "lark"]),
    sourceFingerprint: z.string(),
  })
  .readonly();
export type PersonalTaskHistoryBinding = z.infer<typeof PersonalTaskHistoryBindingSchema>;
