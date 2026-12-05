import { describe, expect, it, vi } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";

const encode = vi.hoisted(() => vi.fn());
vi.mock("@/attachments/service", () => ({ encodeAttachmentsForSend: encode }));

import { encodeImages } from "./encode-images";

describe("legacy inline image encoding", () => {
  it("forwards persisted attachments to the canonical encoder without copying or dropping them", async () => {
    const images: AttachmentMetadata[] = [
      {
        id: "image",
        mimeType: "image/png",
        fileName: "photo.png",
        storageType: "web-indexeddb",
        storageKey: "image",
        createdAt: 0,
      },
    ];
    const payload = [{ data: "encoded", mimeType: "image/png" }];
    encode.mockResolvedValueOnce(payload);
    expect(await encodeImages(images)).toBe(payload);
    expect(encode).toHaveBeenLastCalledWith(images);
  });

  it("keeps the empty-input contract", async () => {
    encode.mockResolvedValueOnce(undefined);
    expect(await encodeImages()).toBeUndefined();
    expect(encode).toHaveBeenLastCalledWith(undefined);
  });
});
