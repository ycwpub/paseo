import os from "node:os";
import {
  MODEL_COORDINATION_CONTROL_PREFIX,
  MODEL_COORDINATION_SECRET_KEY,
  ModelCoordinationConfigSchema,
  type ModelCoordinationAction,
  type ModelCoordinationConfig,
  type ModelCoordinationStatus,
} from "@getpaseo/protocol/model-coordination";
import { coordinationDirectory } from "./paths.js";
import {
  defaultCoordinationConfig,
  ensureCoordinationSecret,
  loadCoordinationConfig,
  loadCoordinationSecrets,
  mergeCoordinationSecrets,
  remoteCoordinationSecretKey,
  saveCoordinationConfig,
  saveCoordinationSecrets,
  type CoordinationSecretMap,
} from "./store.js";
import { getModelAggregatorService } from "../model-aggregator/service.js";
import { MODEL_AGGREGATOR_DEFAULT_PORT } from "@getpaseo/protocol/model-aggregator";
import { CoordinationAutostart } from "./autostart.js";
import { loadAggregatorConfig } from "../model-aggregator/store.js";
import { aggregatorDirectory } from "../model-aggregator/paths.js";

const PLATFORM_SUPPORTED = process.platform === "darwin" || process.platform === "linux";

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

function serviceCheck(
  running: boolean,
  installed: boolean,
): { status: "pass" | "warn" | "fail"; message: string } {
  if (running) return { status: "pass", message: "由模型聚合代理提供" };
  if (installed) return { status: "warn", message: "聚合代理已安装但未运行" };
  return { status: "fail", message: "聚合代理未安装" };
}

function connectHost(host: string): string {
  const trimmed = host.trim();
  if (trimmed === "0.0.0.0" || trimmed === "::" || trimmed === "[::]") return "127.0.0.1";
  return trimmed.includes(":") && !trimmed.startsWith("[") ? `[${trimmed}]` : trimmed;
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/u, "");
}

function isLoopbackHostName(hostname: string): boolean {
  const value = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/gu, "");
  return value === "localhost" || value === "127.0.0.1" || value === "::1";
}

function isSelfUrl(url: string, config: ModelCoordinationConfig, aggregatorPort?: number): boolean {
  try {
    const parsed = new URL(url);
    if (!isLoopbackHostName(parsed.hostname)) return false;
    const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    if (aggregatorPort !== undefined && port === aggregatorPort) return true;
    // Legacy configs may still point at the old standalone coordination port.
    return port === config.port;
  } catch {
    return false;
  }
}

function remoteCoordinatorUrl(config: ModelCoordinationConfig): string | undefined {
  const raw = config.coordinatorUrl?.trim();
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (isLoopbackHostName(parsed.hostname)) return undefined;
    return normalizeUrl(raw);
  } catch {
    return undefined;
  }
}

function localSecretField(
  include: boolean | undefined,
  secrets: CoordinationSecretMap,
): { localSecret?: string } {
  if (!include) return {};
  const secret = secrets[MODEL_COORDINATION_SECRET_KEY];
  return secret ? { localSecret: secret } : {};
}

export class ModelCoordinationService {
  readonly directory: string;
  readonly userHome: string;
  readonly legacyCleanup: CoordinationAutostart;

  constructor(userHome: string = os.homedir(), directory?: string) {
    this.userHome = userHome;
    this.directory = directory ?? coordinationDirectory(userHome);
    this.legacyCleanup = new CoordinationAutostart(userHome);
  }

  /** Load and, if missing, generate this host's local coordination secret. */
  async ensureLocalSecret(): Promise<string> {
    const secrets = await loadCoordinationSecrets(this.directory).catch(() => ({}));
    const ensured = ensureCoordinationSecret(secrets);
    if (ensured.generated) saveCoordinationSecrets(this.directory, ensured.secrets);
    return ensured.secret;
  }

  private async loadSecretsEnsured(): Promise<{
    secrets: CoordinationSecretMap;
    localSecret: string;
  }> {
    const existing = await loadCoordinationSecrets(this.directory).catch(() => ({}));
    const ensured = ensureCoordinationSecret(existing);
    if (ensured.generated) saveCoordinationSecrets(this.directory, ensured.secrets);
    return { secrets: ensured.secrets, localSecret: ensured.secret };
  }

