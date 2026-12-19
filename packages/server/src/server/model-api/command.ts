import type { ProviderRuntimeSettings } from "../agent/provider-launch-config.js";
import { getNativeInferProviderSpec } from "./native-provider.js";
import type { ModelApiConfig } from "./config.js";
import { modelApiConfigPath, loadPersistedModelApiConfigSync } from "./store.js";

/**
 * B17 loopback 模型 API —— 只读状态视图（CLI 状态入口）。
 *
 * 脱敏硬约束：绝不包含 clientToken 明文，也不包含 grant 的 model 字段，
 * 仅保守输出别名列表。
 */

export interface ModelApiStatusView {
  provider: string;
  /** provider 是否支持独立零工具推理；不代表凭证、安装或运行验收通过。 */
  providerSupported: boolean;
  /** 已授权别名（仅 alias，不含真实 model）。 */
  grantAliases: string[];
  maxBodyBytes: number;
  maxConcurrency: number;
  defaultDeadlineMs: number;
  /** 脱敏：只报告 clientToken 是否已设置，绝不输出明文。 */
  clientTokenSet: boolean;
}

/** 从 ModelApiConfig 派生只读状态视图（纯函数，不含任何敏感明文）。 */
export function runLocalModelApiStatus(
  config: ModelApiConfig,
  settings?: ProviderRuntimeSettings,
): ModelApiStatusView {
  return {
    provider: config.provider,
    providerSupported: getNativeInferProviderSpec(config.provider, settings) !== undefined,
    grantAliases: config.grants.map((grant) => grant.alias),
    maxBodyBytes: config.maxBodyBytes,
    maxConcurrency: config.maxConcurrency,
    defaultDeadlineMs: config.defaultDeadlineMs,
    clientTokenSet: config.clientToken.length > 0,
  };
}

/** 从本机持久化配置派生只读状态；尚未配置返回 null。 */
export function resolveModelApiStatusFromHome(paseoHome: string): {
  enabled: boolean;
  view: ModelApiStatusView | null;
} {
  const config = loadPersistedModelApiConfigSync(paseoHome);
  return {
    enabled: config?.enabled === true,
    view: config ? runLocalModelApiStatus(config) : null,
  };
}

export { modelApiConfigPath };
