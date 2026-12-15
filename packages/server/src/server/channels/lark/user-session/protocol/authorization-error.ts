/** Preserve native authorization refusals even before persisted account state catches up. */
export function isLarkProtocolAuthorizationFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as { code?: unknown; message?: unknown };
  if (typeof failure.code !== "string") return false;
  if (
    [
      "LARK_TICKET_FAILED",
      "LARK_STOPPED",
      "LARK_SESSION_MISSING",
      "LARK_GATEWAY_STATUS",
      "LARK_MEDIA_UPLOAD_AUTH",
    ].includes(failure.code)
  )
    return true;
  return (
    failure.code === "LARK_GATEWAY_HTTP" &&
    typeof failure.message === "string" &&
    /\bHTTP (?:401|403)\b/u.test(failure.message)
  );
}
