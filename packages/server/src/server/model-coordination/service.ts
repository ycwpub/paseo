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
  loadCoordinationConfig,
  loadCoordinationSecrets,
  saveCoordinationConfig,
  saveCoordinationSecrets,
} from "./store.js";
import { getModelAggregatorService } from "../model-aggregator/service.js";
import {
  MODEL_AGGREGATOR_DEFAULT_PORT,
  type ModelAggregatorStatus,
} from "@getpaseo/protocol/model-aggregator";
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

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/u, "");
}

function coordinationOptionalStatus(
  extra: { includeLocalSecret?: boolean },
  localSecret: string,
  aggregatorStatus: ModelAggregatorStatus | undefined,
): Pick<ModelCoordinationStatus, "health" | "pid" | "linger" | "secretConfigured" | "localSecret"> {
  const health = aggregatorStatus?.health;
  return {
    ...(health !== undefined ? { health } : {}),
    ...(aggregatorStatus?.pid ? { pid: aggregatorStatus.pid } : {}),
    ...(aggregatorStatus?.linger !== undefined ? { linger: aggregatorStatus.linger } : {}),
    secretConfigured: Boolean(localSecret),
    ...(extra.includeLocalSecret && localSecret ? { localSecret } : {}),
  };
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

  /**
   * The coordination service no longer owns a secret: authentication uses the
   * model aggregator access key (migrating any legacy coordination secret).
   */
  async ensureLocalSecret(): Promise<string> {
    const key = await getModelAggregatorService(this.userHome).ensureAccessKey();
    await this.stripLegacyCoordinationSecret();
    return key;
  }

  private async stripLegacyCoordinationSecret(): Promise<void> {
    const secrets: Record<string, string> = await loadCoordinationSecrets(this.directory).catch(
      () => ({}),
    );
    if (!(MODEL_COORDINATION_SECRET_KEY in secrets)) return;
    const next = { ...secrets };
    delete next[MODEL_COORDINATION_SECRET_KEY];
    saveCoordinationSecrets(this.directory, next);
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
    if (!config.enabled) {
      return {
        config,
        fallbackLocal: config.fallbackLocal,
        tpmWaitMs: config.tpmWaitMs,
        lockWaitMs: config.lockWaitMs,
      };
    }
    const connection = await getModelAggregatorService(this.userHome).connectionSettings();
    return {
      config,
      ...(connection.url ? { url: normalizeUrl(connection.url) } : {}),
      ...(connection.secret ? { secret: connection.secret } : {}),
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

  private async save(
    rawConfig: unknown,
    _incomingRemoteSecrets?: Record<string, string>,
  ): Promise<ModelCoordinationStatus> {
    const config = this.validateConfig(rawConfig);
    await this.ensureLocalSecret().catch(() => undefined);
    saveCoordinationConfig(this.directory, config);
    return this.status();
  }

  private async install(
    rawConfig: unknown | undefined,
    _incomingRemoteSecrets?: Record<string, string>,
  ): Promise<ModelCoordinationStatus> {
    const existingConfig = await loadCoordinationConfig(this.directory).catch(() => undefined);
    const config = this.validateConfig(rawConfig ?? existingConfig ?? defaultCoordinationConfig());
    await this.ensureLocalSecret().catch(() => undefined);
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
    const localSecret = await this.ensureLocalSecret().catch(() => "");
    const aggregatorStatus = await getModelAggregatorService(this.userHome)
      .status(extra.logsLines ? { logsLines: extra.logsLines } : {})
      .catch(() => undefined);
    return { storedConfig, config, localSecret, aggregatorStatus };
  }

  async status(
    extra: { logsLines?: number; includeLocalSecret?: boolean } = {},
  ): Promise<ModelCoordinationStatus> {
    const { storedConfig, config, localSecret, aggregatorStatus } =
      await this.loadStatusContext(extra);
    const aggregator = await this.aggregatorEndpoint();
    const installed = aggregatorStatus?.installed === true || storedConfig !== undefined;
    const running = aggregatorStatus?.running === true;
    return {
      supported: PLATFORM_SUPPORTED,
      platform: platformName(),
      directory: this.directory,
      installed,
      running,
      port: aggregator.port,
      host: aggregator.host,
      autostart: config.autostart ?? aggregatorStatus?.autostart ?? false,
      nodePath: config.nodePath ?? aggregatorStatus?.nodePath,
      config,
      ...coordinationOptionalStatus(extra, localSecret, aggregatorStatus),
      remoteSecretHostIds: [],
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
