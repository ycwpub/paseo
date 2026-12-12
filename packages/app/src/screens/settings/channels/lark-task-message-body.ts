export function formatLarkTaskMessageBody(
  content: string,
  rawMessage?: Record<string, unknown> | null,
): string {
  const originalContent = rawMessage?.content;
  if (typeof originalContent !== "string") return content;
  try {
    return JSON.stringify(JSON.parse(originalContent), null, 2);
  } catch {
    // COMPAT(lark-personal-content): added in v0.19.2, remove after 2027-06-13.
    // Old hosts still send Base64; decoding belongs to the host protocol boundary.
    if (typeof rawMessage?.type === "number") return content;
    return originalContent;
  }
}
