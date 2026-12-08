import { z } from "zod";

export const LarkTaskListScopeSchema = z.enum([
  "processed",
  "group_whitelist",
  "group_user_whitelist",
  "group_user_message_whitelist",
]);
export type LarkTaskListScope = z.infer<typeof LarkTaskListScopeSchema>;
