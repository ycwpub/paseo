import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  MODEL_AGGREGATOR_ACCESS_KEY,
  MODEL_AGGREGATOR_DEFAULT_PORT,
  type ModelAggregatorAction,
  type ModelAggregatorStatus,
  type AggregatorAuth,
  type AggregatorConfig,
  type AggregatorMode,
  type AggregatorAgentProfileResult,
  type AggregatorApiImport,
  type AggregatorModelEntry,
} from "@getpaseo/protocol/model-aggregator";
import { MODEL_COORDINATION_SECRET_KEY } from "@getpaseo/protocol/model-coordination";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { aggregatorDirectory, aggregatorPaths } from "./paths.js";
import {
  loadAggregatorConfig,
  loadSecrets,
  mergeSecrets,
  remoteAggregatorSecret,
  saveAggregatorConfig,
  saveSecrets,
  publicTargets,
  writeRuntimeSnapshot,
  type AggregatorRuntimeExtras,
  type SecretMap,
} from "./store.js";
import { coordinationDirectory } from "../model-coordination/paths.js";
import { loadCoordinationSecrets, saveCoordinationSecrets } from "../model-coordination/store.js";
import { validateAggregatorConfig, explainRoute, defaultAggregatorConfig } from "./routing.js";
import {
  AGGREGATOR_AGENT_WIRE_API,
  AGGREGATOR_DEFAULT_WIRE_API,
  normalizeAggregatorBaseUrl,
  normalizeAggregatorWireApis,
  resolveAggregatorTargetUrl,
  type AggregatorWireApi,
} from "@getpaseo/protocol/model-aggregator-endpoint";
import { resolveNodePath } from "./node-runtime.js";
import { AggregatorAutostart } from "./autostart.js";
import { buildLegacyImport } from "./import-existing.js";
import {
  codexConfigPath,
  expandHomePath,
  readCodexStatus,
  writeCodexAggregatorConfig,
} from "./codex-profile.js";
import {
  buildCodexCatalog,
  fetchAggregatorModelCatalog,
  fetchAggregatorModels,
  writeAgentProfile,
} from "./agent-profile.js";
import { importApiProvidersIntoAggregator } from "./import-api-providers.js";
import { AGGREGATOR_RUNNER_SOURCE } from "./runner-source.js";
import { writePrivateFileAtomic } from "../private-files.js";
import { resolveArkCredential } from "../ark/ark-credentials.js";
import { probeArkModelIdentity } from "../model-gateway/verification.js";
import { ConversionRuntimeManager, type ConversionRuntimeOptions } from "./conversion-runtime.js";

const execFileAsync = promisify(execFile);
const PLATFORM_SUPPORTED = process.platform === "darwin" || process.platform === "linux";
const LOG_LIMIT_CHARS = 12_000;
const CURRENT_RUNNER_HASH = createHash("sha256").update(AGGREGATOR_RUNNER_SOURCE).digest("hex");

type CredentialResolver = (name: string) => Promise<{ value?: string }>;

export interface AggregatorConnectionSettings {
  mode: AggregatorMode;
  /** Base URL without a trailing slash. */
  url: string;
  secret?: string;
}

export interface AggregatorAgentConnection {
  host: string;
  port: number;
  protocol: "http" | "https";
  apiKey: string;
}

function connectHost(host: string): string {
  const trimmed = host.trim();
  if (trimmed === "0.0.0.0" || trimmed === "::" || trimmed === "[::]") return "127.0.0.1";
  return trimmed.includes(":") && !trimmed.startsWith("[") ? `[${trimmed}]` : trimmed;
}

function normalizeRemoteUrl(raw: string): string {
  return raw.trim().replace(/\/+$/u, "");
}

function parseRemoteEndpoint(url: string): {
  host: string;
  port: number;
  protocol: "http" | "https";
} {
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)),
    protocol: parsed.protocol === "https:" ? "https" : "http",
  };
}

function aggregatorMode(config?: AggregatorConfig): AggregatorMode {
  return config?.mode === "remote" ? "remote" : "local";
}

export type AggregatorRunnerHealthState =
  | "current"
  | "stale-runner"
  | "stale-runtime"
  | "unreachable";

interface AggregatorHealthProbe {
  ok: boolean;
  runnerHash?: string;
  runtimePath?: string;
}

/** Compare the live service's reported runner identity with this installation. */
export function classifyAggregatorRunnerHealth(
  expected: { runnerHash: string; runtimePath: string },
  probe: AggregatorHealthProbe,
): AggregatorRunnerHealthState {
  if (!probe.ok) return "unreachable";
  if (probe.runnerHash !== expected.runnerHash) return "stale-runner";
  if (!probe.runtimePath) return "stale-runtime";
  if (path.resolve(probe.runtimePath) !== path.resolve(expected.runtimePath))
    return "stale-runtime";
  return "current";
}

