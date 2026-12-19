import os from "node:os";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { access, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  ModelGatewayAction,
  ModelGatewayStatus,
  ModelGatewayInstallation,
  ModelGatewayDiagnosticCheck,
} from "@getpaseo/protocol/model-gateway";
import { ModelGatewayActionSchema } from "@getpaseo/protocol/model-gateway";
import { writePrivateFileAtomic } from "../private-files.js";
import { acquireLock } from "../process-management/lock.js";
import { gatewayDirectory } from "./paths.js";
import {
  gatewayRuntimePython,
  installGatewayPython,
  installLiteLLM,
  writeGatewayConfiguration,
} from "./installer.js";
import type { GatewayPackageUpdate } from "./installer.js";
import { GatewayAutostart } from "./autostart.js";
import {
  appendGatewayInstallLog,
  checkPipIndexReachability,
  litellmDiagnostic,
  pipDiagnostic,
  pythonDiagnostic,
  readGatewayFileTail,
  saveGatewayFailureSnapshot,
  updateGatewayFailureSnapshot,
  venvDiagnostic,
  type GatewayFailureSnapshot,
} from "./diagnostics.js";
import {
  GATEWAY_STAGE_LABELS,
  GatewayInstallError,
  asGatewayInstallError,
  formatGatewayDiagnostics,
  type GatewayFailureStage,
} from "./errors.js";
import {
  effectiveGatewayInstallPaths,
  inspectGatewayInstallation,
  resolveInstallPath,
} from "./installation-plan.js";
import {
  readGatewayModels,
  readGatewayRoutes,
  mergeGatewayRoutes,
  type GatewayRoute,
} from "./routes.js";

function supportsLocalGateway(): boolean {
  return process.platform === "darwin" || process.platform === "linux";
}
async function restoreGatewayFiles(directory: string, backups: Map<string, string | undefined>) {
  let recovered = true;
  for (const [name, contents] of backups) {
    const file = path.join(directory, name);
    const restore =
      contents === undefined ? rm(file, { force: true }) : writePrivateFileAtomic(file, contents);
    await restore.catch(() => {
      recovered = false;
    });
  }
  return recovered;
}

