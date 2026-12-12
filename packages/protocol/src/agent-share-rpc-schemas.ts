import { z } from "zod";

export const AgentShareIdSchema = z.string().regex(/^shr_[A-Za-z0-9_-]{32,64}$/u);

export const AgentShareDescriptorSchema = z.object({
  shareId: AgentShareIdSchema,
  title: z.string(),
  createdAt: z.string(),
  url: z.string().url(),
  imageUrl: z.string().url(),
});

export const AgentShareCreateRequestSchema = z.object({
  type: z.literal("agent.share.create.request"),
  requestId: z.string(),
  agentId: z.string().trim().min(1),
  includeDetails: z.boolean().optional(),
  imageBase64: z
    .string()
    .max(12 * 1024 * 1024)
    .optional(),
  title: z.string().max(200).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant", "reasoning", "tool", "error"]),
        text: z.string().max(100000),
        timestamp: z.string().max(100),
      }),
    )
    .max(200)
    .optional(),
});

export const AgentShareCreateResponseSchema = z.object({
  type: z.literal("agent.share.create.response"),
  payload: z.object({
    requestId: z.string(),
    share: AgentShareDescriptorSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const AgentShareDeleteRequestSchema = z.object({
  type: z.literal("agent.share.delete.request"),
  requestId: z.string(),
  shareId: AgentShareIdSchema,
});

export const AgentShareDeleteResponseSchema = z.object({
  type: z.literal("agent.share.delete.response"),
  payload: z.object({
    requestId: z.string(),
    shareId: AgentShareIdSchema,
    deleted: z.boolean(),
    error: z.string().nullable(),
  }),
});

export type AgentShareDescriptor = z.infer<typeof AgentShareDescriptorSchema>;
export type AgentShareCreateRequest = z.infer<typeof AgentShareCreateRequestSchema>;
export type AgentShareDeleteRequest = z.infer<typeof AgentShareDeleteRequestSchema>;
