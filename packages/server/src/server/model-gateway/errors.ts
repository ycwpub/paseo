import path from "node:path";

export type GatewayFailureStage =
  | "python"
  | "venv"
  | "pip"
  | "litellm"
  | "configuration"
  | "unit"
  | "start"
  | "health"
  | "rollback";

export const GATEWAY_STAGE_LABELS: Record<GatewayFailureStage, string> = {
  python: "Python 环境",
  venv: "Python 虚拟环境",
  pip: "pip 依赖安装",
  litellm: "LiteLLM 验证",
  configuration: "代理配置",
  unit: "登录自启服务",
  start: "服务启动",
  health: "健康检查",
  rollback: "失败恢复",
};

export interface GatewayInstallErrorOptions {
  stage: GatewayFailureStage;
  detail?: string;
  command?: string;
  exitCode?: number | null;
  signal?: string;
  stderr?: string;
  cause?: unknown;
}

export class GatewayInstallError extends Error {
  readonly stage: GatewayFailureStage;
  readonly detail?: string;
  readonly command?: string;
  readonly exitCode?: number | null;
  readonly signal?: string;
  readonly stderr?: string;

  constructor(message: string, options: GatewayInstallErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "GatewayInstallError";
    this.stage = options.stage;
    this.detail =
      options.detail === undefined
        ? undefined
        : sanitizeDiagnostic(options.detail, undefined, 12_000);
    this.command =
      options.command === undefined
        ? undefined
        : sanitizeDiagnostic(options.command, undefined, 2_000);
    this.exitCode = options.exitCode;
    this.signal = options.signal;
    this.stderr =
      options.stderr === undefined
        ? undefined
        : sanitizeDiagnostic(options.stderr, undefined, 8_000);
  }
}

const SECRET_ENV_PATTERN = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIAL|PRIVATE_?KEY)/i;

export function collectGatewaySecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const values = new Set<string>();
  for (const [key, value] of Object.entries(env)) {
    if (!value || value.length < 4 || !SECRET_ENV_PATTERN.test(key)) continue;
    if (/^(?:true|false|null|undefined|\d+)$/i.test(value)) continue;
    values.add(value);
    if (values.size >= 64) break;
  }
  return [...values];
}

function truncateDiagnostic(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const marker = "\n…（中间内容已截断）\n";
  const half = Math.max(0, Math.floor((maxLength - marker.length) / 2));
  return text.slice(0, half) + marker + text.slice(-half);
}

function stripAnsiSequences(value: string): string {
  let result = "";
  let index = 0;
  while (index < value.length) {
    const code = value.charCodeAt(index);
    if (code !== 27) {
      result += value[index];
      index++;
      continue;
    }
    const next = value.charCodeAt(index + 1);
    if (next === 91) {
      index += 2;
      while (index < value.length) {
        const current = value.charCodeAt(index);
        index++;
        if (current >= 64 && current <= 126) break;
      }
      continue;
    }
    if (next === 93) {
      index += 2;
      while (index < value.length) {
        const current = value.charCodeAt(index);
        if (current === 7) {
          index++;
          break;
        }
        if (current === 27 && value.charCodeAt(index + 1) === 92) {
          index += 2;
          break;
        }
        index++;
      }
      continue;
    }
    index++;
  }
  return result;
}

