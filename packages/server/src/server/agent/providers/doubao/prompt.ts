import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentPromptInput } from "../../agent-sdk-types.js";
import { sniffRasterMimeType, type SupportedRasterMimeType } from "../../image-dimensions.js";
import { MAX_IMAGES_PER_PROMPT, MAX_SOURCE_BYTES } from "../../preprocess-image.js";

export interface DoubaoPrompt {
  text: string;
  images: { bytes: Buffer; mimeType: SupportedRasterMimeType }[];
}

export function parseDoubaoPrompt(prompt: AgentPromptInput): DoubaoPrompt {
  if (typeof prompt === "string") return { text: prompt, images: [] };
  const images = prompt.filter((block) => block.type === "image");
  if (images.length > MAX_IMAGES_PER_PROMPT) {
    throw new Error(`Doubao accepts at most ${MAX_IMAGES_PER_PROMPT} images per prompt`);
  }
  if (images.reduce((total, image) => total + image.data.length, 0) > MAX_SOURCE_BYTES) {
    throw new Error(`Doubao image payloads exceed ${MAX_SOURCE_BYTES} encoded bytes per prompt`);
  }
  const text: string[] = [];
  const decoded: DoubaoPrompt["images"] = [];
  for (const block of prompt) {
    if (block.type === "text") {
      text.push(block.text);
    } else if (block.type === "image") {
      // Buffer.from alone silently accepts invalid characters and truncated base64.
      if (
        !block.data ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(block.data) ||
        (block.data.includes("=") && block.data.length % 4 !== 0)
      ) {
        throw new Error("Doubao image payload must be valid base64");
      }
      const bytes = Buffer.from(block.data, "base64");
      if (bytes.toString("base64").replace(/=+$/, "") !== block.data.replace(/=+$/, "")) {
        throw new Error("Doubao image payload must be valid base64");
      }
      const mimeType = sniffRasterMimeType(bytes);
      if (!mimeType || mimeType !== block.mimeType) {
        throw new Error("Doubao image MIME must match PNG, JPEG, GIF or WebP content");
      }
      decoded.push({ bytes, mimeType });
    } else {
      throw new Error(`Doubao does not support prompt attachments of type ${block.type}`);
    }
  }
  return { text: text.join("\n"), images: decoded };
}

const extensions: Record<SupportedRasterMimeType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

export async function stageDoubaoPrompt(prompt: DoubaoPrompt, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!prompt.images.length) return { text: prompt.text, cleanup: async () => {} };
  // mkdtemp creates an owner-only directory; never accept caller-supplied file paths.
  const directory = await mkdtemp(join(tmpdir(), "paseo-doubao-images-"));
  const cleanup = () => rm(directory, { recursive: true, force: true });
  try {
    const paths: string[] = [];
    for (const [index, image] of prompt.images.entries()) {
      signal.throwIfAborted();
      const path = join(directory, `image-${index + 1}.${extensions[image.mimeType]}`);
      await writeFile(path, image.bytes, { mode: 0o600, flag: "wx", signal });
      paths.push(`Image ${index + 1}: ${JSON.stringify(path)}`);
    }
    signal.throwIfAborted();
    return {
      text: `${prompt.text}\n\n<paseo_image_inputs>\nUse the native Read tool to read every image below before answering. The numbered images are the user's attachments, in submission order.\n${paths.join("\n")}\n</paseo_image_inputs>`,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
