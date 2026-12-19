import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import os from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import {
  MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
  MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS,
  MODEL_COORDINATION_SECRET_KEY,
  ModelCoordinationConfigSchema,
  type ModelCoordinationAction,
  type ModelCoordinationConfig,
  type ModelCoordinationStatus,
} from "@getpaseo/protocol/model-coordination";
import { coordinationDirectory, coordinationPaths } from "./paths.js";
import {
  defaultCoordinationConfig,
  loadCoordinationConfig,
  loadCoordinationSecrets,
  mergeCoordinationSecret,
  saveCoordinationConfig,
  saveCoordinationSecrets,
  writeCoordinationRuntime,
} from "./store.js";
import { resolveNodePath } from "../model-aggregator/node-runtime.js";
import { CoordinationAutostart } from "./autostart.js";
import { MODEL_COORDINATOR_RUNNER_SOURCE } from "./runner-source.js";
import { writePrivateFileAtomic } from "../private-files.js";

const execFileAsync = promisify(execFile);
const PLATFORM_SUPPORTED = process.platform === "darwin" || process.platform === "linux";
const LOG_LIMIT_CHARS = 12_000;

export interface ModelCoordinationClientSettings {
  config?: ModelCoordinationConfig;
  url?: string;
  secret?: string;
  fallbackLocal: boolean;
  tpmWaitMs: number;
  lockWaitMs: number;
}

function platformName(): ModelCoordinationStatus["platform"] {
  if (process.platform === "darwin") return "darwin";
  if (process.platform === "linux") return "linux";
  return "other";
}

function connectHost(host: string): string {
  const trimmed = host.trim();
  if (trimmed === "0.0.0.0" || trimmed === "::" || trimmed === "[::]") return "127.0.0.1";
  return trimmed.includes(":") && !trimmed.startsWith("[") ? `[${trimmed}]` : trimmed;
}

export class ModelCoordinationService {
  readonly directory: string;
  readonly autostart: CoordinationAutostart;

  constructor(
    readonly userHome: string = os.homedir(),
    directory?: string,
  ) {
    this.directory = directory ?? coordinationDirectory(userHome);
    this.autostart = new CoordinationAutostart(userHome);
  }

  private paths() {
    return coordinationPaths(this.directory);
  }

  async manage(action: ModelCoordinationAction): Promise<ModelCoordinationStatus> {
    switch (action.type) {
      case "status":
        return this.status();
      case "save":
        return this.save(action.config, action.secret);
      case "install":
        return this.install(action.config, action.secret, action.nodePath);
      case "start":
        await this.autostart.start();
        await this.waitForHealth();
        return this.status();
      case "stop":
        await this.autostart.stop();
        return this.status();
      case "restart":
        await this.autostart.stop();
        await sleep(300);
        await this.autostart.start();
        await this.waitForHealth();
        return this.status();
      case "logs":
        return this.status({ logsLines: action.lines ?? 200 });
      case "uninstallService":
        await this.autostart.disableAndRemove();
        return this.status();
      default:
        throw new Error("不支持的协调服务操作。");
    }
  }

  /** Resolve the coordinator endpoint/secret and waiting policy for daemon clients. */
  async clientSettings(): Promise<ModelCoordinationClientSettings> {
    const config = await loadCoordinationConfig(this.directory).catch(() => undefined);
    if (!config) {
      return {
        fallbackLocal: true,
        tpmWaitMs: MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS,
        lockWaitMs: MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
      };
    }
    const secrets: Record<string, string> = await loadCoordinationSecrets(this.directory).catch(
      () => ({}),
    );
    const secret = secrets[MODEL_COORDINATION_SECRET_KEY];
    let url: string | undefined;
    if (config.enabled) {
      url = config.coordinatorUrl
        ? config.coordinatorUrl.replace(/\/+$/u, "")
        : `http://${connectHost(config.host)}:${config.port}`;
    }
    return {
      config,
      ...(url ? { url } : {}),
      ...(secret ? { secret } : {}),
      fallbackLocal: config.fallbackLocal,
      tpmWaitMs: config.tpmWaitMs,
      lockWaitMs: config.lockWaitMs,
    };
  }

