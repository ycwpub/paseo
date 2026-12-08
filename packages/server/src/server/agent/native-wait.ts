import type { NativeProviderWait } from "@getpaseo/protocol/agent-wait-state";

// Codex 0.169 CodexErrorInfo enum, not additionalDetails or retry message text.
export function codexProviderWait(info: unknown): NativeProviderWait | undefined {
  if (typeof info !== "string") return undefined;
  if (["serverOverloaded", "flexUnavailable", "policyCapacityUnavailable"].includes(info))
    return { subtype: "capacity", code: info };
  if (["rateLimitExceeded", "usageLimitExceeded", "sessionBudgetExceeded"].includes(info))
    return { subtype: "limit", code: info };
  return undefined;
}
// Claude SDK 0.3.246 SDKAssistantMessageError; caller must prove root prompt ownership.
export function claudeProviderWait(
  error: unknown,
  retryMs?: unknown,
): NativeProviderWait | undefined {
  if (error !== "overloaded" && error !== "rate_limit") return undefined;
  return {
    subtype: error === "overloaded" ? "capacity" : "limit",
    code: error,
    ...(typeof retryMs === "number" &&
    Number.isSafeInteger(retryMs) &&
    retryMs >= 0 &&
    retryMs <= 86_400_000
      ? { retryAfterMs: retryMs }
      : {}),
  };
}
// OpenCode SDK 1.14.46 ApiError: 429 proves rate limiting; 503 has no typed cause.
export function openCodeProviderWait(error: unknown): NativeProviderWait | undefined {
  if (
    error &&
    typeof error === "object" &&
    "name" in error &&
    error.name === "APIError" &&
    "data" in error &&
    error.data &&
    typeof error.data === "object" &&
    "statusCode" in error.data &&
    error.data.statusCode === 429
  )
    return { subtype: "limit", code: "http-429" };
  return undefined;
}