  private async aggregatorEndpoint(): Promise<{ host: string; port: number }> {
    const config = await loadAggregatorConfig(aggregatorDirectory(this.userHome)).catch(
      () => undefined,
    );
    return {
      host: config?.host ?? "127.0.0.1",
      port: config?.port ?? MODEL_AGGREGATOR_DEFAULT_PORT,
    };
  }

  async manage(action: ModelCoordinationAction): Promise<ModelCoordinationStatus> {
    switch (action.type) {
      case "status":
        return this.status();
      case "localSecret":
        return this.status({ includeLocalSecret: true });
      case "save":
        return this.save(action.config, action.remoteSecrets);
      case "install":
        return this.install(action.config, action.remoteSecrets);
      case "start":
      case "stop":
      case "restart": {
        await getModelAggregatorService(this.userHome).manage({ type: action.type });
        return this.status();
      }
      case "logs":
        return this.status({ logsLines: action.lines ?? 200 });
      case "uninstallService":
        await this.legacyCleanup.disableAndRemove().catch(() => undefined);
        return this.status();
      default:
        throw new Error("不支持的协调服务操作。");
    }
  }

  /** Resolve the coordinator endpoint/secret and waiting policy for daemon clients. */
  async clientSettings(): Promise<ModelCoordinationClientSettings> {
    const storedConfig = await loadCoordinationConfig(this.directory).catch(() => undefined);
    const config = storedConfig ?? defaultCoordinationConfig();
    const { secrets, localSecret } = await this.loadSecretsEnsured();
    if (!config.enabled) {
      return {
        config,
        fallbackLocal: config.fallbackLocal,
        tpmWaitMs: config.tpmWaitMs,
        lockWaitMs: config.lockWaitMs,
      };
    }
    const aggregator = await this.aggregatorEndpoint();
    const configuredUrl = config.coordinatorUrl ? normalizeUrl(config.coordinatorUrl) : undefined;
    if (
      !configuredUrl ||
      !remoteCoordinatorUrl(config) ||
      isSelfUrl(configuredUrl, config, aggregator.port)
    ) {
      return {
        config,
        url: `http://${connectHost(aggregator.host)}:${aggregator.port}`,
        secret: localSecret,
        fallbackLocal: config.fallbackLocal,
        tpmWaitMs: config.tpmWaitMs,
        lockWaitMs: config.lockWaitMs,
      };
    }
    const remoteHost = config.remoteHosts.find((host) => normalizeUrl(host.url) === configuredUrl);
    const remoteSecret = remoteHost
      ? secrets[remoteCoordinationSecretKey(remoteHost.id)]
      : undefined;
    return {
      config,
      url: configuredUrl,
      ...(remoteSecret ? { secret: remoteSecret } : {}),
      fallbackLocal: config.fallbackLocal,
      tpmWaitMs: config.tpmWaitMs,
      lockWaitMs: config.lockWaitMs,
    };
  }

  /** Local secret used by the aggregator runtime to authorize coordination calls. */
  async localSecret(): Promise<string> {
    return this.ensureLocalSecret();
  }

