import { z } from "zod";
import { LarkMessageRuleInputSchema } from "./message-rule-input.js";

export const LARK_PROMPT_BUILTIN_NAMES = [
  "message",
  "message_text",
  "message_id",
  "message_time",
  "chat_id",
  "chat_name",
  "sender_open_id",
  "sender_name",
  "processor_name",
  "mode_name",
  "context",
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
] as const;

const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z_]\w*$/u)
  .refine(
    (value) => !LARK_PROMPT_BUILTIN_NAMES.some((reserved) => reserved === value),
    "自定义变量不能覆盖内置变量",
  );
export const LarkPromptVariableSchema = z.discriminatedUnion("type", [
  z.object({
    name,
    type: z.literal("regex"),
    pattern: z
      .string()
      .min(1)
      .max(10_000)
      .refine((pattern) => {
        try {
          return new RegExp(pattern, "u").unicode;
        } catch {
          return false;
        }
      }, "请输入有效正则表达式"),
    input: LarkMessageRuleInputSchema.optional(),
  }),
  z.object({
    name,
    type: z.literal("python"),
    script: z.string().trim().min(1).max(20_000),
  }),
]);
export type LarkPromptVariable = z.infer<typeof LarkPromptVariableSchema>;
export const LarkPromptVariablesSchema = z
  .array(LarkPromptVariableSchema)
  .max(50)
  .refine(
    (variables) => new Set(variables.map((variable) => variable.name)).size === variables.length,
    "自定义变量名不能重复",
  );
export const LarkPromptSettingsShape = {
  includeCurrentMessage: z.boolean().optional(),
  includeInvocationContext: z.boolean().optional(),
  promptVariables: LarkPromptVariablesSchema.optional(),
};
