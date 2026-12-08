import type { ExternalSessionAdapter } from "./external-session-adapter.js";
import type { ExternalSessionManager } from "./external-session-manager.js";

/**
 * B15 外部实时接管 —— websocket-server 运行时注册。
 *
 * bootstrap 在 host 接受连接前把 daemon 内存态的 manager 与 adapter 绑定到 host，
 * websocket-server 经 getExternalSessionRuntime 取数以派生脱敏视图与受控写操作。
 */

export interface ExternalSessionRuntime {
  manager: ExternalSessionManager;
  adapter: ExternalSessionAdapter;
}

const runtimes = new WeakMap<object, ExternalSessionRuntime>();

export function registerExternalSessionRuntime(
  host: object,
  runtime: ExternalSessionRuntime,
): () => void {
  if (runtimes.has(host)) throw new Error("External session runtime already registered");
  runtimes.set(host, runtime);
  return () => {
    if (runtimes.get(host) === runtime) runtimes.delete(host);
  };
}

export function getExternalSessionRuntime(host: object): ExternalSessionRuntime | undefined {
  return runtimes.get(host);
}