function isQuotaSecretConfigured(config: AggregatorConfig | undefined, secrets: SecretMap) {
  const ref = config?.quota?.coordinatorSecretRef;
  return Boolean(ref && secrets[ref]);
}

/**
 * Resolve envKey-backed target credentials once so runtime.json and the service
 * unit still receive them when Paseo's daemon (launchd/GUI) lacks the variable
 * that only a login shell exports.
 */
async function resolveTargetEnvValues(
  targets: AggregatorConfig["targets"],
  resolveCredential: CredentialResolver,
): Promise<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const target of targets) {
    const auth = target.auth;
    if (auth.type === "none" || !auth.envKey || auth.envKey in values) continue;
    try {
      const credential = await resolveCredential(auth.envKey);
      const value = credential.value?.trim();
      if (value) values[auth.envKey] = value;
    } catch {
      /* Leave the key to the service environment when it cannot be resolved. */
    }
  }
  return values;
}

export class ModelAggregatorService {
  readonly directory: string;
  readonly userHome: string;
  private readonly autostart: AggregatorAutostart;
  private extrasProvider?: () => Promise<AggregatorRuntimeExtras> | AggregatorRuntimeExtras;
  private apiProvidersProvider?: () => Record<string, ArkConnection>;
  private modelCatalogChangedHandler?: () => void | Promise<void>;
  private catalogTimer?: NodeJS.Timeout;
  private readonly resolveCredential: CredentialResolver;
  private readonly conversionRuntime: ConversionRuntimeManager;

  constructor(
    userHome: string = os.homedir(),
    directory?: string,
    options: {
      resolveCredential?: CredentialResolver;
      conversionRuntime?: ConversionRuntimeOptions;
    } = {},
  ) {
    this.userHome = userHome;
    this.directory = directory ?? aggregatorDirectory(userHome);
    this.autostart = new AggregatorAutostart(userHome);
    this.resolveCredential = options.resolveCredential ?? resolveArkCredential;
    this.conversionRuntime = new ConversionRuntimeManager(this.userHome, this.directory, {
      ...options.conversionRuntime,
      onInstalled: async () => {
        await options.conversionRuntime?.onInstalled?.();
        await this.refreshRuntime().catch(() => undefined);
      },
    });
  }

  private paths() {
    return aggregatorPaths(this.directory);
  }

  /**
   * Ensure this host's aggregator access key exists. Legacy coordination secrets
   * are moved into the aggregator secret snapshot and removed from coordination.
   */
  async ensureAccessKey(): Promise<string> {
    const secrets: SecretMap = await loadSecrets(this.directory).catch(() => ({}));
    const existing = secrets[MODEL_AGGREGATOR_ACCESS_KEY]?.trim();
    if (existing) return existing;
    let migrated = "";
    const coordDir = coordinationDirectory(this.userHome);
    const coordSecrets: SecretMap = await loadCoordinationSecrets(coordDir).catch(() => ({}));
    const legacy = coordSecrets[MODEL_COORDINATION_SECRET_KEY]?.trim();
    if (legacy) {
      migrated = legacy;
      const next = { ...coordSecrets };
      delete next[MODEL_COORDINATION_SECRET_KEY];
      saveCoordinationSecrets(coordDir, next);
    }
    const key = migrated || `paseo-aggregator-${randomBytes(32).toString("base64url")}`;
    saveSecrets(this.directory, { ...secrets, [MODEL_AGGREGATOR_ACCESS_KEY]: key });
    return key;
  }

  async localKey(): Promise<string> {
    return this.ensureAccessKey();
  }

  /** Resolve the aggregator endpoint and key used by agents and coordination. */
  async connectionSettings(): Promise<AggregatorConnectionSettings> {
    const config = await loadAggregatorConfig(this.directory).catch(() => undefined);
    const secrets: SecretMap = await loadSecrets(this.directory).catch(() => ({}));
    if (aggregatorMode(config) === "remote") {
      const url = config?.remote?.url ? normalizeRemoteUrl(config.remote.url) : "";
      const secret = remoteAggregatorSecret(secrets).trim();
      return { mode: "remote", url, ...(secret ? { secret } : {}) };
    }
    const secret = await this.ensureAccessKey();
    const host = config?.host ?? "127.0.0.1";
    const port = config?.port ?? MODEL_AGGREGATOR_DEFAULT_PORT;
    return { mode: "local", url: `http://${connectHost(host)}:${port}`, secret };
  }

