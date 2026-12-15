import type {
  ProcessManagementAction,
  ProcessSnapshot,
  ProcessConfig,
} from "@getpaseo/protocol/process-management";
import { loadPersistedConfigAsync } from "../persisted-config.js";
import { getModelGatewayService } from "./service.js";
import path from "node:path";

export const MODEL_GATEWAY_PROCESS_ID = "model-gateway-local";
export async function gatewayProcessAction(home: string, action: ProcessManagementAction) {
  if (!("id" in action) || action.id !== MODEL_GATEWAY_PROCESS_ID) {
    if (action.type === "save" && action.config.id === MODEL_GATEWAY_PROCESS_ID)
      throw new Error("模型代理由独立登录服务管理，请在模型提供方页面修改代理配置。");
    return undefined;
  }
  const config = await loadPersistedConfigAsync(home);
  const service = getModelGatewayService(home, () => config.daemon?.arkConnections ?? {});
  if (action.type === "logs") {
    const result = await service.manage({ type: "logs" });
    return { logs: result.logs ?? "", cursor: null, events: [], eventCursor: null };
  }
  if (action.type === "start" || action.type === "stop" || action.type === "restart") {
    await service.manage({ type: action.type });
    return {};
  }
  throw new Error("独立模型代理支持启动、停止、重启；配置请在模型提供方页面管理。");
}
export async function gatewayProcessSnapshot(home: string): Promise<ProcessSnapshot[]> {
  const config = await loadPersistedConfigAsync(home);
  const service = getModelGatewayService(home, () => config.daemon?.arkConnections ?? {});
  const state = await service.status();
  if (!state.port || state.stage === "absent") return [];
  const processConfig: ProcessConfig = {
    id: MODEL_GATEWAY_PROCESS_ID,
    name: "LiteLLM 模型代理",
    command: "独立 LiteLLM 登录服务",
    executable: path.join(state.directory, "venv/bin/python"),
    args: [path.join(state.directory, "runner.py")],
    cwd: state.directory,
    port: state.port,
    healthUrl: `http://127.0.0.1:${state.port}/health/liveliness`,
    autoStart: true,
    autoRestart: true,
    kind: "command",
    startupTimeoutMs: 60000,
    stopTimeoutMs: 15000,
  };
  const status = state.running ? "running" : "stopped";
  return [
    {
      id: MODEL_GATEWAY_PROCESS_ID,
      config: processConfig,
      status: state.stage === "failed" && !state.running ? "failed" : status,
      pid: null,
      startedAt: null,
      checkedAt: new Date().toISOString(),
      portStatus: state.running ? "listening" : "free",
      healthStatus: "unchecked",
      restartCount: 0,
      error: state.error ?? null,
    },
  ];
}
