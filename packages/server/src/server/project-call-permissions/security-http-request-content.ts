import type { SecurityHttpRequestContent } from "@getpaseo/protocol/messages";

const MAX_PREVIEW_BYTES = 16_384;
const MAX_CONTENT_TYPE_BYTES = 256;
const MAX_CAPTURE_INPUT_BYTES = 16 * 1024 * 1024;
const REDACTED = "[REDACTED]";
const SENSITIVE_FIELD =
  /(?:token|password|secret|authorization|cookie|apikey|secretkey|privatekey|signingkey)$/u;

interface CaptureSecurityHttpRequestContentInput {
  url: string | URL;
  body?: BodyInit | null;
  headers?: HeadersInit;
  encrypted?: boolean;
}

function boundedPreview(value: string): string {
  const bytes = Buffer.from(value);
  if (bytes.length <= MAX_PREVIEW_BYTES) return value;
  let end = MAX_PREVIEW_BYTES;
  while ((bytes[end]! & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString("utf8");
}

function isSensitiveName(key: string): boolean {
  return SENSITIVE_FIELD.test(key.replace(/[^a-z0-9]/giu, "").toLowerCase());
}

function containsPrivateKeyPem(value: string): boolean {
  const begin = value.indexOf("-----BEGIN");
  return begin >= 0 && value.indexOf("PRIVATE KEY", begin) >= 0;
}

interface RedactedText {
  text: string;
  redacted: boolean;
}

function redactAssignments(value: string): RedactedText {
  const keyCharacter = /^[a-z0-9_.-]$/iu;
  const parts: string[] = [];
  let index = 0;
  let start = 0;
  while (index < value.length) {
    if (!keyCharacter.test(value[index]!)) {
      index += 1;
      continue;
    }
    const keyStart = index;
    while (keyCharacter.test(value[index] ?? "")) index += 1;
    const key = value.slice(keyStart, index);
    if (value[index] === '"' || value[index] === "'") index += 1;
    while (value[index] === " " || value[index] === "\t") index += 1;
    const delimiter = value[index];
    if ((delimiter !== ":" && delimiter !== "=") || !isSensitiveName(key)) continue;
    index += 1;
    while (value[index] === " " || value[index] === "\t") index += 1;
    // Discard the entire line value, including Cookie values and multiple assignments.
    parts.push(value.slice(start, index), REDACTED);
    while (index < value.length && value[index] !== "\r" && value[index] !== "\n") index += 1;
    start = index;
  }
  parts.push(value.slice(start));
  return { text: parts.join(""), redacted: parts.length > 1 };
}

function knownBodySize(body: BodyInit | null | undefined): number | null {
  if (body == null) return 0;
  if (typeof body === "string") return Buffer.byteLength(body);
  if (body instanceof Blob) return body.size;
  if (ArrayBuffer.isView(body) || body instanceof ArrayBuffer) return body.byteLength;
  return null;
}

function inferredContentType(input: CaptureSecurityHttpRequestContentInput): string {
  const header = new Headers(input.headers).get("content-type");
  if (header) return header;
  if (typeof input.body === "string") return "text/plain;charset=UTF-8";
  if (input.body instanceof URLSearchParams)
    return "application/x-www-form-urlencoded;charset=UTF-8";
  if (input.body instanceof Blob) return input.body.type;
  if (input.body instanceof FormData) return "multipart/form-data";
  return "";
}

async function bodyBytes(body: BodyInit | null | undefined): Promise<Uint8Array | null> {
  if (body == null) return new Uint8Array();
  if (typeof body === "string") return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString());
  if (ArrayBuffer.isView(body))
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (body instanceof Blob) {
    try {
      return new Uint8Array(await body.arrayBuffer());
    } catch {
      return null;
    }
  }
  return null;
}

function isEncodedBody(headers: Headers, contentType: string): boolean {
  const encoding = headers.get("content-encoding")?.trim().toLowerCase();
  const charset = /charset\s*=\s*"?([^;"\s]+)/iu.exec(contentType)?.[1]?.toLowerCase();
  return Boolean(
    (encoding && encoding !== "identity") ||
    (charset && !["utf-8", "utf8", "us-ascii"].includes(charset)),
  );
}

