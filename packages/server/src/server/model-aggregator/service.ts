import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import os from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  ModelAggregatorAction,
  ModelAggregatorStatus,
  AggregatorConfig,
} from "@getpaseo/protocol/model-aggregator";
import { aggregatorDirectory, aggregatorPaths } from "./paths.js";
import {
  loadAggregatorConfig,
  loadSecrets,
  mergeSecrets,
  saveAggregatorConfig,
  saveSecrets,
  publicTargets,
  writeRuntimeSnapshot,
  type AggregatorRuntimeExtras,
  type SecretMap,
} from "./store.js";
import { validateAggregatorConfig, explainRoute, defaultAggregatorConfig } from "./routing.js";
import { resolveNodePath } from "./node-runtime.js";
import { AggregatorAutostart } from "./autostart.js";
import { buildLegacyImport } from "./import-existing.js";
import { readCodexStatus, writeCodexAggregatorConfig } from "./codex-profile.js";
import { AGGREGATOR_RUNNER_SOURCE } from "./runner-source.js";
import { writePrivateFileAtomic } from "../private-files.js";

const execFileAsync = promisify(execFile);
const PLATFORM_SUPPORTED = process.platform === "darwin" || process.platform === "linux";
const LOG_LIMIT_CHARS = 12_000;

function isQuotaSecretConfigured(config: AggregatorConfig | undefined, secrets: SecretMap) {
  const ref = config?.quota?.coordinatorSecretRef;
  return Boolean(ref && secrets[ref]);
}

export class ModelAggregatorService {
  readonly directory: string;
  readonly userHome: string;
  private readonly autostart: AggregatorAutostart;
  private extrasProvider?: () => Promise<AggregatorRuntimeExtras> | AggregatorRuntimeExtras;

  constructor(userHome: string = os.homedir(), directory?: string) {
    this.userHome = userHome;
    this.directory = directory ?? aggregatorDirectory(userHome);
    this.autostart = new AggregatorAutostart(userHome);
  }

  private paths() {
    return aggregatorPaths(this.directory);
  }

  setRuntimeExtrasProvider(
    provider: () => Promise<AggregatorRuntimeExtras> | AggregatorRuntimeExtras,
  ): void {
    this.extrasProvider = provider;
  }

  /** Rebuild runtime.json so injected model limits and coordination settings take effect. */
  async refreshRuntime(extras?: AggregatorRuntimeExtras): Promise<void> {
    const config = await loadAggregatorConfig(this.directory).catch(() => undefined);
    if (!config) return;
    const secrets = await loadSecrets(this.directory).catch(() => ({}));
    await this.writeRuntime(config, secrets, extras);
  }

  async manage(action: ModelAggregatorAction): Promise<ModelAggregatorStatus> {
    switch (action.type) {
      case "status":
        return this.status();
      case "save":
        return this.save(action.config, action.secrets);
      case "install":
        return this.install(action.config, action.secrets, action.nodePath);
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
      case "testRoute": {
        const config = await this.requireConfig();
        const routeTest = explainRoute(config, action.model);
        return this.status({ routeTest });
      }
      case "testTarget": {
        const config = await this.requireConfig();
        const secrets = await loadSecrets(this.directory);
        const target = config.targets.find((item) => item.id === action.targetId);
        if (!target) throw new Error("转发目标不存在，请刷新后重试。");
        const targetTest = await probeTarget(target, secrets);
        return this.status({ targetTest });
      }
      case "importExisting": {
        const imported = await buildLegacyImport(this.userHome);
        const secrets = mergeSecrets(await loadSecrets(this.directory), imported.secrets);
        saveSecrets(this.directory, secrets);
        saveAggregatorConfig(this.directory, imported.config);
        await this.writeRuntime(imported.config, secrets);
        const status = await this.status();
        status.importPreview = {
          sourceDirectory: imported.sourceDirectory,
          targetCount: imported.config.targets.length,
          routeCount: imported.config.routes.length,
          config: imported.config,
        };
        return status;
      }
      case "writeCodexProfile": {
        const config = await this.requireConfig();
        const result = await writeCodexAggregatorConfig({
          userHome: this.userHome,
          host: config.host,
          port: config.port,
          makeDefault: action.makeDefault,
          writeProfileFile: action.writeProfileFile,
        });
        return this.status({ codex: result });
      }
      case "uninstallService":
        await this.autostart.disableAndRemove();
        return this.status();
      default:
        throw new Error("不支持的聚合代理操作。");
    }
  }

  private async save(
    rawConfig: unknown,
    incomingSecrets?: SecretMap,
  ): Promise<ModelAggregatorStatus> {
    const config = validateAggregatorConfig(rawConfig);
    const existing = await loadSecrets(this.directory);
    const secrets = mergeSecrets(existing, incomingSecrets);
    saveSecrets(this.directory, secrets);
    saveAggregatorConfig(this.directory, config);
    await this.writeRuntime(config, secrets);
    return this.status();
  }

