import { z } from "zod";
import { MiniappContactInputSchema, MiniappDirectorySchema } from "./types.js";

export const MiniappDirectoryListRequestSchema = z.object({
  type: z.literal("channel.miniapp.directory.list.request"),
  requestId: z.string(),
});
export const MiniappDirectoryCreateRequestSchema = z.object({
  type: z.literal("channel.miniapp.directory.create.request"),
  requestId: z.string(),
  input: MiniappContactInputSchema,
});
export const MiniappDirectoryUpdateRequestSchema = z.object({
  type: z.literal("channel.miniapp.directory.update.request"),
  requestId: z.string(),
  id: z.string().min(1),
  input: MiniappContactInputSchema,
});
export const MiniappDirectoryDeleteRequestSchema = z.object({
  type: z.literal("channel.miniapp.directory.delete.request"),
  requestId: z.string(),
  ids: z.array(z.string().min(1)),
});

const payload = z.object({
  requestId: z.string(),
  directory: MiniappDirectorySchema.nullable(),
  error: z.string().nullable(),
});
export const MiniappDirectoryListResponseSchema = z.object({
  type: z.literal("channel.miniapp.directory.list.response"),
  payload,
});
export const MiniappDirectoryCreateResponseSchema = z.object({
  type: z.literal("channel.miniapp.directory.create.response"),
  payload,
});
export const MiniappDirectoryUpdateResponseSchema = z.object({
  type: z.literal("channel.miniapp.directory.update.response"),
  payload,
});
export const MiniappDirectoryDeleteResponseSchema = z.object({
  type: z.literal("channel.miniapp.directory.delete.response"),
  payload,
});
export const MiniappDirectoryChangedMessageSchema = z.object({
  type: z.literal("channel.miniapp.directory.changed"),
  payload: z.object({
    directory: MiniappDirectorySchema,
    subscriptionId: z.string().optional(),
  }),
});

export const MiniappDirectoryRequestSchemas = [
  MiniappDirectoryListRequestSchema,
  MiniappDirectoryCreateRequestSchema,
  MiniappDirectoryUpdateRequestSchema,
  MiniappDirectoryDeleteRequestSchema,
] as const;
export const MiniappDirectoryResponseSchemas = [
  MiniappDirectoryListResponseSchema,
  MiniappDirectoryCreateResponseSchema,
  MiniappDirectoryUpdateResponseSchema,
  MiniappDirectoryDeleteResponseSchema,
  MiniappDirectoryChangedMessageSchema,
] as const;
