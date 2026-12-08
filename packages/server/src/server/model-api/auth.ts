import { isIP } from "node:net";
import { resolveGrantedModel, type ModelApiConfig } from "./config.js";

/**
 * B17 loopback 模型 API —— 鉴权。
 *
 * mandatory client token + 模型别名授权 + Origin 拒绝（仅本机 loopback/网卡 host）。
 * 任一不满足即拒绝，不执行模型调用。
 */

export type AuthRejectReason =
  | "missing-token"
  | "invalid-token"
  | "origin-rejected"
  | "model-not-granted";

export type AuthDecision =
  | { allow: true; model: string }
  | { allow: false; reason: AuthRejectReason };

export interface LoopbackRequest {
  /** `Authorization` 头，形如 `Bearer <token>`。 */
  authorization: string | null;
  /** `Origin` 头；缺失或非本机 host 一律拒绝。 */
  origin: string | null;
  /** 客户端请求的模型别名。 */
  model: string;
}

export function parseBearerToken(authorization: string | null): string | null {
  if (!authorization) return null;
  const match = /^Bearer\s+(\S+)$/u.exec(authorization.trim());
  return match ? match[1] : null;
}

/** 仅接受本机 loopback host（127.x / ::1 / localhost），确定性、不依赖网卡枚举。 */
export function isLoopbackHost(host: string): boolean {
  const trimmed = host.trim().toLowerCase();
  // `new URL(origin).hostname` 对 IPv6 返回带方括号的 "[::1]"，先剥离。
  const normalized =
    trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  if (normalized === "localhost" || normalized === "::1") return true;
  const version = isIP(normalized);
  if (version === 4) return normalized.startsWith("127.");
  return false;
}

export function isLoopbackOriginAllowed(origin: string | null): boolean {
  if (!origin) return false;
  try {
    return isLoopbackHost(new URL(origin).hostname);
  } catch {
    return false;
  }
}

export function authorizeLoopbackRequest(
  config: ModelApiConfig,
  request: LoopbackRequest,
): AuthDecision {
  const token = parseBearerToken(request.authorization);
  if (!token) return { allow: false, reason: "missing-token" };
  if (token !== config.clientToken) return { allow: false, reason: "invalid-token" };
  if (!isLoopbackOriginAllowed(request.origin)) return { allow: false, reason: "origin-rejected" };
  const model = resolveGrantedModel(config, request.model);
  if (!model) return { allow: false, reason: "model-not-granted" };
  return { allow: true, model };
}
