import { randomInt } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";

const COLORS = [
  ["red", [255, 0, 0]],
  ["blue", [0, 0, 255]],
  ["green", [0, 128, 0]],
  ["yellow", [255, 255, 0]],
  ["orange", [255, 165, 0]],
  ["purple", [128, 0, 128]],
  ["black", [0, 0, 0]],
  ["white", [255, 255, 255]],
] as const;

function pngChunk(type: string, data: Buffer) {
  const payload = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4),
    checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(payload));
  return Buffer.concat([length, payload, checksum]);
}

function imageProbe() {
  const remaining = [...COLORS];
  const colors = Array.from(
    { length: 4 },
    () => remaining.splice(randomInt(remaining.length), 1)[0]!,
  );
  const width = 320,
    height = 120;
  const pixels = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pixels.set(colors[Math.floor(x / (width / 4))]![1], y * (width * 3 + 1) + 1 + x * 3);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  return {
    data: png.toString("base64"),
    answer: colors.map(([name]) => name).join(" "),
    // The answer exists only in the pixels, never in the prompt or model identity.
    prompt:
      "Name the four vertical color bands in this image from left to right. Reply with exactly four English color names separated by spaces, no other text.",
  };
}

function replyText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const response = value as Record<string, unknown>;
  if (typeof response.output_text === "string") return response.output_text;
  if (Array.isArray(response.content))
    return response.content
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join(" ");
  if (Array.isArray(response.output))
    return response.output
      .filter((item) => item.type === "message")
      .flatMap((item) =>
        Array.isArray(item.content)
          ? item.content
              .filter(
                (part: Record<string, unknown>) =>
                  part.type === "output_text" && typeof part.text === "string",
              )
              .map((part: Record<string, unknown>) => part.text)
          : [],
      )
      .join(" ");
  if (Array.isArray(response.choices)) {
    const content = response.choices[0]?.message?.content;
    return typeof content === "string" ? content : "";
  }
  return "";
}

export async function verifyImageCapability(
  endpoint: string,
  wire: ArkConnection["wire_api"],
  send: (body: Record<string, unknown>) => Promise<Response>,
): Promise<boolean> {
  try {
    const probe = imageProbe();
    const url = "data:image/png;base64," + probe.data;
    let body: Record<string, unknown>;
    if (wire === "responses") {
      body = {
        model: endpoint,
        // Reasoning models spend the output budget before emitting the visible answer.
        max_output_tokens: 1024,
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: probe.prompt },
              { type: "input_image", image_url: url },
            ],
          },
        ],
      };
    } else {
      const image =
        wire === "messages"
          ? { type: "image", source: { type: "base64", media_type: "image/png", data: probe.data } }
          : { type: "image_url", image_url: { url } };
      body = {
        model: endpoint,
        max_tokens: 1024,
        messages: [{ role: "user", content: [{ type: "text", text: probe.prompt }, image] }],
      };
    }
    const response = await send(body);
    if (!response.ok) return false;
    const text = replyText(await response.json()).toLowerCase();
    return (
      (text.match(/\b(red|blue|green|yellow|orange|purple|black|white)\b/g) ?? []).join(" ") ===
      probe.answer
    );
  } catch {
    // Image support is optional; a rejected/expired probe must not break a working text connection.
    // Do not expose upstream payloads, URLs or credentials.
    return false;
  }
}
