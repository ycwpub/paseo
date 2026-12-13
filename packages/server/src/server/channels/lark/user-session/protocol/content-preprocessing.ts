import protobuf from "protobufjs";

const MAX_BYTES = 256 * 1024;
const MAX_DEPTH = 32;
type PropertyDecoder = (tag: number, bytes: Buffer) => unknown;

/** Only explicitly encoded values and rich-text properties are Base64 candidates. */
function encodedBytes(value: unknown): Buffer | null {
  if (value instanceof Uint8Array) return Buffer.from(value);
  let encoded = value;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.encoding !== "base64") return null;
    encoded = record.data;
  }
  if (typeof encoded !== "string") return null;
  if (encoded.length > (MAX_BYTES * 4) / 3 + 4) throw new Error("oversized property");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64").replace(/=+$/u, "") !== encoded.replace(/=+$/u, "")) {
    throw new Error("invalid Base64 property");
  }
  return bytes;
}

function readableText(bytes: Buffer): string | null {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) return null;
  const hasControl = bytes.some(
    (byte) => byte === 127 || (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13),
  );
  return hasControl ? null : text;
}

function readWireValue(reader: protobuf.Reader, wire: number, depth: number): unknown {
  switch (wire) {
    case 0:
      return reader.uint64().toString();
    case 1:
      return reader.fixed64().toString();
    case 2:
      return decodeBinaryContent(Buffer.from(reader.bytes()), depth + 1);
    case 5:
      return reader.fixed32();
    default:
      throw new Error("unsupported property wire type");
  }
}

/** Unknown schemas retain field numbers, repeated values and exact integers. */
export function decodeBinaryContent(bytes: Buffer, depth = 0): unknown {
  if (bytes.length > MAX_BYTES || depth > MAX_DEPTH) throw new Error("oversized property");
  const text = readableText(bytes);
  if (text !== null) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  try {
    const reader = protobuf.Reader.create(bytes);
    const fields: Record<string, unknown[]> = {};
    let count = 0;
    while (reader.pos < reader.len) {
      if (++count > 4096) throw new Error("too many property fields");
      const tag = reader.uint32();
      const field = tag >>> 3;
      if (!field) throw new Error("invalid property field");
      (fields[String(field)] ??= []).push(readWireValue(reader, tag & 7, depth));
    }
    return { fields };
  } catch {
    // Opaque bytes remain lossless and inspectable, without another Base64 layer.
    return Array.from(bytes);
  }
}

function preprocessProperty(value: unknown, tag: number, decode: PropertyDecoder): unknown {
  try {
    const bytes = encodedBytes(value);
    if (!bytes) return value;
    const text = readableText(bytes)?.trim();
    if (text?.startsWith("{") || text?.startsWith("[")) return JSON.parse(text);
    return decode(tag, bytes);
  } catch {
    return { decodeError: "属性解析失败" };
  }
}

/** Copy only changed branches, so retained content can be upgraded idempotently. */
export function preprocessPersonalContent(
  value: unknown,
  decode: PropertyDecoder,
  depth = 0,
): unknown {
  if (!value || typeof value !== "object") return value;
  if (depth > MAX_DEPTH) return { decodeError: "内容嵌套过深" };
  if (value instanceof Uint8Array) return Array.from(value);
  if (Array.isArray(value)) {
    const items = value.map((item) => preprocessPersonalContent(item, decode, depth + 1));
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  const record = value as Record<string, unknown>;
  if (record.encoding === "base64" && typeof record.data === "string") {
    try {
      return preprocessPersonalContent(
        decodeBinaryContent(encodedBytes(record)!, depth),
        decode,
        depth + 1,
      );
    } catch {
      return { decodeError: "属性解析失败" };
    }
  }
  const entries = Object.entries(record).map(([key, item]) => {
    const decoded =
      key === "property" && typeof record.tag === "number"
        ? preprocessProperty(item, record.tag, decode)
        : item;
    return [key, preprocessPersonalContent(decoded, decode, depth + 1)] as const;
  });
  return entries.some(([key, item]) => item !== record[key]) ? Object.fromEntries(entries) : value;
}
