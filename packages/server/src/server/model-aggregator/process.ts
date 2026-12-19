import path from "node:path";
import type {
  ProcessManagementAction,
  ProcessSnapshot,
  ProcessConfig,
} from "@getpaseo/protocol/process-management";
import { getModelAggregatorService } from "./service.js";
import { loadAggregatorConfig } from "./store.js";
import { aggregatorDirectory } from "./paths.js";

export const MODEL_AGGREGATOR_PROCESS_ID = "model-aggregator-local";

export async function aggregatorProcessAction(home: string, action: ProcessManagementAction) {
  if (!("id" in action) || action.id !== MODEL_AGGREGATOR_PROCESS_ID) {
    if (action.type === "save" && action.config.id === MODEL_AGGREGATOR_PROCESS_ID)
      throw new Error("模型聚合代理由独立登录服务管理，请在模型聚合代理页面修改配置。");
    return undefined;
  }
  const service = getModelAggregatorService(home);
  if (action.type === "logs") {
    const result = await service.manage({ type: "logs", lines: 200 });
    return { logs: result.logs ?? "", cursor: null, events: [], eventCursor: null };
  }
  if (action.type === "start" || action.type === "stop" || action.type === "restart") {
    await service.manage({ type: action.type });
    return {};
  }
  throw new Error("模型聚合代理支持启动、停止、重启和查看日志；配置请在模型聚合代理页面管理。");
}

export async function aggregatorProcessSnapshot(home: string): Promise<ProcessSnapshot[]> {
  const config = await loadAggregatorConfig(aggregatorDirectory(home)).catch(() => undefined);
  if (!config) return [];
  const service = getModelAggregatorService(home);
  const state = await service.status();
  const running = state.running || state.health === true;
  const processConfig: ProcessConfig = {
    id: MODEL_AGGREGATOR_PROCESS_ID,
    name: "模型聚合代理",
    command: "独立 Node 登录服务",
    ...(state.nodePath ? { executable: state.nodePath } : {}),
    args: [path.join(state.directory, "aggregator-runner.mjs")],
    cwd: state.directory,
    port: config.port,
    healthUrl: `http://${config.host}:${config.port}/healthz`,
    autoStart: config.autostart,
    autoRestart: true,
    kind: "command",
    startupTimeoutMs: 60000,
    stopTimeoutMs: 15000,
  };
  let healthStatus: ProcessSnapshot["healthStatus"] = "unchecked";
  if (running) healthStatus = state.health ? "healthy" : "unhealthy";
  return [
    {
      id: MODEL_AGGREGATOR_PROCESS_ID,
      config: processConfig,
      status: running ? "running" : "stopped",
      pid: state.pid ?? null,
      startedAt: null,
      checkedAt: new Date().toISOString(),
      portStatus: running ? "listening" : "free",
      healthStatus,
      restartCount: 0,
      error: state.error ?? null,
    },
  ];
}
