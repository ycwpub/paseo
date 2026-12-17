import { appendFile, chmod, mkdir, open, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import type {
  ModelGatewayDiagnosticCheck,
  ModelGatewayInstallation,
} from "@getpaseo/protocol/model-gateway";
import { writePrivateFileAtomic } from "../private-files.js";
import { asGatewayInstallError, sanitizeDiagnostic, type GatewayFailureStage } from "./errors.js";
import { configuredPipIndexUrls } from "./installer.js";

export const GATEWAY_INSTALL_LOG_MAX_BYTES = 256 * 1024;
export const GATEWAY_INSTALL_LOG_TAIL_BYTES = 32 * 1024;

export interface GatewayFailureSnapshot {
  timestamp: string;
  stage: GatewayFailureStage;
  message: string;
  detail?: string;
  command?: string;
  exitCode?: number | null;
  signal?: string;
  stderr?: string;
  directory: string;
  plan?: ModelGatewayInstallation;
  unit?: string;
  autostart?: string;
  diagnostics: string;
  rollback?: { recovered: boolean; errors: string[] };
}

export async function appendGatewayInstallLog(directory: string, message: string) {
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, "install.log");
    const line = `[${new Date().toISOString()}] ${sanitizeDiagnostic(message, [], 4_000)}\n`;
    const current = await stat(file).catch(() => undefined);
    if (current && current.size + Buffer.byteLength(line) > GATEWAY_INSTALL_LOG_MAX_BYTES) {
      const previous = await readFile(file, "utf8").catch(() => "");
      await writePrivateFileAtomic(file + ".1", previous.slice(-GATEWAY_INSTALL_LOG_MAX_BYTES));
      await writePrivateFileAtomic(file, line);
      return;
    }
    await appendFile(file, line, { mode: 0o600 });
    await chmod(file, 0o600).catch(() => {});
  } catch {
    /* Install logging must never hide the real installation failure. */
  }
}

export async function readGatewayFileTail(file: string, maxBytes: number): Promise<string> {
  try {
    const handle = await open(file, "r");
    try {
      const size = (await handle.stat()).size;
      const buffer = Buffer.alloc(Math.min(size, maxBytes));
      await handle.read(buffer, 0, buffer.length, Math.max(0, size - buffer.length));
      return buffer.toString();
    } finally {
      await handle.close();
    }
  } catch {
    return "";
  }
}

export async function saveGatewayFailureSnapshot(
  directory: string,
  snapshot: GatewayFailureSnapshot,
): Promise<string | undefined> {
  try {
    const folder = path.join(directory, "failures");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const stamp = snapshot.timestamp.replace(/[:.]/g, "-");
    const file = path.join(folder, `${stamp}-${snapshot.stage}.json`);
    await writePrivateFileAtomic(file, JSON.stringify(snapshot, null, 2));
    const names = (await readdir(folder)).filter((name) => name.endsWith(".json")).sort();
    for (const name of names.slice(0, Math.max(0, names.length - 5))) {
      await rm(path.join(folder, name), { force: true }).catch(() => {});
    }
    return file;
  } catch {
    return undefined;
  }
}

export async function updateGatewayFailureSnapshot(file: string, snapshot: GatewayFailureSnapshot) {
  await writePrivateFileAtomic(file, JSON.stringify(snapshot, null, 2)).catch(() => {});
}

function displayIndex(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return "pip 源";
  }
}

export function pythonDiagnostic(plan: ModelGatewayInstallation): ModelGatewayDiagnosticCheck {
  const item = plan.items.find((candidate) => candidate.component === "python");
  if (item?.error) {
    return { id: "python", label: "Python", status: "fail", message: item.error };
  }
  const version = plan.pythonVersion ?? item?.version ?? "";
  const operation = item?.operation ?? "未知";
  const file = item?.path ?? plan.paths.python;
  return {
    id: "python",
    label: "Python",
    status: "pass",
    message: `Python ${version} · ${operation} · ${file}`,
  };
}

