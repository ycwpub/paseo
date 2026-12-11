import type { Logger } from "pino";
import { describeLarkApiError, LarkApiError } from "./lark-api-request.js";
import {
  PASEO_LARK_TENANT_SCOPES,
  PASEO_LARK_USER_SCOPES,
} from "./lark-bot-capability-requirements.js";

const invalidChatErrors = new WeakSet<LarkApiError>();
const safePermissionScopes = new Set([...PASEO_LARK_TENANT_SCOPES, ...PASEO_LARK_USER_SCOPES]);

/** Preserve only a definitive classification; raw API messages remain private. */
export function isDefinitiveLarkInvalidChatError(error: unknown): boolean {
  return error instanceof LarkApiError && invalidChatErrors.has(error);
}

function describeSafePermissionFailure(error: LarkApiError): string {
  if (error.code !== 99991679 && error.code !== 99991672) return "";
  // Copy only locally declared scope names, never API text, links or credentials.
  const scopes = [
    ...new Set(
      (error.message.match(/[a-z][a-z0-9_.]*(?::[a-z0-9_.]+)+/gu) ?? []).filter((scope) =>
        safePermissionScopes.has(scope),
      ),
    ),
  ].sort();
  const names = scopes.length ? `（${scopes.join("、")}）` : "";
  return error.code === 99991679
    ? `：用户身份权限不足${names}，请确认应用已开通对应用户权限，再在 Paseo 中重新授权`
    : `：机器人身份权限不足${names}，请更新应用权限并等待管理员审批`;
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
      describeSafePermissionFailure(described),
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
