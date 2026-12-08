import type { ModelApiConfig } from "./config.js";
import type { ModelInvocationService } from "./service.js";
import type { ProviderRuntimeSettings } from "../agent/provider-launch-config.js";

/**
 * B17 loopback 模型 API —— websocket-server 运行时注册。
 *
 * bootstrap 在 host 接受连接前把已解析的 ModelApiConfig 与调用状态机绑定到 host，
 * websocket-server 经 getModelApiRuntime 取数以派生脱敏状态视图与调用列表。
 */

export interface ModelApiRuntime {
  config: ModelApiConfig;
  service: ModelInvocationService;
  runtimeSettings?: ProviderRuntimeSettings;
}

const runtimes = new WeakMap<object, ModelApiRuntime>();

export function registerModelApiRuntime(host: object, runtime: ModelApiRuntime): () => void {
  if (runtimes.has(host)) throw new Error("Model API runtime already registered");
  runtimes.set(host, runtime);
  return () => {
    if (runtimes.get(host) === runtime) runtimes.delete(host);
  };
}

export function getModelApiRuntime(host: object): ModelApiRuntime | undefined {
  return runtimes.get(host);
}