  private async agentConnection(): Promise<AggregatorAgentConnection> {
    const config = await loadAggregatorConfig(this.directory).catch(() => undefined);
    const secrets: SecretMap = await loadSecrets(this.directory).catch(() => ({}));
    if (aggregatorMode(config) === "remote") {
      const raw = config?.remote?.url?.trim();
      if (!raw) throw new Error("接入远端模型聚合代理时必须填写远端地址。");
      const secret = remoteAggregatorSecret(secrets).trim();
      if (!secret) throw new Error("接入远端模型聚合代理需要密钥，请先填写远端密钥。");
      return { ...parseRemoteEndpoint(raw), apiKey: secret };
    }
    return {
      host: connectHost(config?.host ?? "127.0.0.1"),
      port: config?.port ?? MODEL_AGGREGATOR_DEFAULT_PORT,
      protocol: "http",
      apiKey: await this.ensureAccessKey(),
    };
  }

  setRuntimeExtrasProvider(
    provider: () => Promise<AggregatorRuntimeExtras> | AggregatorRuntimeExtras,
  ): void {
    this.extrasProvider = provider;
  }

  setApiProvidersProvider(provider: (() => Record<string, ArkConnection>) | undefined): void {
    this.apiProvidersProvider = provider;
  }

  /** Called after aggregator config changes so model source caches can resync. */
  setModelCatalogChangedHandler(handler: (() => void | Promise<void>) | undefined): void {
    this.modelCatalogChangedHandler = handler;
  }

  /**
   * Periodically refresh the Codex catalog generated by `writeAgentProfile`.
   * Codex desktop reads `model_catalog_json` instead of polling `/v1/models`, so
   * Paseo keeps that generated catalog file in sync with the aggregator.
   */
  startCodexCatalogSync(intervalMs = 60 * 60 * 1000): void {
    if (this.catalogTimer) return;
    void this.syncCodexCatalogOnce().catch(() => undefined);
    this.catalogTimer = setInterval(() => {
      void this.syncCodexCatalogOnce().catch(() => undefined);
    }, intervalMs);
    this.catalogTimer.unref?.();
  }