  private async install(
    rawConfig: unknown | undefined,
    incomingSecrets?: SecretMap,
    nodePathOverride?: string,
  ): Promise<ModelAggregatorStatus> {
    if (!PLATFORM_SUPPORTED) {
      throw new Error("透明聚合代理目前仅支持 macOS 与 Linux。");
    }
    const existingConfig = await loadAggregatorConfig(this.directory);
    const config = validateAggregatorConfig(
      rawConfig ?? existingConfig ?? defaultAggregatorConfig(),
    );
    const existingSecrets = await loadSecrets(this.directory);
    const secrets = mergeSecrets(existingSecrets, incomingSecrets);

    const nodePath = nodePathOverride?.trim() || config.nodePath || (await resolveNodePath());
    if (!nodePath) {
      throw new Error("未找到可用的 Node.js（需 20+）。请在配置中指定 Node 可执行路径后重试。");
    }

    saveSecrets(this.directory, secrets);
    saveAggregatorConfig(this.directory, config);
    await writePrivateFileAtomic(this.paths().runner, AGGREGATOR_RUNNER_SOURCE);
    await this.writeRuntime(config, secrets);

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

  private async writeRuntime(
    config: AggregatorConfig,
    secrets: SecretMap,
    presetExtras?: AggregatorRuntimeExtras,
  ): Promise<void> {
    let extras = presetExtras;
    if (!extras && this.extrasProvider) {
      try {
        extras = await this.extrasProvider();
      } catch {
        extras = undefined;
      }
    }
    await writeRuntimeSnapshot(this.directory, config, secrets, extras);
  }

  private async requireConfig(): Promise<AggregatorConfig> {
    const config = await loadAggregatorConfig(this.directory);
    if (!config) throw new Error("尚未配置聚合代理，请先保存或导入配置。");
    return config;
  }

  private async waitForHealth(port?: number, host?: string, attempts = 60): Promise<void> {
    const config = await loadAggregatorConfig(this.directory).catch(() => undefined);
    const targetPort = port ?? config?.port;
    const targetHost = host ?? config?.host ?? "127.0.0.1";
    if (!targetPort) throw new Error("聚合代理缺少端口配置。");
    const deadline = Date.now() + 30_000;
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1500);
        const response = await fetch(`http://${targetHost}:${targetPort}/healthz`, {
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
      `聚合代理在 30 秒内未通过健康检查：${(lastError as Error)?.message ?? "超时"}。请查看日志。`,
    );
  }

  async status(
    extra: {
      logsLines?: number;
      routeTest?: ModelAggregatorStatus["routeTest"];
      targetTest?: ModelAggregatorStatus["targetTest"];
      codex?: ModelAggregatorStatus["codex"];
      importPreview?: ModelAggregatorStatus["importPreview"];
    } = {},
  ): Promise<ModelAggregatorStatus> {
    const config = await loadAggregatorConfig(this.directory).catch(() => undefined);
    const secrets: SecretMap = await loadSecrets(this.directory).catch(() => ({}));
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
    const codex =
      extra.codex ??
      (config
        ? await readCodexStatus(this.userHome, config.port).catch(() => undefined)
        : undefined);

    const status: ModelAggregatorStatus = {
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
      quotaSecretConfigured: isQuotaSecretConfigured(config, secrets),
      targets: config ? publicTargets(config, secrets) : undefined,
      logs,
      codex,
      routeTest: extra.routeTest,
      targetTest: extra.targetTest,
      importPreview: extra.importPreview,
      checks: this.buildChecks({
        config,
        unitExists,
        nodePath,
        running: running || health,
        linger,
      }),
    };
    return status;
  }

  private buildChecks(args: {
    config?: AggregatorConfig;
    unitExists: boolean;
    nodePath?: string;
    running: boolean;
    linger?: boolean;
  }): ModelAggregatorStatus["checks"] {
    const checks: NonNullable<ModelAggregatorStatus["checks"]> = [];
    checks.push({
      id: "node",
      label: "Node 运行时",
      status: args.nodePath ? "pass" : "fail",
      message: args.nodePath ? args.nodePath : "未找到 Node.js 20+",
    });
    checks.push({
      id: "config",
      label: "路由配置",
      status: args.config ? "pass" : "warn",
      message: args.config
        ? `${args.config.targets.length} 个目标 / ${args.config.routes.length} 条规则`
        : "尚未保存配置",
    });
    checks.push({
      id: "service",
      label: "系统服务",
      ...serviceCheck(args.running, args.unitExists),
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

function platformName(): ModelAggregatorStatus["platform"] {
  if (process.platform === "darwin") return "darwin";
  if (process.platform === "linux") return "linux";
  return "other";
}

function serviceCheck(
  running: boolean,
  unitExists: boolean,
): { status: "pass" | "warn" | "fail"; message: string } {
  if (running) return { status: "pass", message: "运行中" };
  if (unitExists) return { status: "warn", message: "已注册但未运行" };
  return { status: "fail", message: "未安装服务" };
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await readFile(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    // A directory or permission issue still means "present".
    return true;
  }
}

async function probeHealth(host: string, port: number): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const response = await fetch(`http://${host}:${port}/healthz`, { signal: controller.signal });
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

async function probeTarget(
  target: AggregatorConfig["targets"][number],
  secrets: SecretMap,
): Promise<{ targetId: string; ok: boolean; status?: number; ms?: number; error?: string }> {
  const started = Date.now();
  const headers: Record<string, string> = {};
  const auth = target.auth;
  const secret = auth.type === "none" ? "" : (secrets[auth.secretRef] ?? "");
  if (auth.type === "bearer" && secret) headers.authorization = `Bearer ${secret}`;
  if (auth.type === "header" && secret)
    headers[auth.headerName] = `${auth.valuePrefix ?? ""}${secret}`;
  const url = target.baseUrl.replace(/\/+$/, "") + "/models";
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const response = await fetch(url, { headers, signal: controller.signal });
    clearTimeout(timer);
    return { targetId: target.id, ok: true, status: response.status, ms: Date.now() - started };
  } catch (error) {
    return {
      targetId: target.id,
      ok: false,
      ms: Date.now() - started,
      error: error instanceof Error ? error.message : "连接失败",
    };
  }
}

const services = new Map<string, ModelAggregatorService>();
export function getModelAggregatorService(home?: string): ModelAggregatorService {
  const key = home ?? os.homedir();
  let service = services.get(key);
  if (!service) {
    service = new ModelAggregatorService(key);
    services.set(key, service);
  }
  return service;
}