async function portAvailable(port: number) {
  await new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once("error", () => reject(new Error(`本地端口 ${port} 已被占用。`)));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve()));
  });
}
function previousStatusFields(
  previous: ModelGatewayStatus | undefined,
): Partial<ModelGatewayStatus> {
  const fields: Partial<ModelGatewayStatus> = {};
  if (previous?.error) fields.error = previous.error;
  if (previous?.errorStage) fields.errorStage = previous.errorStage;
  if (previous?.diagnostics) fields.diagnostics = previous.diagnostics;
  if (previous?.failureSnapshot) fields.failureSnapshot = previous.failureSnapshot;
  return fields;
}
async function readActiveState(directory: string) {
  try {
    const text = await readFile(path.join(directory, "active.json"), "utf8");
    return JSON.parse(text) as { port: number; providerIds?: string[]; aliases?: string[] };
  } catch {
    return undefined;
  }
}
function statusPort(
  previous: ModelGatewayStatus | undefined,
  active: { port?: number } | undefined,
): number | undefined {
  if (previous?.stage === "failed") return active?.port ?? previous?.port;
  return previous?.port ?? active?.port;
}
function installFailureMessage(
  failure: GatewayInstallError,
  recovered: boolean,
  replaced: boolean,
  hadExisting: boolean,
): string {
  if (!recovered) {
    return `${failure.message}；恢复旧服务失败，请检查独立目录和代理运行状态。`;
  }
  if (replaced) {
    return hadExisting ? `${failure.message}；已恢复原有代理配置和服务。` : failure.message;
  }
  return hadExisting ? `${failure.message}；原有代理配置和服务未改动。` : failure.message;
}
function installRollbackSummary(
  replaced: boolean,
  recovered: boolean,
  hadExisting: boolean,
  errors: string[],
): string {
  if (!replaced) return hadExisting ? "原有配置和服务未改动。" : "首次安装未产生原有配置。";
  if (!recovered) return `恢复旧服务失败：${errors.join("；")}`;
  return hadExisting ? "已恢复原有配置和服务。" : "已清理本次失败产生的配置。";
}
async function gatewayModelStatus(directory: string, installed: boolean) {
  try {
    const models = await readGatewayModels(directory);
    if (models === undefined && installed) throw new Error("Missing installed model configuration");
    return { models, routeCount: models?.length };
  } catch {
    // Do not expose parser errors: snapshots can contain upstream credentials.
    return { modelsError: "读取已接入模型失败，请检查独立目录中的模型配置。" };
  }
}
export class ModelGatewayService {
  readonly directory: string;
  readonly autostart: GatewayAutostart;
  private installing = false;
  private readonly userHome: string;
  private readonly confirmations = new Map<
    string,
    { port: number; plan: ModelGatewayInstallation; expires: number }
  >();
  private installation: ModelGatewayInstallation | undefined;
  constructor(
    options: {
      userHome?: string;
      directory?: string;
    } = {},
  ) {
    const home = options.userHome ?? os.homedir();
    this.userHome = home;
    this.directory = options.directory ?? gatewayDirectory(home);
    this.autostart = new GatewayAutostart(this.directory, home);
  }
  private async state() {
    try {
      return JSON.parse(
        await readFile(path.join(this.directory, "status.json"), "utf8"),
      ) as ModelGatewayStatus;
    } catch {
      return undefined;
    }
  }
  async status(): Promise<ModelGatewayStatus> {
    const previous = await this.state();
    const active = await readActiveState(this.directory);
    const installed = active !== undefined || previous?.stage === "ready";
    const supported = supportsLocalGateway();
    return {
      stage: previous?.stage ?? "absent",
      port: statusPort(previous, active),
      providerIds: active?.providerIds ?? previous?.providerIds ?? [],
      ...(await gatewayModelStatus(this.directory, installed)),
      directory: this.directory,
      paths: await effectiveGatewayInstallPaths(this.directory, this.userHome),
      supported,
      running: supported && (await this.autostart.running()),
      ...previousStatusFields(previous),
      installation: this.installation,
    };
  }
  private async stage(
    stage: ModelGatewayStatus["stage"],
    port: number,
    providerIds: string[],
    error?: string,
    details: Partial<
      Pick<ModelGatewayStatus, "errorStage" | "diagnostics" | "failureSnapshot">
    > = {},
  ) {
    await writePrivateFileAtomic(
      path.join(this.directory, "status.json"),
      JSON.stringify({
        stage,
        port,
        providerIds,
        directory: this.directory,
        supported: true,
        running: false,
        ...(error ? { error } : {}),
        ...(details.errorStage ? { errorStage: details.errorStage } : {}),
        ...(details.diagnostics ? { diagnostics: details.diagnostics } : {}),
        ...(details.failureSnapshot ? { failureSnapshot: details.failureSnapshot } : {}),
      }),
    );
  }
  private async logInstall(message: string) {
    await appendGatewayInstallLog(this.directory, message);
  }
  async manage(
    input: ModelGatewayAction,
    routes: GatewayRoute[] = [],
  ): Promise<ModelGatewayStatus> {
    const action = ModelGatewayActionSchema.parse(input);
    if (action.type === "status") return this.status();
    if (action.type === "profile") throw new Error("请在模型的 Agent 配置中生成独立启动文件。");
    if (!supportsLocalGateway())
      throw new Error("本机自动安装当前支持 macOS 与 Linux；其他主机请使用外部模型代理。");
    if (action.type === "inspect") return this.inspect(action);
    if (action.type === "diagnose") return this.diagnose(action);
    if (action.type === "install") return this.beginInstall(action, routes);
    if (action.type === "logs") {
      const serviceLogs = await readGatewayFileTail(
        path.join(this.directory, "service.log"),
        32768,
      );
      const installLogs = await readGatewayFileTail(
        path.join(this.directory, "install.log"),
        32768,
      );
      const logs = [
        serviceLogs && `=== service.log ===\n${serviceLogs}`,
        installLogs && `=== install.log ===\n${installLogs}`,
      ]
        .filter(Boolean)
        .join("\n\n");
      return { ...(await this.status()), logs };
    }
    if (this.installing) throw new Error("代理正在安装，请等待安装完成。");
    if (action.type === "stop" || action.type === "restart") await this.autostart.stop();
    if (action.type === "start" || action.type === "restart") {
      const state = await this.status();
      if (!state.port) throw new Error("请先安装模型代理。");
      if (!state.running) await portAvailable(state.port);
      await this.autostart.start();
    }
    if (action.type === "test") await this.waitHealthy();
    return this.status();
  }
  private async inspect(action: Extract<ModelGatewayAction, { type: "inspect" }>) {
    const plan = await inspectGatewayInstallation({
      directory: this.directory,
      userHome: this.userHome,
      paths: action.paths,
    });
    for (const [id, ticket] of this.confirmations)
      if (ticket.expires <= Date.now()) this.confirmations.delete(id);
    if (plan.canInstall) {
      if (this.confirmations.size >= 64)
        this.confirmations.delete(this.confirmations.keys().next().value!);
      plan.confirmationId = randomUUID();
      const { confirmationId: _id, ...approved } = plan;
      this.confirmations.set(plan.confirmationId, {
        port: action.port,
        plan: approved,
        expires: Date.now() + 10 * 60 * 1000,
      });
    }
    return { ...(await this.status()), installation: plan };
  }
  private async checkAutostartUnit(): Promise<ModelGatewayDiagnosticCheck> {
    try {
      const unit = await this.autostart.previewUnit();
      if (process.platform === "linux") {
        const workingDirectory = /^WorkingDirectory=(.*)$/m.exec(unit)?.[1] ?? "";
        if (!workingDirectory.startsWith("/") || workingDirectory.startsWith('"')) {
          return {
            id: "unit",
            label: "登录自启配置",
            status: "fail",
            message: "WorkingDirectory 必须是无外层引号的绝对路径。",
          };
        }
        const python = await gatewayRuntimePython(this.directory).catch(() => undefined);
        const runner = path.join(this.directory, "runner.py");
        const ready =
          python !== undefined &&
          (await access(python).then(
            () => true,
            () => false,
          )) &&
          (await access(runner).then(
            () => true,
            () => false,
          ));
        if (!ready) {
          return {
            id: "unit",
            label: "登录自启配置",
            status: "warn",
            message:
              "运行文件尚未生成，已校验 unit 路径格式；完整 systemd-analyze 校验将在安装时执行。",
          };
        }
        const verification = await this.autostart.verifyPreviewUnit?.();
        if (verification && !verification.ok) {
          return {
            id: "unit",
            label: "登录自启配置",
            status: "fail",
            message: verification.message,
          };
        }
        return {
          id: "unit",
          label: "登录自启配置",
          status: "pass",
          message: verification?.message ?? "systemd unit 校验通过。",
        };
      }
      return {
        id: "unit",
        label: "登录自启配置",
        status: "pass",
        message: "LaunchAgent 配置可生成。",
      };
    } catch (error) {
      const failure = asGatewayInstallError(error, "unit");
      return {
        id: "unit",
        label: "登录自启配置",
        status: "fail",
        message: failure.message,
      };
    }
  }
  private async checkPort(
    port: number,
    state: ModelGatewayStatus,
  ): Promise<ModelGatewayDiagnosticCheck> {
    if (state.running && state.port === port) {
      return {
        id: "port",
        label: "本地端口",
        status: "pass",
        message: `当前代理服务正在使用端口 ${port}。`,
      };
    }
    try {
      await portAvailable(port);
      return {
        id: "port",
        label: "本地端口",
        status: "pass",
        message: `端口 ${port} 可用。`,
      };
    } catch (error) {
      return {
        id: "port",
        label: "本地端口",
        status: "fail",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
  private async diagnose(action: Extract<ModelGatewayAction, { type: "diagnose" }>) {
    const plan = await inspectGatewayInstallation({
      directory: this.directory,
      userHome: this.userHome,
      paths: action.paths,
    });
    const state = await this.status();
    const checks = [
      pythonDiagnostic(plan),
      venvDiagnostic(plan),
      pipDiagnostic(plan),
      await checkPipIndexReachability(plan),
      litellmDiagnostic(plan),
      await this.checkAutostartUnit(),
      await this.checkPort(action.port, state),
    ];
    return { ...state, installation: plan, checks };
  }
  private async beginInstall(
    action: Extract<ModelGatewayAction, { type: "install" }>,
    updates: GatewayRoute[],
  ) {
    const ticket = action.confirmationId
      ? this.confirmations.get(action.confirmationId)
      : undefined;
    if (!ticket || ticket.expires <= Date.now())
      throw new Error("请先检查安装计划并确认；确认已过期或已使用。");
    this.confirmations.delete(action.confirmationId!);
    const requested = { ...ticket.plan.paths };
    for (const component of ["python", "venv", "litellm"] as const) {
      if (action.paths?.[component])
        requested[component] = resolveInstallPath(action.paths[component], this.userHome);
    }
    if (path.basename(requested.litellm) === "litellm")
      requested.litellm = path.dirname(requested.litellm);
    if (ticket.port !== action.port || !isDeepStrictEqual(requested, ticket.plan.paths))
      throw new Error("安装路径或端口已修改，请重新检查并确认。");
    if (this.installing) throw new Error("代理正在安装，请等待安装完成后重新检查并确认。");
    this.installing = true;
    let release: (() => Promise<void>) | undefined;
    let routes: GatewayRoute[];
    let ids: string[];
    try {
      release = await acquireLock(path.join(this.directory, ".install-lock"), 1000);
      const current = await inspectGatewayInstallation({
        directory: this.directory,
        userHome: this.userHome,
        paths: ticket.plan.paths,
      });
      if (!isDeepStrictEqual(current, ticket.plan))
        throw new Error("环境已变化，请重新检查安装计划并确认。");
      const running = await this.autostart.running();
      const previous = await this.status();
      routes = mergeGatewayRoutes(await readGatewayRoutes(this.directory), updates);
      ids = [...new Set([...(previous.providerIds ?? []), ...(action.providerIds ?? [])])];
      if (!running || previous.port !== action.port) await portAvailable(action.port);
      await this.stage("python", action.port, ids);
      this.installation = { ...ticket.plan, canInstall: false };
    } catch (error) {
      this.installing = false;
      await release?.();
      throw error;
    }
    void this.install(action.port, routes, ids, release, ticket.plan)
      .catch(() => {})
      .finally(() => {
        this.installing = false;
      });
    return this.status();
  }
  private async captureInstallFailure(
    failure: GatewayInstallError,
    plan: ModelGatewayInstallation,
  ) {
    const unit = await readFile(this.autostart.unitFile, "utf8").catch(() => undefined);
    let autostart: string | undefined;
    try {
      autostart = await this.autostart.diagnostics?.();
    } catch (diagnosticsError) {
      autostart = `采集自启诊断失败：${asGatewayInstallError(diagnosticsError, failure.stage).message}`;
    }
    const snapshot: GatewayFailureSnapshot = {
      timestamp: new Date().toISOString(),
      stage: failure.stage,
      message: failure.message,
      detail: failure.detail,
      command: failure.command,
      exitCode: failure.exitCode,
      signal: failure.signal,
      stderr: failure.stderr,
      directory: this.directory,
      plan,
      unit,
      autostart: autostart || undefined,
      diagnostics: "",
    };
    snapshot.diagnostics = formatGatewayDiagnostics(failure, {
      directory: this.directory,
      autostart: snapshot.autostart,
    });
    const snapshotPath = await saveGatewayFailureSnapshot(this.directory, snapshot);
    return { snapshot, snapshotPath };
  }
  private async rollbackInstall(
    backups: Map<string, string | undefined>,
    wasRunning: boolean,
    packages: GatewayPackageUpdate | undefined,
  ) {
    let recovered = true;
    const errors: string[] = [];
    const record = (message: string, error: unknown) => {
      recovered = false;
      errors.push(`${message}：${asGatewayInstallError(error, "rollback").message}`);
    };
    await this.autostart.stop().catch((error: unknown) => record("停止新服务失败", error));
    await packages?.rollback().catch((error: unknown) => record("回滚依赖失败", error));
    for (const [name, contents] of backups) {
      const file =
        name === "launch-agent" ? this.autostart.unitFile : path.join(this.directory, name);
      if (contents !== undefined) {
        await writePrivateFileAtomic(file, contents).catch((error: unknown) =>
          record(`恢复 ${name} 失败`, error),
        );
      } else {
        await rm(file, { force: true }).catch((error: unknown) =>
          record(`删除 ${name} 失败`, error),
        );
      }
    }
    if (backups.get("active.json") && wasRunning) {
      await this.autostart.start().catch((error: unknown) => record("重启旧服务失败", error));
    }
    return { recovered, errors };
  }
  private async install(
    port: number,
    routes: GatewayRoute[],
    ids: string[],
    release: () => Promise<void>,
    plan: ModelGatewayInstallation,
  ) {
    const backups = new Map<string, string | undefined>();
    let replaced = false;
    let wasRunning = false;
    let hadExisting = false;
    let packages: GatewayPackageUpdate | undefined;
    let phase: GatewayFailureStage = "python";
    try {
      wasRunning = await this.autostart.running();
      for (const name of [
        "routes.json",
        "config.yaml",
        "credentials.json",
        "runner.py",
        "active.json",
        "runtime.json",
      ]) {
        backups.set(
          name,
          await readFile(path.join(this.directory, name), "utf8").catch(() => undefined),
        );
      }
      backups.set(
        "launch-agent",
        await readFile(this.autostart.unitFile, "utf8").catch(() => undefined),
      );
      hadExisting =
        backups.get("active.json") !== undefined || backups.get("launch-agent") !== undefined;
      await this.logInstall(
        `开始安装：python=${plan.paths.python} venv=${plan.paths.venv} litellm=${plan.paths.litellm}`,
      );
      phase = "python";
      const runtime = await installGatewayPython(this.directory, plan);
      await this.logInstall("Python 环境准备完成。");
      phase = "litellm";
      await this.stage("litellm", port, ids);
      packages = await installLiteLLM(runtime, plan);
      await this.logInstall(
        packages ? "LiteLLM 安装验证完成，等待切换。" : "LiteLLM 已复用并通过验证。",
      );
      phase = "configuration";
      await this.stage("configuration", port, ids);
      // Credentials/configuration are snapshotted separately from Paseo.
      phase = "start";
      await this.autostart.stop();
      replaced = true;
      phase = "configuration";
      await packages?.commit();
      await writeGatewayConfiguration(this.directory, port, routes, ids);
      await writePrivateFileAtomic(
        path.join(this.directory, "runtime.json"),
        JSON.stringify({ ...plan.paths, interpreter: runtime.python }),
      );
      await this.logInstall("代理配置已写入。");
      phase = "unit";
      await this.stage("autostart", port, ids);
      await this.autostart.register();
      await this.logInstall("登录自启服务已注册并通过校验。");
      phase = "start";
      await this.autostart.start();
      await this.logInstall("模型代理服务已启动，开始健康检查。");
      phase = "health";
      await this.waitHealthy();
      await this.logInstall(`安装成功：健康检查通过（端口 ${port}）。`);
      await this.stage("ready", port, ids);
      await packages?.finish().catch(() => {});
    } catch (error) {
      const failure = asGatewayInstallError(error, phase);
      // Capture the failure scene before rollback mutates files and the unit.
      const { snapshot, snapshotPath } = await this.captureInstallFailure(failure, plan);
      await this.logInstall(
        `安装失败（阶段：${GATEWAY_STAGE_LABELS[failure.stage]}）：${failure.message}`,
      );
      const rollback = replaced
        ? await this.rollbackInstall(backups, wasRunning, packages)
        : { recovered: true, errors: [] };
      const finalStage: GatewayFailureStage = rollback.recovered ? failure.stage : "rollback";
      const rollbackSummary = installRollbackSummary(
        replaced,
        rollback.recovered,
        hadExisting,
        rollback.errors,
      );
      const message = installFailureMessage(failure, rollback.recovered, replaced, hadExisting);
      const diagnostics = formatGatewayDiagnostics(failure, {
        directory: this.directory,
        autostart: snapshot.autostart,
        rollback: rollbackSummary,
        snapshot: snapshotPath,
      });
      if (snapshotPath) {
        snapshot.stage = finalStage;
        snapshot.diagnostics = diagnostics;
        snapshot.rollback = { recovered: rollback.recovered, errors: rollback.errors };
        await updateGatewayFailureSnapshot(snapshotPath, snapshot);
      }
      await this.logInstall(
        `安装结果：${rollback.recovered ? "已恢复" : "恢复失败"}；${rollbackSummary}${snapshotPath ? `；失败快照：${snapshotPath}` : ""}`,
      );
      await this.stage("failed", port, ids, message, {
        errorStage: finalStage,
        diagnostics,
        failureSnapshot: snapshotPath,
      });
    } finally {
      await packages?.cleanup().catch(() => {});
      await release();
    }
  }
  private async waitHealthy() {
    const active = JSON.parse(await readFile(path.join(this.directory, "active.json"), "utf8")) as {
      port: number;
    };
    const secrets = JSON.parse(
      await readFile(path.join(this.directory, "credentials.json"), "utf8"),
    ) as { gatewayToken: string };
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        const response = await fetch(`http://127.0.0.1:${active.port}/health/liveliness`, {
          headers: { authorization: "Bearer " + secrets.gatewayToken },
          signal: AbortSignal.timeout(2000),
        });
        if (response.ok) return;
      } catch {
        /* Wait for Python imports/startup. */
      }
      await sleep(1000);
    }
    throw new GatewayInstallError("代理健康检查失败，请查看日志和诊断信息。", {
      stage: "health",
    });
  }
  async registerRoutes(updates: GatewayRoute[]) {
    if (this.installing) throw new Error("代理正在安装，请等待安装完成。");
    const release = await acquireLock(path.join(this.directory, ".install-lock"), 1000);
    try {
      const active = await readFile(path.join(this.directory, "active.json"), "utf8")
        .then((text) => JSON.parse(text) as { port: number; providerIds?: string[] })
        .catch(() => undefined);
      if (!active?.port) throw new Error("请先安装模型代理，再接入此模型。");
      const previousRoutes = await readGatewayRoutes(this.directory);
      const routes = mergeGatewayRoutes(previousRoutes, updates);
      if (isDeepStrictEqual(routes, previousRoutes)) return this.status();
      const backups = new Map<string, string | undefined>();
      for (const name of [
        "routes.json",
        "config.yaml",
        "credentials.json",
        "runner.py",
        "active.json",
      ]) {
        backups.set(
          name,
          await readFile(path.join(this.directory, name), "utf8").catch(() => undefined),
        );
      }
      const running = await this.autostart.running();
      let replaced = false;
      try {
        if (running) await this.autostart.stop();
        replaced = true;
        await writeGatewayConfiguration(this.directory, active.port, routes, active.providerIds);
        if (running) {
          await this.autostart.start();
          await this.waitHealthy();
        }
      } catch {
        let recovered = true;
        if (replaced) {
          await this.autostart.stop().catch(() => {
            recovered = false;
          });
          const filesRecovered = await restoreGatewayFiles(this.directory, backups);
          recovered = filesRecovered && recovered;
          if (running)
            await this.autostart.start().catch(() => {
              recovered = false;
            });
        }
        throw new Error(
          recovered
            ? "接入模型失败，原有代理配置已保留。"
            : "接入模型失败，恢复旧服务时发生错误，请检查代理状态。",
        );
      }
      return this.status();
    } finally {
      await release();
    }
  }
}
const services = new Map<string, ModelGatewayService>();
export function getModelGatewayService(key: string) {
  let service = services.get(key);
  if (!service) {
    service = new ModelGatewayService({ userHome: key });
    services.set(key, service);
  }
  return service;
}
