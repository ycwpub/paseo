import type { ModelApiManager } from "./manager.js";

/**
 * B17 loopback 模型 API —— websocket-server 运行时注册。
 *
 * bootstrap 在 host 接受连接前把 ModelApiManager 绑定到 host；manager 持久化配置、
 * 按请求动态生效，并同时服务 HTTP route、状态会话与调用列表。
 */

export type ModelApiRuntime = ModelApiManager;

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
