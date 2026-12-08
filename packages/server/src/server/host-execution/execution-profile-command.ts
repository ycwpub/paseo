import type { ExecutionProfileConfig } from "./execution-profile.js";
import {
  loadExecutionProfileConfig,
  saveExecutionProfileConfig,
} from "./execution-profile-persistence.js";

/**
 * B18 零额外注入 —— CLI 执行配置保存/恢复入口。
 *
 * 供 CLI 经 @getpaseo/server/extensions 调用；App UI 的配置入口属后续任务，本文件留白。
 * get/set 均为本地同步操作（纯文件读写，无 daemon），config 校验由 persistence 层的
 * ExecutionProfileConfigSchema.parse 负责，抛错向上传播（中文信息已在 persistence 层）。
 */

export interface ExecutionProfileCommandResult {
  config: ExecutionProfileConfig;
}

/** 读取当前执行 profile 配置；文件不存在时返回默认配置。 */
export function runLocalExecutionProfileGet(paseoHome: string): ExecutionProfileCommandResult {
  return { config: loadExecutionProfileConfig(paseoHome) };
}

/** 保存执行 profile 配置；校验失败/写失败抛错向上传播。 */
export function runLocalExecutionProfileSet(
  paseoHome: string,
  config: ExecutionProfileConfig,
): ExecutionProfileCommandResult {
  saveExecutionProfileConfig(paseoHome, config);
  return { config };
}
