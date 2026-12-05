export function formatLarkTaskMessageBody(
  content: string,
  rawMessage?: Record<string, unknown> | null,
): string {
  const originalContent = rawMessage?.content;
  if (typeof originalContent !== "string") return content;
  try {
    return JSON.stringify(JSON.parse(originalContent), null, 2);
  } catch {
    return originalContent;
  }
}
