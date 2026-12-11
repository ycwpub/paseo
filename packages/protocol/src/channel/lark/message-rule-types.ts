import { z } from "zod";
import { LarkMessageRuleInputSchema } from "./message-rule-input.js";

export const LarkSubstituteMessageRuleSchema = z.discriminatedUnion("type", [
  z.object({ id: z.string().min(1), type: z.literal("ai"), description: z.string().trim().min(1) }),
  z.object({
    id: z.string().min(1),
    type: z.literal("regex"),
    pattern: z.string().trim().min(1),
    input: LarkMessageRuleInputSchema.optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("python"),
    script: z.string().trim().min(1),
    input: LarkMessageRuleInputSchema.optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("equals"),
    value: z.string().trim().min(1),
    input: LarkMessageRuleInputSchema.optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("contains"),
    value: z.string().trim().min(1),
    input: LarkMessageRuleInputSchema.optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("not_contains"),
    value: z.string().trim().min(1),
    input: LarkMessageRuleInputSchema.optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("starts_with"),
    value: z.string().trim().min(1),
    input: LarkMessageRuleInputSchema.optional(),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal("ends_with"),
    value: z.string().trim().min(1),
    input: LarkMessageRuleInputSchema.optional(),
  }),
]);
export type LarkSubstituteMessageRule = z.infer<typeof LarkSubstituteMessageRuleSchema>;