  private validateConfig(raw: unknown): ModelCoordinationConfig {
    const parsed = ModelCoordinationConfigSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue?.path?.join(".") ?? "config";
      throw new Error(`协调服务配置无效（${field}）：${issue?.message ?? "格式错误"}`);
    }
    const config = parsed.data;
    const ids = new Set<string>();
    for (const host of config.remoteHosts) {
      if (ids.has(host.id)) throw new Error(`远程主机 ID 重复：${host.id}`);
      ids.add(host.id);
    }
    return config;
  }

  private assertRemoteCoordinatorSecret(
    config: ModelCoordinationConfig,
    secrets: CoordinationSecretMap,
  ): void {
    const remoteUrl = remoteCoordinatorUrl(config);
    if (!remoteUrl) return;
    const host = config.remoteHosts.find((item) => normalizeUrl(item.url) === remoteUrl);
    const secret = host ? secrets[remoteCoordinationSecretKey(host.id)] : undefined;
    if (!secret?.trim()) {
      throw new Error("协调服务地址指向其他主机时，必须填写从对方主机复制的协调密钥。");
    }
  }

  private async save(
    rawConfig: unknown,
    incomingRemoteSecrets?: Record<string, string>,
  ): Promise<ModelCoordinationStatus> {
    const config = this.validateConfig(rawConfig);
    const existingSecrets = await loadCoordinationSecrets(this.directory).catch(() => ({}));
    const merged = mergeCoordinationSecrets(existingSecrets, incomingRemoteSecrets);
    const ensured = ensureCoordinationSecret(merged);
    this.assertRemoteCoordinatorSecret(config, ensured.secrets);
    saveCoordinationSecrets(this.directory, ensured.secrets);
    saveCoordinationConfig(this.directory, config);
    return this.status();
  }

  private async install(
    rawConfig: unknown | undefined,
    incomingRemoteSecrets?: Record<string, string>,
  ): Promise<ModelCoordinationStatus> {
    const existingConfig = await loadCoordinationConfig(this.directory).catch(() => undefined);
    const config = this.validateConfig(rawConfig ?? existingConfig ?? defaultCoordinationConfig());
    const existingSecrets = await loadCoordinationSecrets(this.directory).catch(() => ({}));
    const merged = mergeCoordinationSecrets(existingSecrets, incomingRemoteSecrets);
    const ensured = ensureCoordinationSecret(merged);
    this.assertRemoteCoordinatorSecret(config, ensured.secrets);
    saveCoordinationSecrets(this.directory, ensured.secrets);
    saveCoordinationConfig(this.directory, config);
    // Coordination now lives inside the built-in aggregator process; remove any
    // legacy standalone unit so it cannot keep competing for the same port.
    if (PLATFORM_SUPPORTED) {
      await this.legacyCleanup.disableAndRemove().catch(() => undefined);
    }
    return this.status();
  }

  private async loadStatusContext(extra: { logsLines?: number }) {
    const storedConfig = await loadCoordinationConfig(this.directory).catch(() => undefined);
    const config = storedConfig ?? defaultCoordinationConfig();
    const { secrets } = await this.loadSecretsEnsured();
    const aggregatorStatus = await getModelAggregatorService(this.userHome)
      .status(extra.logsLines ? { logsLines: extra.logsLines } : {})
      .catch(() => undefined);
    return { storedConfig, config, secrets, aggregatorStatus };
  }

  async status(
    extra: { logsLines?: number; includeLocalSecret?: boolean } = {},
  ): Promise<ModelCoordinationStatus> {
    const { storedConfig, config, secrets, aggregatorStatus } = await this.loadStatusContext(extra);
    const aggregator = await this.aggregatorEndpoint();
    const installed = aggregatorStatus?.installed === true || storedConfig !== undefined;
    const running = aggregatorStatus?.running === true;
    const health = aggregatorStatus?.health;
    return {
      supported: PLATFORM_SUPPORTED,
      platform: platformName(),
      directory: this.directory,
      installed,
      running,
      ...(health !== undefined ? { health } : {}),
      ...(aggregatorStatus?.pid ? { pid: aggregatorStatus.pid } : {}),
      port: aggregator.port,
      host: aggregator.host,
      autostart: config.autostart ?? aggregatorStatus?.autostart ?? false,
      ...(aggregatorStatus?.linger !== undefined ? { linger: aggregatorStatus.linger } : {}),
      nodePath: config.nodePath ?? aggregatorStatus?.nodePath,
      config,
      secretConfigured: Boolean(secrets[MODEL_COORDINATION_SECRET_KEY]),
      ...localSecretField(extra.includeLocalSecret, secrets),
      remoteSecretHostIds: config.remoteHosts
        .filter((host) => Boolean(secrets[remoteCoordinationSecretKey(host.id)]))
        .map((host) => host.id),
      embedded: true,
      logs: aggregatorStatus?.logs,
      checks: this.buildChecks({
        config,
        host: aggregator.host,
        port: aggregator.port,
        installed,
        running,
        nodePath: config.nodePath ?? aggregatorStatus?.nodePath,
        linger: aggregatorStatus?.linger,
      }),
    };
  }

  private buildChecks(args: {
    config: ModelCoordinationConfig;
    host: string;
    port: number;
    installed: boolean;
    running: boolean;
    nodePath?: string;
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
      label: "协调路径",
      status: "pass",
      message: `${args.host}:${args.port}${MODEL_COORDINATION_CONTROL_PREFIX}`,
    });
    checks.push({
      id: "service",
      label: "协调服务",
      ...serviceCheck(args.running, args.installed),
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