export function venvDiagnostic(plan: ModelGatewayInstallation): ModelGatewayDiagnosticCheck {
  const item = plan.items.find((candidate) => candidate.component === "venv");
  if (item?.error) {
    return { id: "venv", label: "venv", status: "fail", message: item.error };
  }
  const action = item?.operation === "reuse" ? "可复用" : "将创建";
  return {
    id: "venv",
    label: "venv",
    status: "pass",
    message: `${action} · ${item?.path ?? plan.paths.venv}`,
  };
}

export function pipDiagnostic(plan: ModelGatewayInstallation): ModelGatewayDiagnosticCheck {
  const pip = plan.pip;
  if (!pip) {
    return {
      id: "pip",
      label: "pip",
      status: "warn",
      message: "当前环境未返回 pip 探测结果。",
    };
  }
  if (pip.operation === "unavailable") {
    return { id: "pip", label: "pip", status: "fail", message: pip.error ?? "pip 不可用。" };
  }
  if (pip.operation === "bootstrap") {
    return {
      id: "pip",
      label: "pip",
      status: "warn",
      message: "已有 venv 缺少 pip，安装时将自动引导。",
    };
  }
  if (pip.operation === "reuse") {
    return {
      id: "pip",
      label: "pip",
      status: "pass",
      message: pip.version ? `pip ${pip.version} 可用。` : "pip 可用。",
    };
  }
  return {
    id: "pip",
    label: "pip",
    status: "pass",
    message: "创建 venv 时会自动安装 pip。",
  };
}

export function litellmDiagnostic(plan: ModelGatewayInstallation): ModelGatewayDiagnosticCheck {
  const item = plan.items.find((candidate) => candidate.component === "litellm");
  if (item?.error) {
    return { id: "litellm", label: "LiteLLM", status: "fail", message: item.error };
  }
  if (item?.operation === "reuse") {
    return {
      id: "litellm",
      label: "LiteLLM",
      status: "pass",
      message: `LiteLLM ${item.version ?? ""} 已就绪。`,
    };
  }
  const action = item?.operation === "upgrade" ? "升级" : "安装";
  return {
    id: "litellm",
    label: "LiteLLM",
    status: "pass",
    message: `将${action} LiteLLM ${item?.version ?? ""}。`,
  };
}

export async function checkPipIndexReachability(
  plan: ModelGatewayInstallation,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ModelGatewayDiagnosticCheck> {
  const litellm = plan.items.find((item) => item.component === "litellm");
  const needsDownload =
    plan.items.some(
      (item) =>
        (item.component === "python" && item.operation === "download") ||
        (item.component === "installer" && item.operation === "download") ||
        (item.component === "venv" && item.operation === "create"),
    ) ||
    litellm?.operation === "install" ||
    litellm?.operation === "upgrade";
  if (!needsDownload) {
    return {
      id: "pip-index",
      label: "pip 源可达性",
      status: "pass",
      message: "当前计划无需下载 Python 或 LiteLLM 依赖，跳过索引检查。",
    };
  }
  let urls: string[];
  try {
    urls = configuredPipIndexUrls(env) ?? ["https://pypi.org/simple/"];
  } catch (error) {
    const failure = asGatewayInstallError(error, "pip");
    return {
      id: "pip-index",
      label: "pip 源可达性",
      status: "fail",
      message: failure.message,
    };
  }
  const failures: string[] = [];
  for (const url of urls) {
    const label = displayIndex(url);
    try {
      const response = await fetch(url, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(5_000),
      });
      await response.body?.cancel().catch(() => {});
      if (response.ok) {
        return {
          id: "pip-index",
          label: "pip 源可达性",
          status: "pass",
          message: `pip 源 ${label} 可访问（HTTP ${response.status}）。`,
        };
      }
      failures.push(`${label} 返回 HTTP ${response.status}`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      failures.push(`${label} 无法访问：${sanitizeDiagnostic(detail, [], 500)}`);
    }
  }
  return {
    id: "pip-index",
    label: "pip 源可达性",
    status: "fail",
    message: `无法访问 pip 源：${failures.join("；")}`,
  };
}