  async syncCodexCatalogOnce(): Promise<number> {
    const config = await loadAggregatorConfig(this.directory).catch(() => undefined);
    if (!config) return 0;
    let content = "";
    try {
      content = await readFile(codexConfigPath(this.userHome), "utf8");
    } catch {
      return 0;
    }
    const match = /^\s*model_catalog_json\s*=\s*"([^"]+)"/m.exec(content);
    if (!match?.[1]) return 0;
    const catalogPath = path.resolve(expandHomePath(match[1], this.userHome));
    if (path.basename(catalogPath) !== "aggregator.models.json") return 0;
    const connection = await this.agentConnection().catch(() => undefined);
    if (!connection) return 0;
    const models = await fetchAggregatorModels(connection, fetch, {
      agent: "codex",
      wireApi: AGGREGATOR_AGENT_WIRE_API.codex,
    });
    if (models.length === 0) return 0;
    await writePrivateFileAtomic(catalogPath, JSON.stringify(buildCodexCatalog(models), null, 2));
    return models.length;
  }

  private refreshDerivedAfterConfigChange(): void {
    void this.syncCodexCatalogOnce().catch(() => undefined);
    if (!this.modelCatalogChangedHandler) return;
    try {
      void Promise.resolve(this.modelCatalogChangedHandler()).catch(() => undefined);
    } catch {
      /* consumer refresh is best-effort */
    }
  }

  /**
   * Restart a running aggregator whose runner or runtime snapshot belongs to an
   * older install (for example a migrated legacy directory). A current runner
   * reloads runtime.json by mtime and must not be restarted.
   */
  async healStaleRunner(
    configOverride?: AggregatorConfig,
  ): Promise<{ restarted: boolean; state?: AggregatorRunnerHealthState }> {
    const config =
      configOverride ?? (await loadAggregatorConfig(this.directory).catch(() => undefined));
    if (!config || aggregatorMode(config) === "remote") return { restarted: false };
    const probe = await probeHealthInfo(config.host, config.port);
    const state = classifyAggregatorRunnerHealth(
      { runnerHash: CURRENT_RUNNER_HASH, runtimePath: this.paths().runtime },
      probe,
    );
    if (state !== "stale-runner" && state !== "stale-runtime") return { restarted: false, state };
    if (!(await fileExists(this.autostart.unitFile))) return { restarted: false, state };
    if (probe.runnerHash !== CURRENT_RUNNER_HASH) {
      await writePrivateFileAtomic(this.paths().runner, AGGREGATOR_RUNNER_SOURCE);
    }
    await this.ensureCurrentUnit(config).catch(() => undefined);
    await this.autostart.stop();
    await sleep(300);
    await this.autostart.start();
    await this.waitForHealth(config.port, config.host);
    return { restarted: true, state };
  }

  /**
   * Daemon restart hook: compare the live aggregator runner with this install and
   * upgrade it when the runner version or runtime snapshot is stale.
   */
  async checkVersionAndUpgradeOnRestart(): Promise<{
    checked: boolean;
    upgraded: boolean;
    state?: AggregatorRunnerHealthState;
  }> {
    const config = await loadAggregatorConfig(this.directory).catch(() => undefined);
    if (!config || aggregatorMode(config) === "remote") return { checked: false, upgraded: false };
    const result = await this.healStaleRunner(config);
    return {
      checked: true,
      upgraded: result.restarted,
      ...(result.state ? { state: result.state } : {}),
    };
  }

  private async ensureCurrentUnit(config: AggregatorConfig): Promise<void> {
    let content: string;
    try {
      content = await readFile(this.autostart.unitFile, "utf8");
    } catch {
      return;
    }
    if (content.includes(this.paths().runner) && content.includes(this.paths().runtime)) return;
    const nodePath = config.nodePath?.trim() || (await resolveNodePath());
    if (!nodePath) return;
    const environment = await resolveTargetEnvValues(config.targets, this.resolveCredential);
    await this.autostart.writeUnit({
      nodePath,
      runnerPath: this.paths().runner,
      runtimePath: this.paths().runtime,
      outLog: this.paths().outLog,
      errLog: this.paths().errLog,
      environment,
    });
  }

  /** Rebuild runtime.json so injected model limits and coordination settings take effect. */
  async refreshRuntime(extras?: AggregatorRuntimeExtras): Promise<void> {
    const config = await loadAggregatorConfig(this.directory).catch(() => undefined);
    if (!config) return;
    await this.ensureAccessKey().catch(() => undefined);
    const secrets: SecretMap = await loadSecrets(this.directory).catch(() => ({}));
    await this.writeRuntime(config, secrets, extras);
  }

  // oxlint-disable-next-line complexity -- Manage dispatches every aggregator action from one stable entry point.
  async manage(action: ModelAggregatorAction): Promise<ModelAggregatorStatus> {
    switch (action.type) {
      case "status":
        return this.status();
      case "localKey":
        return this.status({ includeLocalKey: true });
      case "remoteKey":
        return this.status({ includeRemoteKey: true });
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
        if (aggregatorMode(config) === "remote") {
          throw new Error("当前为远端模型聚合代理模式，请在远端主机测试本地路由。");
        }
        const routeTest = explainRoute(config, action.model);
        return this.status({ routeTest });
      }
      case "testTarget":
        return this.testTarget(action.targetId);
      case "resolveArkModelName":
        return this.resolveArkModelName(action);
      case "importExisting": {
        const imported = await buildLegacyImport(this.userHome);
        await this.ensureAccessKey().catch(() => undefined);
        const secrets = mergeSecrets(await loadSecrets(this.directory), imported.secrets);
        saveSecrets(this.directory, secrets);
        saveAggregatorConfig(this.directory, imported.config);
        await this.writeRuntime(imported.config, secrets);
        await this.healStaleRunner(imported.config).catch(() => undefined);
        this.refreshDerivedAfterConfigChange();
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
        await this.requireConfig();
        const connection = await this.agentConnection();
        const result = await writeCodexAggregatorConfig({
          userHome: this.userHome,
          host: connection.host,
          port: connection.port,
          protocol: connection.protocol,
          apiKey: connection.apiKey,
          makeDefault: action.makeDefault,
          writeProfileFile: action.writeProfileFile,
          configPath: action.configPath,
          model: action.model,
        });
        return this.status({ codex: result });
      }
      case "writeAgentProfile": {
        await this.requireConfig();
        const connection = await this.agentConnection();
        const result = await writeAgentProfile({
          userHome: this.userHome,
          directory: this.directory,
          host: connection.host,
          port: connection.port,
          protocol: connection.protocol,
          apiKey: connection.apiKey,
          agent: action.agent,
          mode: action.mode,
          configPath: action.configPath,
          model: action.model,
          makeDefault: action.makeDefault,
          fetchModels: () =>
            fetchAggregatorModels(connection, fetch, {
              agent: action.agent,
              wireApi: AGGREGATOR_AGENT_WIRE_API[action.agent],
            }),
        });
        return this.status({ agentProfile: result });
      }
      case "listModels": {
        await this.requireConfig();
        const connection = await this.agentConnection();
        const catalog = await fetchAggregatorModelCatalog(connection);
        return this.status({ models: catalog.models, modelConflicts: catalog.conflicts });
      }
      case "importApiProviders": {
        const config = await this.requireConfig();
        const connections = this.apiProvidersProvider?.() ?? {};
        const imported = importApiProvidersIntoAggregator(config, connections);
        const secrets = await loadSecrets(this.directory);
        saveAggregatorConfig(this.directory, imported.config);
        await this.writeRuntime(imported.config, secrets);
        return this.status({ apiImport: imported.summary });
      }
      case "uninstallService":
        await this.autostart.disableAndRemove();
        return this.status();
      case "inspectConversionRuntime":
        return this.inspectConversionRuntime(action.paths);
      case "installConversionRuntime":
        return this.installConversionRuntime(action.confirmationId, action.paths);
      default:
        throw new Error("不支持的聚合代理操作。");
    }
  }

  private async testTarget(targetId: string): Promise<ModelAggregatorStatus> {
    const config = await this.requireConfig();
    const secrets = await loadSecrets(this.directory);
    const target = config.targets.find((item) => item.id === targetId);
    if (!target) throw new Error("转发目标不存在，请刷新后重试。");
    const envValues = await resolveTargetEnvValues([target], this.resolveCredential);
    const targetTest = await probeTarget(target, secrets, envValues);
    return this.status({ targetTest });
  }

  private async resolveArkProbeSecret(
    auth: AggregatorAuth,
    draftSecret: string | undefined,
  ): Promise<string> {
    if (auth.type === "none") return "";
    const typed = draftSecret?.trim();
    if (typed) return typed;
    if (auth.envKey) {
      const direct = process.env[auth.envKey]?.trim();
      if (direct) return direct;
      try {
        const value = (await this.resolveCredential(auth.envKey)).value?.trim();
        if (value) return value;
      } catch {
        /* fall back to the stored snapshot */
      }
    }
    if (auth.secretRef) {
      const secrets: SecretMap = await loadSecrets(this.directory).catch(() => ({}));
      return secrets[auth.secretRef]?.trim() ?? "";
    }
    return "";
  }

  private async resolveArkModelName(
    action: Extract<ModelAggregatorAction, { type: "resolveArkModelName" }>,
  ): Promise<ModelAggregatorStatus> {
    const savedConfig = action.targetId
      ? await loadAggregatorConfig(this.directory).catch(() => undefined)
      : undefined;
    const savedTarget = action.targetId
      ? savedConfig?.targets.find((target) => target.id === action.targetId)
      : undefined;
    const { endpoint, baseUrl, wire, auth } = arkProbeEndpointConfig(action, savedTarget);
    const secret = await this.resolveArkProbeSecret(auth, action.secret);
    if (auth.type !== "none" && !secret)
      throw new Error("未找到认证密钥：请填写密钥或环境变量名，或先保存目标配置。");
    const url = resolveAggregatorTargetUrl({ sourceType: "ark", baseUrl }, wire);
    try {
      const modelName = await probeArkModelIdentity({
        url,
        endpoint,
        wire,
        headers: arkProbeAuthHeaders(auth, secret, wire),
        secret: secret || undefined,
        timeoutMs: 20_000,
      });
      if (!modelName) throw new Error("模型返回的身份无效");
      return this.status({ arkModelLookup: { endpoint, modelName } });
    } catch (error) {
      const message = error instanceof Error ? error.message : "获取模型名失败";
      // A driver error could contain the credential; sanitize before surfacing.
      const safe = secret ? message.replaceAll(secret, "[redacted]") : message;
      // The original cause can contain the upstream credential; retain only the sanitized cause.
      // oxlint-disable-next-line preserve-caught-error
      throw new Error(`获取模型名失败：${safe}`, { cause: new Error(safe) });
    }
  }

  private async inspectConversionRuntime(
    paths?: Partial<{ python: string; venv: string; litellm: string }>,
  ): Promise<ModelAggregatorStatus> {
    await this.conversionRuntime.inspect(paths);
    return this.status();
  }

  private async installConversionRuntime(
    confirmationId: string,
    paths?: Partial<{ python: string; venv: string; litellm: string }>,
  ): Promise<ModelAggregatorStatus> {
    await this.conversionRuntime.install(confirmationId, paths);
    return this.status();
  }

  private async save(
    rawConfig: unknown,
    incomingSecrets?: SecretMap,
  ): Promise<ModelAggregatorStatus> {
    const config = normalizeAggregatorConfig(validateAggregatorConfig(rawConfig));
    const previousConfig = await loadAggregatorConfig(this.directory).catch(() => undefined);
    const listenChanged =
      previousConfig !== undefined &&
      aggregatorMode(previousConfig) !== "remote" &&
      (previousConfig.host !== config.host || previousConfig.port !== config.port);
    await this.ensureAccessKey();
    const existing = await loadSecrets(this.directory);
    const secrets = mergeSecrets(existing, incomingSecrets);
    if (aggregatorMode(config) === "remote" && !remoteAggregatorSecret(secrets).trim()) {
      throw new Error("接入远端模型聚合代理需要密钥，请填写远端密钥。");
    }
    saveSecrets(this.directory, secrets);
    saveAggregatorConfig(this.directory, config);
    if (aggregatorMode(config) !== "remote") {
      await this.writeRuntime(config, secrets);
      if (listenChanged) await this.restartRunningRunner(config.port, config.host);
      await this.healStaleRunner(config).catch(() => undefined);
    }
    this.refreshDerivedAfterConfigChange();
    return this.status();
  }

  /**
   * Host/port are read once at runner startup, so an already-running service must
   * be stopped before starting again (`systemctl start` on an active unit is a no-op).
   */
  private async restartRunningRunner(port: number, host?: string): Promise<boolean> {
    if (!(await this.autostart.isRunning().catch(() => false))) return false;
    await this.autostart.stop();
    await sleep(300);
    await this.autostart.start();
    await this.waitForHealth(port, host);
    return true;
  }

  private async install(
    rawConfig: unknown | undefined,
    incomingSecrets?: SecretMap,
    nodePathOverride?: string,
  ): Promise<ModelAggregatorStatus> {
    if (!PLATFORM_SUPPORTED) {
      throw new Error("模型聚合代理目前仅支持 macOS 与 Linux。");
    }
    const existingConfig = await loadAggregatorConfig(this.directory);
    const config = normalizeAggregatorConfig(
      validateAggregatorConfig(rawConfig ?? existingConfig ?? defaultAggregatorConfig()),
    );
    await this.ensureAccessKey();
    const existingSecrets = await loadSecrets(this.directory);
    const secrets = mergeSecrets(existingSecrets, incomingSecrets);
    if (aggregatorMode(config) === "remote") {
      if (!remoteAggregatorSecret(secrets).trim()) {
        throw new Error("接入远端模型聚合代理需要密钥，请填写远端密钥。");
      }
      saveSecrets(this.directory, secrets);
      saveAggregatorConfig(this.directory, config);
      this.refreshDerivedAfterConfigChange();
      return this.status();
    }

    const nodePath = nodePathOverride?.trim() || config.nodePath || (await resolveNodePath());
    if (!nodePath) {
      throw new Error("未找到可用的 Node.js（需 20+）。请在配置中指定 Node 可执行路径后重试。");
    }

    saveSecrets(this.directory, secrets);
    saveAggregatorConfig(this.directory, config);
    await writePrivateFileAtomic(this.paths().runner, AGGREGATOR_RUNNER_SOURCE);
    const environment = await resolveTargetEnvValues(config.targets, this.resolveCredential);
    await this.writeRuntime(config, secrets, undefined, environment);

    await this.autostart.writeUnit({
      nodePath,
      runnerPath: this.paths().runner,
      runtimePath: this.paths().runtime,
      outLog: this.paths().outLog,
      errLog: this.paths().errLog,
      environment,
    });
    if (config.autostart) await this.autostart.register();
    if (!(await this.restartRunningRunner(config.port, config.host))) {
      await this.autostart.start();
      await this.waitForHealth(config.port, config.host);
    }
    this.refreshDerivedAfterConfigChange();
    return this.status();
  }

  private async writeRuntime(
    config: AggregatorConfig,
    secrets: SecretMap,
    presetExtras?: AggregatorRuntimeExtras,
    presetEnv?: Readonly<Record<string, string>>,
  ): Promise<void> {
    let extras = presetExtras;
    if (!extras && this.extrasProvider) {
      try {
        extras = await this.extrasProvider();
      } catch {
        extras = undefined;
      }
    }
    const envValues =
      presetEnv ?? (await resolveTargetEnvValues(config.targets, this.resolveCredential));
    const conversionRuntime = await this.conversionRuntime.snapshotPaths().catch(() => undefined);
    await writeRuntimeSnapshot(
      this.directory,
      config,
      secrets,
      extras,
      envValues,
      conversionRuntime,
    );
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

  private aggregatorKeyStatus(
    extra: { includeLocalKey?: boolean; includeRemoteKey?: boolean },
    accessKey: string,
    secrets: SecretMap,
  ): Pick<
    ModelAggregatorStatus,
    "accessKeyConfigured" | "localKey" | "remoteSecretConfigured" | "remoteKey"
  > {
    const remoteKey = remoteAggregatorSecret(secrets).trim();
    return {
      accessKeyConfigured: Boolean(accessKey),
      ...(extra.includeLocalKey && accessKey ? { localKey: accessKey } : {}),
      remoteSecretConfigured: Boolean(remoteKey),
      ...(extra.includeRemoteKey && remoteKey ? { remoteKey } : {}),
    };
  }

  async status(
    extra: {
      logsLines?: number;
      includeLocalKey?: boolean;
      includeRemoteKey?: boolean;
      routeTest?: ModelAggregatorStatus["routeTest"];
      targetTest?: ModelAggregatorStatus["targetTest"];
      arkModelLookup?: ModelAggregatorStatus["arkModelLookup"];
      codex?: ModelAggregatorStatus["codex"];
      importPreview?: ModelAggregatorStatus["importPreview"];
      models?: AggregatorModelEntry[];
      modelConflicts?: ModelAggregatorStatus["modelConflicts"];
      agentProfile?: AggregatorAgentProfileResult;
      apiImport?: AggregatorApiImport;
    } = {},
  ): Promise<ModelAggregatorStatus> {
    const config = await loadAggregatorConfig(this.directory).catch(() => undefined);
    const accessKey = await this.ensureAccessKey().catch(() => "");
    const secrets: SecretMap = await loadSecrets(this.directory).catch(() => ({}));
    const mode = aggregatorMode(config);
    const unitExists = await fileExists(this.autostart.unitFile);
    const installed = (await fileExists(this.paths().runner)) && config !== undefined;
    const running = PLATFORM_SUPPORTED
      ? await this.autostart.isRunning().catch(() => false)
      : false;
    const healthInfo = config ? await probeHealthInfo(config.host, config.port) : { ok: false };
    const health = healthInfo.ok;
    const runnerHealth = classifyAggregatorRunnerHealth(
      { runnerHash: CURRENT_RUNNER_HASH, runtimePath: this.paths().runtime },
      healthInfo,
    );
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
    const coordinationSecretConfigured = await this.hasCoordinationSecret();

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
      mode,
      ...this.aggregatorKeyStatus(extra, accessKey, secrets),
      quotaSecretConfigured: isQuotaSecretConfigured(config, secrets),
      coordinationSecretConfigured,
      targets: config ? publicTargets(config, secrets) : undefined,
      logs,
      codex,
      routeTest: extra.routeTest,
      targetTest: extra.targetTest,
      arkModelLookup: extra.arkModelLookup,
      importPreview: extra.importPreview,
      models: extra.models,
      modelConflicts: extra.modelConflicts,
      agentProfile: extra.agentProfile,
      apiImport: extra.apiImport,
      conversionRuntime: await this.conversionRuntime.summary().catch(() => undefined),
      checks: this.buildChecks({
        config,
        unitExists,
        nodePath,
        running: running || health,
        linger,
        runnerHealth,
        runtimePath: healthInfo.runtimePath,
      }),
    };
    return status;
  }

  private async hasCoordinationSecret(): Promise<boolean> {
    if (!this.extrasProvider) return false;
    try {
      const extras = await this.extrasProvider();
      return Boolean(extras?.coordination?.secret);
    } catch {
      return false;
    }
  }

  private buildChecks(args: {
    config?: AggregatorConfig;
    unitExists: boolean;
    nodePath?: string;
    running: boolean;
    linger?: boolean;
    runnerHealth?: AggregatorRunnerHealthState;
    runtimePath?: string;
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
    if (args.running && args.runnerHealth === "current") {
      checks.push({
        id: "runner",
        label: "运行器版本",
        status: "pass",
        message: "与当前 Paseo 版本和配置目录一致",
      });
    } else if (args.running && args.runnerHealth === "stale-runner") {
      checks.push({
        id: "runner",
        label: "运行器版本",
        status: "warn",
        message: "正在运行旧版或旧目录的聚合运行器；保存配置或重启聚合服务后自动切换",
      });
    } else if (args.running && args.runnerHealth === "stale-runtime") {
      checks.push({
        id: "runner",
        label: "运行器版本",
        status: "warn",
        message: `运行器读取的配置快照不是当前目录${
          args.runtimePath ? `（${args.runtimePath}）` : ""
        }；保存配置或重启聚合服务后自动切换`,
      });
    }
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

function normalizeAggregatorConfig(config: AggregatorConfig): AggregatorConfig {
  return {
    ...config,
    mode: config.mode ?? "local",
    ...(config.remote ? { remote: { url: normalizeRemoteUrl(config.remote.url) } } : {}),
  };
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

async function probeHealthInfo(host: string, port: number): Promise<AggregatorHealthProbe> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const response = await fetch(`http://${host}:${port}/healthz`, { signal: controller.signal });
    clearTimeout(timer);
    if (!response.ok) return { ok: false };
    let payload: Record<string, unknown> = {};
    try {
      const parsed = (await response.json()) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    } catch {
      /* older runners or non-JSON health bodies still count as reachable */
    }
    return {
      ok: true,
      ...(typeof payload.runnerHash === "string" ? { runnerHash: payload.runnerHash } : {}),
      ...(typeof payload.runtimePath === "string" ? { runtimePath: payload.runtimePath } : {}),
    };
  } catch {
    return { ok: false };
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
function arkProbeEndpointConfig(
  action: Extract<ModelAggregatorAction, { type: "resolveArkModelName" }>,
  savedTarget: AggregatorConfig["targets"][number] | undefined,
): { endpoint: string; baseUrl: string; wire: AggregatorWireApi; auth: AggregatorAuth } {
  const endpoint = action.endpoint.trim();
  if (!endpoint) throw new Error("请先填写接入点。");
  const rawBaseUrl = action.baseUrl?.trim() || savedTarget?.baseUrl || "";
  if (!rawBaseUrl) throw new Error("请先填写方舟 Base URL。");
  let baseUrl: string;
  try {
    baseUrl = normalizeAggregatorBaseUrl("ark", rawBaseUrl);
  } catch {
    throw new Error("方舟 Base URL 不合法。");
  }
  const wireApis = normalizeAggregatorWireApis({
    wireApis: action.wireApis,
    wireApi: action.wireApi ?? savedTarget?.wireApi,
  });
  const wire = wireApis.includes(AGGREGATOR_DEFAULT_WIRE_API)
    ? AGGREGATOR_DEFAULT_WIRE_API
    : wireApis[0]!;
  const auth = action.auth ?? savedTarget?.auth;
  if (!auth) throw new Error("缺少认证配置。");
  return { endpoint, baseUrl, wire, auth };
}

function arkProbeAuthHeaders(
  auth: AggregatorAuth,
  secret: string,
  wire: AggregatorWireApi,
): Record<string, string> {
  if (auth.type === "bearer") {
    return {
      authorization: `Bearer ${secret}`,
      ...(wire === "messages" ? { "x-api-key": secret } : {}),
    };
  }
  if (auth.type === "header") {
    return { [auth.headerName]: `${auth.valuePrefix ?? ""}${secret}` };
  }
  return {};
}

function probeTargetSecret(
  auth: AggregatorConfig["targets"][number]["auth"],
  secrets: SecretMap,
  resolvedEnv?: Readonly<Record<string, string>>,
): string {
  if (auth.type === "none") return "";
  const envValue = auth.envKey
    ? process.env[auth.envKey]?.trim() || resolvedEnv?.[auth.envKey]?.trim()
    : "";
  return envValue || (auth.secretRef ? (secrets[auth.secretRef] ?? "") : "");
}

async function probeTarget(
  target: AggregatorConfig["targets"][number],
  secrets: SecretMap,
  resolvedEnv?: Readonly<Record<string, string>>,
): Promise<{ targetId: string; ok: boolean; status?: number; ms?: number; error?: string }> {
  const started = Date.now();
  const headers: Record<string, string> = {};
  const auth = target.auth;
  const secret = probeTargetSecret(auth, secrets, resolvedEnv);
  if (auth.type === "bearer" && secret) headers.authorization = `Bearer ${secret}`;
  if (auth.type === "header" && secret)
    headers[auth.headerName] = `${auth.valuePrefix ?? ""}${secret}`;
  let url = target.modelsUrl;
  if (!url && target.sourceType === "ark") {
    const arkBaseUrl = normalizeAggregatorBaseUrl("ark", target.baseUrl);
    const wireApis = normalizeAggregatorWireApis(target);
    const protocol = wireApis.includes(AGGREGATOR_DEFAULT_WIRE_API)
      ? AGGREGATOR_DEFAULT_WIRE_API
      : wireApis[0]!;
    url = resolveAggregatorTargetUrl({ sourceType: "ark", baseUrl: arkBaseUrl }, protocol);
  }
  if (!url) url = target.baseUrl.replace(/\/+$/, "") + "/models";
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
