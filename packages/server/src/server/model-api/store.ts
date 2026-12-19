// oxlint-disable-next-line paseo/no-sync-io -- 仅在 daemon 启动时读取一次小型配置
import { readFileSync } from "node:fs";
import path from "node:path";
import { writePrivateFileAtomicSync } from "../private-files.js";
import { ModelApiConfigSchema, type ModelApiConfig } from "./config.js";

/** 模型 API 持久化配置路径：$PASEO_HOME/model-api/config.json（私有目录 0700 / 文件 0600）。 */
export function modelApiConfigPath(paseoHome: string): string {
  return path.join(paseoHome, "model-api", "config.json");
}

/** 读取持久化配置；文件不存在或校验失败时都视为尚未配置。 */
export function loadPersistedModelApiConfigSync(paseoHome: string): ModelApiConfig | undefined {
  let raw: string;
  try {
    raw = readFileSync(modelApiConfigPath(paseoHome), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const parsed = ModelApiConfigSchema.safeParse(json);
  return parsed.success ? parsed.data : undefined;
}

export function savePersistedModelApiConfigSync(paseoHome: string, config: ModelApiConfig): void {
  writePrivateFileAtomicSync(modelApiConfigPath(paseoHome), JSON.stringify(config, null, 2));
}
