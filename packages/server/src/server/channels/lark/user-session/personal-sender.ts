/** Chatter identity is authoritative: personal gateway bot messages may have USER fromType. */
export function personalSenderType(raw: Record<string, unknown>): "app" | "user" {
  if (raw.senderChatterType === 2) return "app";
  if (raw.senderChatterType === 1) return "user";
  return raw.fromType === 2 ? "app" : "user";
}

export function withPersonalSenderType(
  raw: Record<string, unknown>,
  chatterType: number | undefined,
): Record<string, unknown> {
  return chatterType === 1 || chatterType === 2 ? { ...raw, senderChatterType: chatterType } : raw;
}
