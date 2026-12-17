import { z } from "zod";

const PersonalId = z.string().regex(/^[1-9]\d{0,24}$/u, "Use a numeric personal Lark ID");
const Account = z
  .object({ accountId: z.string().min(1).max(256), accountVersion: z.number().int().positive() })
  .strict();
const RequestId = z.string().trim().min(1).max(256);
export const PersonalSendSchema = Account.extend({
  chatId: PersonalId,
  text: z
    .string()
    .min(1)
    .max(16000)
    .refine((text) => text.trim().length > 0, "Text cannot be empty"),
  requestId: RequestId,
  mentions: z
    .array(
      z
        .object({
          userId: PersonalId,
          content: z.string().min(1).max(256),
          offset: z.number().int().nonnegative().optional(),
        })
        .strict(),
    )
    .max(50)
    .optional(),
}).strict();
export type PersonalSendInput = z.infer<typeof PersonalSendSchema> & { messageId?: string };
export const personalToolSchemas = {
  accounts: z.object({}).strict(),
  chats: Account.extend({ query: z.string().trim().min(1).max(256).optional() }).strict(),
  contacts: Account.extend({
    queries: z.array(z.string().trim().min(1).max(256)).min(1).max(10),
  }).strict(),
  send: PersonalSendSchema,
  reply: PersonalSendSchema.extend({ messageId: PersonalId }).strict(),
  receipt: Account.extend({ requestId: RequestId }).strict(),
};
const descriptions = {
  accounts:
    "List personal Lark web accounts and versions already logged into Paseo. Never returns credentials.",
  chats:
    "Read or search existing conversations for a personal account. Use returned numeric IDs, never bot open IDs.",
  contacts: "Search personal Lark contacts by name. Does not create a new private conversation.",
  send: "Send text as the selected personal Lark web account to an existing conversation. Requires explicit user authorization to message the target. Reuse requestId for retries; unknown outcomes must be checked in Lark, not resent.",
  reply:
    "Reply to a message in the selected personal Lark conversation, preserving its topic. Requires user authorization. Reuse requestId for retries; never resend an unknown outcome.",
  receipt:
    "Read a caller-owned delivery receipt by account/version/requestId. sent means protocol acknowledgement, not read by the recipient.",
};
export const personalToolManifest = Object.entries(personalToolSchemas).map(([method, schema]) => ({
  name: `lark_personal_${method}`,
  description: descriptions[method as keyof typeof descriptions],
  inputSchema: z.toJSONSchema(schema),
}));
