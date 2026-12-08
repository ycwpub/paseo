/**
 * B18 零额外注入 —— 执行配置 websocket-server 运行时注册。
 *
 * bootstrap 在 host 接受连接前把 paseoHome 绑定到 host，websocket-server 经
 * getExecutionProfileRuntime 取数以派生 features.executionProfile，并把 paseoHome
 * 交给 ExecutionProfileSession 读写 execution-profile.json。
 */

export interface ExecutionProfileRuntime {
  paseoHome: string;
}

const runtimes = new WeakMap<object, ExecutionProfileRuntime>();

export function registerExecutionProfileRuntime(
  host: object,
  runtime: ExecutionProfileRuntime,
): () => void {
  if (runtimes.has(host)) throw new Error("Execution profile runtime already registered");
  runtimes.set(host, runtime);
  return () => {
    if (runtimes.get(host) === runtime) runtimes.delete(host);
  };
}

export function getExecutionProfileRuntime(host: object): ExecutionProfileRuntime | undefined {
  return runtimes.get(host);
}