export function sanitizeDiagnostic(
  value: string,
  secrets: readonly string[] = collectGatewaySecrets(),
  maxLength = 12_000,
): string {
  let text = stripAnsiSequences(value).replace(/\r\n/g, "\n");
  for (const secret of secrets) {
    if (secret.length >= 4) text = text.split(secret).join("[REDACTED]");
  }
  text = text
    .replace(/\b(Authorization|Proxy-Authorization)\s*[:=]\s*[^\r\n]+/gi, "$1: [REDACTED]")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]")
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+)(?::[^/\s@]*)?@/gi, "$1[REDACTED]@")
    .replace(
      /([?&](?:token|api[_-]?key|key|secret|password|passwd|signature|sig|credential|auth)=)[^&#\s]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /\b([A-Za-z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL)[A-Za-z0-9_]*)=([^\s"'`]+)/gi,
      "$1=[REDACTED]",
    )
    .replace(
      /\b(token|api[_-]?key|secret|password|passwd|access_token|refresh_token)=([^\s&"']+)/gi,
      "$1=[REDACTED]",
    )
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[REDACTED]");
  return truncateDiagnostic(text.trim(), maxLength);
}

export function gatewayCommandError(
  command: string,
  args: readonly string[],
  error: unknown,
  options: {
    stage: GatewayFailureStage;
    message?: string;
    redact?: readonly string[];
  },
): GatewayInstallError {
  const info =
    error && typeof error === "object"
      ? (error as {
          code?: unknown;
          signal?: unknown;
          stderr?: unknown;
          stdout?: unknown;
          message?: unknown;
        })
      : {};
  const secrets = [...collectGatewaySecrets(), ...(options.redact ?? [])];
  const rawStderr = typeof info.stderr === "string" ? info.stderr : "";
  const rawStdout = typeof info.stdout === "string" ? info.stdout : "";
  const rawMessage = error instanceof Error ? error.message : String(error ?? "");
  const stderr = sanitizeDiagnostic(rawStderr, secrets, 8_000);
  const stdout = sanitizeDiagnostic(rawStdout, secrets, 2_000);
  const detail = [stderr, stdout ? `stdout:\n${stdout}` : ""].filter(Boolean).join("\n");
  const exitCode = typeof info.code === "number" ? info.code : null;
  const signal = typeof info.signal === "string" ? info.signal : undefined;
  const commandLine = sanitizeDiagnostic([command, ...args].join(" "), secrets, 2_000);
  const message =
    options.message ?? `命令执行失败：${path.basename(command)} ${args[0] ?? ""}`.trim();
  return new GatewayInstallError(sanitizeDiagnostic(message, secrets, 2_000), {
    stage: options.stage,
    detail: detail || sanitizeDiagnostic(rawMessage, secrets, 4_000),
    command: commandLine,
    exitCode,
    signal,
    stderr: stderr || undefined,
    cause: error,
  });
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return String(error ?? "");
}

export function asGatewayInstallError(
  error: unknown,
  fallbackStage: GatewayFailureStage,
): GatewayInstallError {
  if (error instanceof GatewayInstallError) return error;
  const secrets = collectGatewaySecrets();
  const message = sanitizeDiagnostic(errorMessage(error), secrets, 2_000) || "模型代理安装失败";
  const detail =
    error instanceof Error && error.stack
      ? sanitizeDiagnostic(error.stack, secrets, 8_000)
      : undefined;
  return new GatewayInstallError(message, {
    stage: fallbackStage,
    detail,
    cause: error,
  });
}

export function formatGatewayDiagnostics(
  error: GatewayInstallError,
  extra: {
    directory?: string;
    autostart?: string;
    rollback?: string;
    snapshot?: string;
  } = {},
): string {
  const lines = [
    `失败阶段：${GATEWAY_STAGE_LABELS[error.stage]} (${error.stage})`,
    `原因：${error.message}`,
  ];
  if (error.command) lines.push(`命令：${error.command}`);
  if (error.exitCode !== null && error.exitCode !== undefined) {
    lines.push(`退出码：${error.exitCode}`);
  }
  if (error.signal) lines.push(`信号：${error.signal}`);
  if (error.detail) lines.push(`详细信息：\n${error.detail}`);
  else if (error.stderr) lines.push(`错误输出：\n${error.stderr}`);
  if (extra.directory) lines.push(`独立目录：${extra.directory}`);
  if (extra.autostart) lines.push(`自启/服务诊断：\n${extra.autostart}`);
  if (extra.rollback) lines.push(`回滚结果：${extra.rollback}`);
  if (extra.snapshot) lines.push(`失败快照：${extra.snapshot}`);
  return sanitizeDiagnostic(lines.join("\n"));
}
