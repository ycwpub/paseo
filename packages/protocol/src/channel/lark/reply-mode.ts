import { z } from "zod";

export const LarkReplyModeSchema = z.enum(["thread", "direct"]);
export type LarkReplyMode = z.infer<typeof LarkReplyModeSchema>;
