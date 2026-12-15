import type { ProcessConfig } from "@getpaseo/protocol/process-management";

export interface ProcessFormFields {
  name: string;
  command: string;
  executable: string;
  args: string;
  env: string;
  cwd: string;
  port: string;
  healthUrl: string;
  startupTimeoutMs: string;
  stopTimeoutMs: string;
  stopCommand: string;
  statusCommand: string;
  autoStart: boolean;
  autoRestart: boolean;
  kind: "command" | "ferry";
}

export interface ProcessFormState {
  fields: ProcessFormFields;
  errors: Partial<Record<keyof ProcessFormFields, string>>;
  canSave: boolean;
}

function positiveInteger(value: string, max: number): boolean {
  return /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= max;
}

function validate(fields: ProcessFormFields): ProcessFormState {
  const errors: ProcessFormState["errors"] = {};
  if (!fields.name.trim()) errors.name = "请输入名称";
  if (!fields.command.trim() && !fields.executable.trim())
    errors.command = "请输入启动指令或可执行文件";
  try {
    parseArgs(fields.args);
  } catch {
    errors.args = "参数需为 JSON 字符串数组";
  }
  try {
    parseEnv(fields.env);
  } catch {
    errors.env = "请填写环境变量名到主机变量名的 JSON 对象";
  }
  if (!/^(?:\/|[A-Za-z]:[\\/])/.test(fields.cwd.trim())) errors.cwd = "请输入主机上的绝对目录";
  if (!positiveInteger(fields.port, 65535)) errors.port = "端口需为 1 至 65535 的整数";
  if (!positiveInteger(fields.startupTimeoutMs, 300000) || Number(fields.startupTimeoutMs) < 100)
    errors.startupTimeoutMs = "启动超时需为 100 至 300000 毫秒";
  if (!positiveInteger(fields.stopTimeoutMs, 300000) || Number(fields.stopTimeoutMs) < 100)
    errors.stopTimeoutMs = "停止宽限需为 100 至 300000 毫秒";
  if (fields.healthUrl.trim()) {
    try {
      const url = new URL(fields.healthUrl.trim());
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
        throw new Error("invalid URL");
    } catch {
      errors.healthUrl = "请输入不含账号密码的 HTTP(S) 地址";
    }
  }
  return { fields, errors, canSave: Object.keys(errors).length === 0 };
}

function parseArgs(value: string): string[] {
  const parsed: unknown = JSON.parse(value.trim() || "[]");
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string"))
    throw new Error("invalid arguments");
  return parsed;
}

function parseEnv(value: string): Record<string, string> {
  const parsed: unknown = JSON.parse(value.trim() || "{}");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("invalid environment");
  const variable = /^[A-Za-z_][A-Za-z0-9_]*$/;
  for (const [key, ref] of Object.entries(parsed)) {
    if (!variable.test(key) || typeof ref !== "string" || !variable.test(ref))
      throw new Error("invalid reference");
  }
  return parsed as Record<string, string>;
}

function initialFields(
  config: ProcessConfig | undefined,
  preset: "command" | "ferry",
): ProcessFormFields {
  const ferry = preset === "ferry";
  const defaults: ProcessFormFields = {
    name: ferry ? "Ferry" : "",
    command: ferry ? "ferry start --port 8790" : "",
    executable: "",
    args: "[]",
    env: "{}",
    cwd: "/",
    port: ferry ? "8790" : "",
    healthUrl: ferry ? "http://127.0.0.1:8790/v1/models" : "",
    startupTimeoutMs: "15000",
    stopTimeoutMs: "10000",
    stopCommand: "",
    statusCommand: "",
    autoStart: false,
    autoRestart: false,
    kind: preset,
  };
  if (!config) return defaults;
  return fieldsFromConfig(config, defaults);
}

function fieldsFromConfig(config: ProcessConfig, defaults: ProcessFormFields): ProcessFormFields {
  return {
    name: config.name,
    command: config.command,
    executable: config.executable ?? defaults.executable,
    args: JSON.stringify(config.args ?? []),
    env: JSON.stringify(config.env ?? {}),
    cwd: config.cwd,
    port: String(config.port),
    healthUrl: config.healthUrl ?? defaults.healthUrl,
    startupTimeoutMs: String(config.startupTimeoutMs),
    stopTimeoutMs: String(config.stopTimeoutMs),
    stopCommand: config.stopCommand ?? defaults.stopCommand,
    statusCommand: config.statusCommand ?? defaults.statusCommand,
    autoStart: config.autoStart,
    autoRestart: config.autoRestart,
    kind: config.kind,
  };
}

function configFromFields(f: ProcessFormFields, config?: ProcessConfig): ProcessConfig {
  const env = parseEnv(f.env);
  return {
    ...config,
    ...(config?.id ? { id: config.id } : {}),
    name: f.name.trim(),
    command: f.command.trim() || f.executable.trim(),
    cwd: f.cwd.trim(),
    port: Number(f.port),
    executable: f.executable.trim() || undefined,
    args: f.executable.trim() ? parseArgs(f.args) : undefined,
    env: Object.keys(env).length ? env : undefined,
    kind: f.kind,
    autoStart: f.autoStart,
    autoRestart: f.autoRestart,
    startupTimeoutMs: Number(f.startupTimeoutMs),
    stopTimeoutMs: Number(f.stopTimeoutMs),
    healthUrl: f.healthUrl.trim() || undefined,
    stopCommand: f.stopCommand.trim() || undefined,
    statusCommand: f.statusCommand.trim() || undefined,
  };
}

export function openProcessForm(config?: ProcessConfig, preset: "command" | "ferry" = "command") {
  let state = validate(initialFields(config, preset));
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setField: <K extends keyof ProcessFormFields>(key: K, value: ProcessFormFields[K]) => {
      state = validate({ ...state.fields, [key]: value });
      for (const listener of listeners) listener();
    },
    getConfig: (): ProcessConfig => {
      if (!state.canSave) throw new Error("请检查进程配置");
      return configFromFields(state.fields, config);
    },
  };
}

export type ProcessFormModel = ReturnType<typeof openProcessForm>;
