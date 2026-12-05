import { z } from "zod";

// A bounded field path, not an expression evaluator or recursive JSON query.
const FIELD_PATH = /^(?:\$\.)?[A-Za-z_][\w$-]*(?:(?:\.[A-Za-z_][\w$-]*)|(?:\[\d+\]))*$/u;

export const LarkMessageRuleInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message_text") }),
  z.object({
    type: z.literal("raw_message"),
    path: z.string().trim().min(1).max(500).regex(FIELD_PATH),
  }),
]);
export type LarkMessageRuleInput = z.infer<typeof LarkMessageRuleInputSchema>;

export function resolveLarkMessageRuleInput({
  input,
  text,
  rawMessage,
}: {
  input?: LarkMessageRuleInput;
  text: string;
  rawMessage?: Record<string, unknown>;
}): string | null {
  if (!input || input.type === "message_text") return text;
  const path = input.path.trim();
  if (path.length > 500 || !FIELD_PATH.test(path)) return null;
  const keys = path.replace(/^\$\./u, "").match(/[A-Za-z_$][\w$-]*|\d+/gu) ?? [];
  let value: unknown = rawMessage;
  for (const key of keys) {
    // Feishu content fields are JSON strings in both event and API messages.
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        return null;
      }
    }
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) return null;
    value = (value as Record<string, unknown>)[key];
  }
  return typeof value === "string" ? value : null;
}
