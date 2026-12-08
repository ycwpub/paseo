/**
 * B15 外部实时接管 —— CLI discovery 入口。
 *
 * discovery 是纯 OS 枚举，无需 daemon：把 adapter.listProcesses() 的进程快照交给
 * discoverExternalSessions 推导独占 lease / 共享输入。attach/send/detach 需访问 daemon 内存态
 * manager（external-session-manager.ts 的 RPC 接线），属后续任务，本文件留白。
 */

import type { ExternalSessionAdapter } from "./external-session-adapter.js";
import { createExternalSessionAdapter } from "./external-session-adapter.js";
import {
  discoverExternalSessions,
  type ExternalSessionDescriptor,
  type ProcessSnapshot,
} from "./external-session-discovery.js";

export interface ExternalSessionDiscoverResult {
  sessions: ExternalSessionDescriptor[];
  processes: ProcessSnapshot[];
}

/**
 * 枚举可接管的外部原生会话（discovery）。listProcesses 抛错时向上传播（不吞），由 CLI 侧做
 * 错误包装。默认 adapter 会在调用进程里执行 `ps`，这是 discovery 的预期行为（纯读、无副作用）。
 */
export async function runLocalExternalSessionDiscover(options?: {
  adapter?: ExternalSessionAdapter;
}): Promise<ExternalSessionDiscoverResult> {
  const adapter = options?.adapter ?? createExternalSessionAdapter({});
  const processes = await adapter.listProcesses();
  const sessions = discoverExternalSessions(processes);
  return { sessions, processes };
}