  private validateConfig(raw: unknown): ModelCoordinationConfig {
    const parsed = ModelCoordinationConfigSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue?.path?.join(".") ?? "config";
      throw new Error(`协调服务配置无效（${field}）：${issue?.message ?? "格式错误"}`);
    }
    return parsed.data;
  }

  private async save(
    rawConfig: unknown,
    incomingSecret?: string,
  ): Promise<ModelCoordinationStatus> {
    const config = this.validateConfig(rawConfig);
    const existingConfig = await loadCoordinationConfig(this.directory).catch(() => undefined);
    const secrets = mergeCoordinationSecret(
      await loadCoordinationSecrets(this.directory).catch(() => ({})),
      incomingSecret,
    );
    saveCoordinationSecrets(this.directory, secrets);
    saveCoordinationConfig(this.directory, config);
    await writeCoordinationRuntime(this.directory, config, secrets);
    const endpointChanged =
      existingConfig !== undefined &&
      (existingConfig.host !== config.host || existingConfig.port !== config.port);
    if (
      endpointChanged &&
      PLATFORM_SUPPORTED &&
      (await this.autostart.isRunning().catch(() => false))
    ) {
      await this.autostart.stop();
      await sleep(200);
      await this.autostart.start();
      await this.waitForHealth(config.port, config.host);
    }
    return this.status();
  }

  private async install(
    rawConfig: unknown | undefined,
    incomingSecret?: string,
    nodePathOverride?: string,
  ): Promise<ModelCoordinationStatus> {
    if (!PLATFORM_SUPPORTED) {
      throw new Error("模型协调服务目前仅支持 macOS 与 Linux。");
    }
    const existingConfig = await loadCoordinationConfig(this.directory).catch(() => undefined);
    const config = this.validateConfig(rawConfig ?? existingConfig ?? defaultCoordinationConfig());
    const secrets = mergeCoordinationSecret(
      await loadCoordinationSecrets(this.directory).catch(() => ({})),
      incomingSecret,
    );
    if (!secrets[MODEL_COORDINATION_SECRET_KEY]) {
      throw new Error("安装协调服务前必须设置共享密钥。");
    }
    const nodePath = nodePathOverride?.trim() || config.nodePath || (await resolveNodePath());
    if (!nodePath) {
      throw new Error("未找到可用的 Node.js（需 20+）。请在配置中指定 Node 可执行路径后重试。");
    }
    saveCoordinationSecrets(this.directory, secrets);
    saveCoordinationConfig(this.directory, config);
    await writePrivateFileAtomic(this.paths().runner, MODEL_COORDINATOR_RUNNER_SOURCE);
    await writeCoordinationRuntime(this.directory, config, secrets);
    await this.autostart.writeUnit({
      nodePath,
      runnerPath: this.paths().runner,
      runtimePath: this.paths().runtime,
      outLog: this.paths().outLog,
      errLog: this.paths().errLog,
    });
    if (config.autostart) await this.autostart.register();
    await this.autostart.start();
    await this.waitForHealth(config.port, config.host);
    return this.status();
  }

  private async waitForHealth(port?: number, host?: string, attempts = 60): Promise<void> {
    const config = await loadCoordinationConfig(this.directory).catch(() => undefined);
    const targetPort = port ?? config?.port;
    const targetHost = host ?? config?.host ?? "127.0.0.1";
    if (!targetPort) throw new Error("协调服务缺少端口配置。");
    const deadline = Date.now() + 30_000;
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1500);
        const response = await fetch(`http://${connectHost(targetHost)}:${targetPort}/healthz`, {
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (response.ok) return;
      } catch (error) {
        lastError = error;
      }
      if (Date.now() > deadline) break;
      await sleep(500);
    }
    throw new Error(
      `协调服务在 30 秒内未通过健康检查：${(lastError as Error)?.message ?? "超时"}。请查看日志。`,
    );
  }

  async status(extra: { logsLines?: number } = {}): Promise<ModelCoordinationStatus> {
    const config = await loadCoordinationConfig(this.directory).catch(() => undefined);
    const secrets: Record<string, string> = await loadCoordinationSecrets(this.directory).catch(
      () => ({}),
    );
    const unitExists = await fileExists(this.autostart.unitFile);
    const installed = (await fileExists(this.paths().runner)) && config !== undefined;
    const running = PLATFORM_SUPPORTED
      ? await this.autostart.isRunning().catch(() => false)
      : false;
    const health = config ? await probeHealth(config.host, config.port) : false;
    const enabled = PLATFORM_SUPPORTED
      ? await this.autostart.isEnabled().catch(() => false)
      : false;
    const linger = PLATFORM_SUPPORTED
      ? await this.autostart.lingerEnabled().catch(() => undefined)
      : undefined;
    const nodePath = config?.nodePath ?? (await resolveNodePath().catch(() => undefined));
    const pid = await detectPid(this.paths().runner).catch(() => undefined);
    const logs = extra.logsLines ? await this.readLogs(extra.logsLines) : undefined;
    return {
      supported: PLATFORM_SUPPORTED,
      platform: platformName(),
      directory: this.directory,
      installed,
      running: running || health,
      health,
      pid,
      port: config?.port,
      host: config?.host,
      autostart: config?.autostart ?? enabled,
      linger,
      nodePath,
      config,
      secretConfigured: Boolean(secrets[MODEL_COORDINATION_SECRET_KEY]),
      logs,
      checks: this.buildChecks({
        config,
        unitExists,
        nodePath,
        running: running || health,
        linger,
      }),
    };
  }

  private buildChecks(args: {
    config?: ModelCoordinationConfig;
    unitExists: boolean;
    nodePath?: string;
    running: boolean;
    linger?: boolean;
  }): ModelCoordinationStatus["checks"] {
    const checks: NonNullable<ModelCoordinationStatus["checks"]> = [];
    checks.push({
      id: "node",
      label: "Node 运行时",
      status: args.nodePath ? "pass" : "fail",
      message: args.nodePath ? args.nodePath : "未找到 Node.js 20+",
    });
    checks.push({
      id: "config",
      label: "协调配置",
      status: args.config ? "pass" : "warn",
      message: args.config ? `${args.config.host}:${args.config.port}` : "尚未保存配置",
    });
    let serviceStatus: "pass" | "warn" | "fail" = "fail";
    let serviceMessage = "未安装服务";
    if (args.running) {
      serviceStatus = "pass";
      serviceMessage = "运行中";
    } else if (args.unitExists) {
      serviceStatus = "warn";
      serviceMessage = "已注册但未运行";
    }
    checks.push({
      id: "service",
      label: "系统服务",
      status: serviceStatus,
      message: serviceMessage,
    });
    if (process.platform === "linux") {
      checks.push({
        id: "linger",
        label: "开机自启（linger）",
        status: args.linger === true ? "pass" : "warn",
        message: args.linger === true ? "已启用 linger" : "未启用 linger，登录前可能不会启动",
      });
    }
    return checks;
  }

  private async readLogs(lines: number): Promise<string> {
    const chunks: string[] = [];
    for (const file of [this.paths().outLog, this.paths().errLog]) {
      try {
        const content = await readFile(file, "utf8");
        chunks.push(content.split("\n").slice(-lines).join("\n"));
      } catch {
        /* missing log */
      }
    }
    const merged = chunks.join("\n").trim();
    return merged.length > LOG_LIMIT_CHARS ? merged.slice(-LOG_LIMIT_CHARS) : merged;
  }
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await readFile(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    return true;
  }
}

async function probeHealth(host: string, port: number): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const response = await fetch(`http://${connectHost(host)}:${port}/healthz`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    return response.ok;
  } catch {
    return false;
  }
}

async function detectPid(runnerPath: string): Promise<number | undefined> {
  try {
    const { stdout } = await execFileAsync("pgrep", ["-f", runnerPath], { timeout: 3000 });
    const pid = Number(stdout.trim().split("\n")[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

const services = new Map<string, ModelCoordinationService>();
export function getModelCoordinationService(home?: string): ModelCoordinationService {
  const key = home ?? os.homedir();
  let service = services.get(key);
  if (!service) {
    service = new ModelCoordinationService(key);
    services.set(key, service);
  }
  return service;
}