function textBodyFormat(contentType: string | null): "json" | "form" | "text" | null {
  if (contentType === "application/json" || contentType?.endsWith("+json")) return "json";
  if (contentType === "application/x-www-form-urlencoded") return "form";
  return contentType?.startsWith("text/") ? "text" : null;
}

function decodePlainText(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    for (const character of text) {
      const code = character.charCodeAt(0);
      if ((code < 32 && ![9, 10, 13].includes(code)) || code === 127) return null;
    }
    return text;
  } catch {
    return null;
  }
}

export async function captureSecurityHttpRequestContent(
  input: CaptureSecurityHttpRequestContentInput,
): Promise<SecurityHttpRequestContent> {
  let redacted = false;
  function redactText(value: string): string {
    if (containsPrivateKeyPem(value)) {
      redacted = true;
      return REDACTED;
    }
    if (/^\s*[{[]/u.test(value)) {
      try {
        return JSON.stringify(JSON.parse(value), redactField);
      } catch {
        redacted = true;
        return REDACTED;
      }
    }
    const assignments = redactAssignments(value);
    redacted ||= assignments.redacted;
    value = assignments.text;
    return value.replace(/\b(Bearer|Basic)\s+[a-z0-9._~+/=-]+/giu, (_match, scheme: string) => {
      redacted = true;
      return `${scheme} ${REDACTED}`;
    });
  }
  function redactField(key: string, value: unknown): unknown {
    if (isSensitiveName(key)) {
      redacted = true;
      return REDACTED;
    }
    return typeof value === "string" ? redactText(value) : value;
  }
  function redactParameters(parameters: URLSearchParams): string {
    const result = new URLSearchParams();
    for (const [key, value] of parameters) {
      result.append(redactText(key), String(redactField(key, value)));
    }
    return result.toString();
  }
  const fullQuery = redactParameters(new URL(input.url).searchParams);
  const headers = new Headers(input.headers);
  const rawContentType = inferredContentType(input);
  const redactedContentType = redactText(rawContentType);
  const mediaType = redactedContentType.split(";")[0]!.trim().toLowerCase();
  const contentType = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(mediaType)
    ? mediaType.slice(0, MAX_CONTENT_TYPE_BYTES)
    : null;
  const content: SecurityHttpRequestContent = {
    query: boundedPreview(fullQuery),
    body: null,
    contentType,
    bodyBytes: null,
    bodyStatus: "unavailable",
    truncated:
      Buffer.byteLength(fullQuery) > MAX_PREVIEW_BYTES || mediaType.length > MAX_CONTENT_TYPE_BYTES,
    redacted,
  };
  if (input.encrypted) {
    return { ...content, bodyStatus: "encrypted" };
  }
  if (input.body instanceof FormData) return { ...content, bodyStatus: "binary" };
  const bodySource = input.body instanceof URLSearchParams ? input.body.toString() : input.body;
  content.bodyBytes = knownBodySize(bodySource);
  if (content.bodyBytes !== null && content.bodyBytes > MAX_CAPTURE_INPUT_BYTES) {
    return { ...content, truncated: true };
  }
  if (content.bodyBytes === 0) return { ...content, bodyStatus: "empty" };
  if (content.bodyBytes === null) return content;
  if (isEncodedBody(headers, rawContentType)) {
    return { ...content, bodyStatus: "encoded" };
  }
  const format = textBodyFormat(contentType);
  if (!format) return { ...content, bodyStatus: "binary" };
  const bytes = await bodyBytes(bodySource);
  if (!bytes) return content;
  const text = decodePlainText(bytes);
  if (text === null) return { ...content, bodyStatus: "binary" };
  if (containsPrivateKeyPem(text)) return { ...content, redacted: true };
  try {
    let body: string;
    if (format === "json" || /^\s*[{[]/u.test(text)) {
      body = JSON.stringify(JSON.parse(text), redactField);
    } else if (format === "form") {
      body = redactParameters(new URLSearchParams(text));
    } else {
      body = redactText(text);
    }
    return {
      ...content,
      body: boundedPreview(body),
      bodyStatus: "captured",
      truncated: content.truncated || Buffer.byteLength(body) > MAX_PREVIEW_BYTES,
      redacted,
    };
  } catch {
    // Malformed JSON cannot be safely redacted field-by-field.
    return { ...content, redacted: true };
  }
}
