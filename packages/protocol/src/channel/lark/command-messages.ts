import { z } from "zod";
import { LarkTaskIdentitySchema } from "./task-identity.js";
import {
  LarkCommandConfigCreateInputSchema,
  LarkCommandConfigUpdateInputSchema,
  LarkCommandConfigSchema,
  LarkCommandExecutionSchema,
} from "./command-types.js";

const ConfigListPayloadSchema = z.object({
  requestId: z.string(),
  configs: z.array(LarkCommandConfigSchema),
  error: z.string().nullable(),
});
const ConfigMutationPayloadSchema = ConfigListPayloadSchema.extend({
  config: LarkCommandConfigSchema.nullable(),
});
const ExecutionListPayloadSchema = z.object({
  requestId: z.string(),
  executions: z.array(LarkCommandExecutionSchema),
  error: z.string().nullable(),
});
const ExecutionSelectionSchema = z.object({
  requestId: z.string(),
  configId: z.string().min(1).optional(),
  executionIds: z.array(z.string().min(1)).min(1).max(500),
});

export const LarkCommandListRequestSchema = z.object({
  type: z.literal("channel.lark.command.list.request"),
  requestId: z.string(),
  botId: z.string().min(1).optional(),
  identity: LarkTaskIdentitySchema.optional(),
});
export const LarkCommandListResponseSchema = z.object({
  type: z.literal("channel.lark.command.list.response"),
  payload: ConfigListPayloadSchema,
});
export const LarkCommandCreateRequestSchema = z.object({
  type: z.literal("channel.lark.command.create.request"),
  requestId: z.string(),
  config: LarkCommandConfigCreateInputSchema,
});
export const LarkCommandCreateResponseSchema = z.object({
  type: z.literal("channel.lark.command.create.response"),
  payload: ConfigMutationPayloadSchema,
});
export const LarkCommandUpdateRequestSchema = z.object({
  type: z.literal("channel.lark.command.update.request"),
  requestId: z.string(),
  id: z.string().min(1),
  config: LarkCommandConfigUpdateInputSchema,
});
export const LarkCommandUpdateResponseSchema = z.object({
  type: z.literal("channel.lark.command.update.response"),
  payload: ConfigMutationPayloadSchema,
});
export const LarkCommandDeleteRequestSchema = z.object({
  type: z.literal("channel.lark.command.delete.request"),
  requestId: z.string(),
  id: z.string().min(1),
});
export const LarkCommandDeleteResponseSchema = z.object({
  type: z.literal("channel.lark.command.delete.response"),
  payload: ConfigListPayloadSchema.extend({ deleted: z.boolean() }),
});
export const LarkCommandChangedSchema = z.object({
  type: z.literal("channel.lark.command.changed"),
  payload: z.object({ configs: z.array(LarkCommandConfigSchema) }),
});

export const LarkCommandExecutionListRequestSchema = z.object({
  type: z.literal("channel.lark.command.execution.list.request"),
  requestId: z.string(),
  configId: z.string().min(1).optional(),
  botId: z.string().min(1).optional(),
  identity: LarkTaskIdentitySchema.optional(),
});
export const LarkCommandExecutionListResponseSchema = z.object({
  type: z.literal("channel.lark.command.execution.list.response"),
  payload: ExecutionListPayloadSchema,
});
export const LarkCommandExecutionPauseRequestSchema = ExecutionSelectionSchema.extend({
  type: z.literal("channel.lark.command.execution.pause.request"),
});
export const LarkCommandExecutionPauseResponseSchema = z.object({
  type: z.literal("channel.lark.command.execution.pause.response"),
  payload: ExecutionListPayloadSchema.extend({ pausedExecutionIds: z.array(z.string()) }),
});
export const LarkCommandExecutionDeleteRequestSchema = ExecutionSelectionSchema.extend({
  type: z.literal("channel.lark.command.execution.delete.request"),
});
export const LarkCommandExecutionDeleteResponseSchema = z.object({
  type: z.literal("channel.lark.command.execution.delete.response"),
  payload: ExecutionListPayloadSchema.extend({ deletedExecutionIds: z.array(z.string()) }),
});
