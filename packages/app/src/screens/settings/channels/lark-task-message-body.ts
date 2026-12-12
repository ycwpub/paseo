export function formatLarkTaskMessageBody(
  content: string,
  rawMessage?: Record<string, unknown> | null,
): string {
  // Personal-session raw content contains protobuf bytes encoded as Base64.
  // Its numeric message type distinguishes it from bot content JSON.
  if (typeof rawMessage?.type === "number") return content;
  const originalContent = rawMessage?.content;
  if (typeof originalContent !== "string") return content;
  try {
    return JSON.stringify(JSON.parse(originalContent), null, 2);
  } catch {
    return originalContent;
  }
}
