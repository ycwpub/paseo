import type { Logger } from "pino";
import { describeLarkApiError, LarkApiError } from "./lark-api-request.js";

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
  return new LarkApiError(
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
