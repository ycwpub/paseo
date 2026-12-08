import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { ensurePrivateFile, writePrivateFileAtomicSync } from "../private-files.js";
import { ExecutionProfileConfigSchema, type ExecutionProfileConfig } from "./execution-profile.js";

/**
 * B18 零额外注入 —— 执行配置持久化（保存/恢复）。
 *
 * 负责把可选的执行 profile 持久化到 paseo home 下的 `execution-profile.json`。
 * 复用 execution-profile.ts 中的 ExecutionProfileConfigSchema 做校验，私有文件权限
 * （0600）由 private-files.js 的 ensurePrivateFile / writePrivateFileAtomicSync 保证。
 *
 * 边界：本文件只做执行配置的持久化（保存/恢复）。CLI / App 的具体入口命令与 UI、
 * 以及「可靠 final collection」属于后续接线，不在本文件实现。
 */

/** 默认执行配置：保持现有模式（zeroInjection: false），不额外注入零模式。 */
export const DEFAULT_EXECUTION_PROFILE_CONFIG: ExecutionProfileConfig = {
  zeroInjection: false,
};

/** 返回执行配置持久化文件的绝对路径。 */
export function getExecutionProfilePath(paseoHome: string): string {
  return path.join(paseoHome, "execution-profile.json");
}

/**
 * 加载执行配置。
 *
 * - 文件不存在：返回 DEFAULT_EXECUTION_PROFILE_CONFIG（可选 profile，不强制创建默认
 *   文件，与「persisted optional」一致）。
 * - 文件存在：ensurePrivateFile 修复私有权限后 readFileSync + JSON.parse +
 *   ExecutionProfileConfigSchema.safeParse；非法 JSON / 非法 schema 抛带中文信息且含
 *   文件路径的 Error。
 */
export function loadExecutionProfileConfig(paseoHome: string): ExecutionProfileConfig {
  const filePath = getExecutionProfilePath(paseoHome);

  if (!existsSync(filePath)) {
    return DEFAULT_EXECUTION_PROFILE_CONFIG;
  }

  let raw: string;
  try {
    ensurePrivateFile(filePath);
    raw = readFileSync(filePath, "utf-8");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`执行配置读取失败：${filePath}：${message}`, { cause: err });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`执行配置 JSON 非法：${filePath}：${message}`, { cause: err });
  }

  const result = ExecutionProfileConfigSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`执行配置 schema 非法：${filePath}：\n${issues}`);
  }

  return result.data;
}

/**
 * 保存执行配置。
 *
 * 先经 ExecutionProfileConfigSchema.parse 校验，再 writePrivateFileAtomicSync 原子写入
 * （0600 权限），末尾补换行；写失败抛带中文信息且含文件路径与 cause 的 Error。
 */
export function saveExecutionProfileConfig(
  paseoHome: string,
  config: ExecutionProfileConfig,
): void {
  const filePath = getExecutionProfilePath(paseoHome);
  const validated = ExecutionProfileConfigSchema.parse(config);

  try {
    writePrivateFileAtomicSync(filePath, JSON.stringify(validated, null, 2) + "\n");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`执行配置保存失败：${filePath}：${message}`, { cause: err });
  }
}
