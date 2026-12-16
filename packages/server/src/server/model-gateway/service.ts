import os from "node:os";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  ModelGatewayAction,
  ModelGatewayStatus,
  ModelGatewayInstallation,
} from "@getpaseo/protocol/model-gateway";
import { ModelGatewayActionSchema } from "@getpaseo/protocol/model-gateway";
import { writePrivateFileAtomic } from "../private-files.js";
import { acquireLock } from "../process-management/lock.js";
import { gatewayDirectory } from "./paths.js";
import { installGatewayPython, installLiteLLM, writeGatewayConfiguration } from "./installer.js";
import type { GatewayPackageUpdate } from "./installer.js";
import { GatewayAutostart } from "./autostart.js";
import { inspectGatewayInstallation, resolveInstallPath } from "./installation-plan.js";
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
    const active = await readFile(path.join(this.directory, "active.json"), "utf8")
      .then(
        (text) => JSON.parse(text) as { port: number; providerIds?: string[]; aliases?: string[] },
      )
      .catch(() => undefined);
    const installed = active !== undefined || previous?.stage === "ready";
    return {
      stage: previous?.stage ?? "absent",
      port:
        previous?.stage === "failed"
          ? (active?.port ?? previous?.port)
          : (previous?.port ?? active?.port),
      providerIds: active?.providerIds ?? previous?.providerIds ?? [],
      ...(await gatewayModelStatus(this.directory, installed)),
      directory: this.directory,
      supported: supportsLocalGateway(),
      running: supportsLocalGateway() && (await this.autostart.running()),
      ...(previous?.error ? { error: previous.error } : {}),
      installation: this.installation,
    };
  }
  private async stage(
    stage: ModelGatewayStatus["stage"],
    port: number,
    providerIds: string[],
    error?: string,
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
        error,
      }),
    );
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
    if (action.type === "install") return this.beginInstall(action, routes);
    if (action.type === "logs") {
      const file = path.join(this.directory, "service.log");
      let logs = "";
      try {
        const { open } = await import("node:fs/promises");
        const handle = await open(file, "r");
        try {
          const size = (await handle.stat()).size;
          const buffer = Buffer.alloc(Math.min(size, 32768));
          await handle.read(buffer, 0, buffer.length, Math.max(0, size - buffer.length));
          logs = buffer.toString();
        } finally {
          await handle.close();
        }
      } catch {
        /* No log until the first start. */
      }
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
    let packages: GatewayPackageUpdate | undefined;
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
      const runtime = await installGatewayPython(this.directory, plan);
      await this.stage("litellm", port, ids);
      packages = await installLiteLLM(runtime, plan);
      await this.stage("configuration", port, ids);
      // Credentials/configuration are snapshotted separately from Paseo.
      await this.autostart.stop();
      replaced = true;
      await packages?.commit();
      await writeGatewayConfiguration(this.directory, port, routes, ids);
      await writePrivateFileAtomic(
        path.join(this.directory, "runtime.json"),
        JSON.stringify({ ...plan.paths, interpreter: runtime.python }),
      );
      await this.stage("autostart", port, ids);
      await this.autostart.register();
      await this.autostart.start();
      await this.waitHealthy();
      await this.stage("ready", port, ids);
      await packages?.finish().catch(() => {});
    } catch {
      let recovered = true;
      if (replaced) {
        await this.autostart.stop().catch(() => {
          recovered = false;
        });
        await packages?.rollback().catch(() => {
          recovered = false;
        });
        for (const [name, contents] of backups) {
          const file =
            name === "launch-agent" ? this.autostart.unitFile : path.join(this.directory, name);
          if (contents !== undefined)
            await writePrivateFileAtomic(file, contents).catch(() => {
              recovered = false;
            });
          else
            await rm(file, { force: true }).catch(() => {
              recovered = false;
            });
        }
        if (backups.get("active.json") && wasRunning)
          await this.autostart.start().catch(() => {
            recovered = false;
          });
      }
      await this.stage(
        "failed",
        port,
        ids,
        recovered
          ? "安装失败，请检查网络、Python 下载源和本地端口；原有代理配置已保留。"
          : "安装失败，恢复旧服务时发生错误。请检查独立目录和代理运行状态。",
      );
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
    throw new Error("代理健康检查失败");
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
    service = new ModelGatewayService();
    services.set(key, service);
  }
  return service;
}
