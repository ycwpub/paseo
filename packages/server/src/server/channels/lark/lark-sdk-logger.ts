import type { Logger } from "pino";
import { describeLarkApiError, LarkApiError } from "./lark-api-request.js";

const invalidChatErrors = new WeakSet<LarkApiError>();

/** Preserve only a definitive classification; raw API messages remain private. */
export function isDefinitiveLarkInvalidChatError(error: unknown): boolean {
  return error instanceof LarkApiError && invalidChatErrors.has(error);
}

export function safeLarkTransportError(error: unknown): LarkApiError {
  const described = describeLarkApiError(error);
  const logId =
    described.logId && /^[a-zA-Z0-9_-]{1,128}$/u.test(described.logId) ? described.logId : null;
  const transportCode = described.transportCode;
  let transportDescription = "连接失败";
  if (transportCode === "ENOTFOUND" || transportCode === "EAI_AGAIN") {
    transportDescription = "DNS 解析失败";
  } else if (transportCode === "ETIMEDOUT" || transportCode === "ECONNABORTED") {
    transportDescription = "请求超时";
  }
  const transportDetail =
    transportCode === null ? "" : `: ${transportDescription} (${transportCode})`;
  const safe = new LarkApiError(
    [
      "Lark request failed",
      transportDetail,
      described.httpStatus === null ? "" : ` (HTTP ${described.httpStatus})`,
      described.code === null ? "" : ` (code: ${described.code})`,
    ].join(""),
    {
      code: described.code,
      logId,
      retryAfterMs: described.retryAfterMs,
      transportCode,
      httpStatus: described.httpStatus,
    },
  );
  if (
    isDefinitiveLarkInvalidChatError(error) ||
    (described.httpStatus !== 401 &&
      described.httpStatus !== 403 &&
      ![99991663, 99991668, 99991672, 99991679].includes(described.code ?? 0) &&
      !/permission|authority|unauthori[sz]ed|forbidden|denied|privilege|outside chat|not (?:in|a member)/iu.test(
        described.message,
      ) &&
      /\binvalid chat_?id\b|\bchat_?id is invalid\b|\bchat (?:does not exist|not found|is dissolved)\b/iu.test(
        described.message,
      ))
  )
    invalidChatErrors.add(safe);
  return safe;
}

/** SDK arguments include Axios requests, headers and raw messages. Never serialize them. */
export function createLarkSdkLogger(logger?: Logger) {
  const emit = (level: "trace" | "debug" | "info" | "warn" | "error", args: unknown[]) => {
    if (!logger) return;
    const summary: Record<string, number> = {};
    for (const value of args) {
      if (!value || typeof value !== "object") continue;
      for (const key of ["code", "status", "statusCode"] as const) {
        const field = Object.getOwnPropertyDescriptor(value, key)?.value;
        if (typeof field === "number" && Number.isFinite(field)) summary[key] = field;
      }
    }
    logger[level](summary, "Lark SDK event");
  };
  return {
    trace: (...args: unknown[]) => emit("trace", args),
    debug: (...args: unknown[]) => emit("debug", args),
    info: (...args: unknown[]) => emit("info", args),
    warn: (...args: unknown[]) => emit("warn", args),
    error: (...args: unknown[]) => emit("error", args),
  };
}
