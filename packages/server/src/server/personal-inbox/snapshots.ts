import { z } from "zod";
import { InboxItemSchema, type InboxItem } from "@getpaseo/protocol/personal-inbox";

export const SnapshotSchema = z.object({
  before: InboxItemSchema,
  afterRevision: z.number().int().positive(),
});
export function snapshot(item: InboxItem) {
  return { before: structuredClone(item), afterRevision: item.revision + 1 };
}
