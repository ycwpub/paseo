import { z } from "zod";

export const MiniappContactInputSchema = z.object({
  name: z.string(),
  appId: z.string(),
});
export type MiniappContactInput = z.infer<typeof MiniappContactInputSchema>;

export const MiniappContactSchema = MiniappContactInputSchema.extend({
  id: z.string().min(1),
  updatedAt: z.string().datetime(),
});
export type MiniappContact = z.infer<typeof MiniappContactSchema>;

export const MiniappDirectorySchema = z.object({
  contacts: z.array(MiniappContactSchema),
  revision: z.number().int().nonnegative(),
});
export type MiniappDirectory = z.infer<typeof MiniappDirectorySchema>;
