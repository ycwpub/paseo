import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { petsStateSchema } from "./companion.js";

export const petCatalogEntrySchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  packageId: z.string().min(1).max(64),
  name: z.string().min(1).max(100),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z
    .number()
    .int()
    .positive()
    .max(24 * 1024 * 1024),
});
export type PetCatalogEntry = z.infer<typeof petCatalogEntrySchema>;
export const petCatalogRpc = defineRpc({
  name: "companion.pet_catalog",
  input: z.object({}),
  output: z.array(petCatalogEntrySchema),
});
export const petDownloadRpc = defineRpc({
  name: "companion.pet_download",
  input: z.object({ id: petCatalogEntrySchema.shape.id, confirmed: z.boolean() }).strict(),
  output: petsStateSchema,
});
export const petPreviewRpc = defineRpc({
  name: "companion.pet_preview",
  input: z
    .object({
      id: z.string().min(1).max(64),
      imageBase64: z
        .string()
        .max(28 * 1024 * 1024)
        .optional(),
      filePath: z.string().min(1).optional(),
      confirmed: z.boolean(),
    })
    .strict(),
  output: petsStateSchema,
});

export function petDataUri(value: string | undefined): string | undefined {
  return value &&
    value.length <= 28 * 1024 * 1024 &&
    /^data:image\/(?:png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
    ? value
    : undefined;
}
