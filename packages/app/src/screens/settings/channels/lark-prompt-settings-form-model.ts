import {
  LarkPromptVariablesSchema,
  type LarkPromptVariable,
  type LarkSubstituteModeCreateInput,
} from "@getpaseo/protocol/messages";

export type LarkPromptSettings = Required<
  Pick<
    LarkSubstituteModeCreateInput,
    "includeCurrentMessage" | "includeInvocationContext" | "promptVariables"
  >
>;

export function validateLarkPromptVariables(variables: LarkPromptVariable[]): LarkPromptVariable[] {
  const result = LarkPromptVariablesSchema.safeParse(variables);
  if (!result.success) {
    throw new Error(`提示词变量：${result.error.issues[0].message}`);
  }
  return result.data;
}
