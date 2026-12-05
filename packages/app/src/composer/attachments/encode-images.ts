import { encodeAttachmentsForSend } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";

// Inline-image compatibility for callers that do not negotiate uploaded images.
export async function encodeImages(images?: readonly AttachmentMetadata[]) {
  return await encodeAttachmentsForSend(images);
}
