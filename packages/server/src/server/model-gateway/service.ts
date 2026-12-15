import os from "node:os";
import path from "node:path";
import { readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import type { ModelGatewayAction, ModelGatewayStatus } from "@getpaseo/protocol/model-gateway";
import { ModelGatewayActionSchema } from "@getpaseo/protocol/model-gateway";
import { writePrivateFileAtomic } from "../private-files.js";
import { acquireLock } from "../process-management/lock.js";
import { gatewayDirectory } from "./paths.js";
import { installGatewayPython, installLiteLLM, writeGatewayConfiguration } from "./installer.js";
import { GatewayAutostart } from "./autostart.js";
import { writeGatewayProfile } from "./profile.js";

function supportsLocalGateway(): boolean {
  return process.platform === "darwin" || process.platform === "linux";
}

async function portAvailable(port: number) {
  await new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once("error", () => reject(new Error(`本地端口 ${port} 已被占用。`)));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve()));
  });
}
export class ModelGatewayService {
  readonly directory: string;
  readonly autostart: GatewayAutostart;
  private installing = false;
  constructor(
    private readonly options: {
      providers(): Record<string, ArkConnection>;
      userHome?: string;
      directory?: string;
    },
  ) {
    const home = options.userHome ?? os.homedir();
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
    const active =
      previous?.stage === "failed"
        ? await readFile(path.join(this.directory, "active.json"), "utf8")
            .then((text) => JSON.parse(text) as { port: number; providerIds: string[] })
            .catch(() => undefined)
        : undefined;
    return {
      stage: previous?.stage ?? "absent",
      port: active?.port ?? previous?.port,
      providerIds: active?.providerIds ?? previous?.providerIds ?? [],
      directory: this.directory,
      supported: supportsLocalGateway(),
      running: supportsLocalGateway() && (await this.autostart.running()),
      ...(previous?.error ? { error: previous.error } : {}),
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
  async manage(input: ModelGatewayAction): Promise<ModelGatewayStatus> {
    const action = ModelGatewayActionSchema.parse(input);
    if (action.type === "status") return this.status();
    if (action.type === "profile") return this.manageProfile(action);
    if (!supportsLocalGateway())
      throw new Error("本机自动安装当前支持 macOS 与 Linux；其他主机请使用外部模型代理。");
    if (action.type === "install") return this.beginInstall(action);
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
  private async manageProfile(action: Extract<ModelGatewayAction, { type: "profile" }>) {
    const provider = this.options.providers()[action.providerId];
    if (!provider) throw new Error("提供方已删除，请刷新。");
    const requested = action.agents ?? (action.agent ? [action.agent] : []);
    if (requested.length === 0) throw new Error("请选择至少一个 Agent。");
    const agents = [...new Set(requested)];
    const home = this.options.userHome ?? os.homedir();
    const profilePaths: string[] = [];
    for (const agent of agents) {
      profilePaths.push(
        await writeGatewayProfile(
          provider,
          agent,
          this.directory,
          home,
          action.makeDefault === true && agent === "claude",
        ),
      );
    }
    return {
      ...(await this.status()),
      profilePath: profilePaths[0],
      profilePaths,
    };
  }
  private async beginInstall(action: Extract<ModelGatewayAction, { type: "install" }>) {
    if (this.installing) return this.status();
    const ids = [...new Set(action.providerIds)];
    const providers = ids.map((id) => {
      const provider = this.options.providers()[id];
      if (!provider) throw new Error("所选提供方已删除，请刷新。");
      return structuredClone(provider);
    });
    this.installing = true;
    let release: (() => Promise<void>) | undefined;
    try {
      release = await acquireLock(path.join(this.directory, ".install-lock"), 1000);
      const running = await this.autostart.running();
      const previous = await this.status();
      if (!running || previous.port !== action.port) await portAvailable(action.port);
      await this.stage("python", action.port, ids);
    } catch (error) {
      this.installing = false;
      await release?.();
      throw error;
    }
    void this.install(action.port, providers, release)
      .catch(() => {})
      .finally(() => {
        this.installing = false;
      });
    return this.status();
  }
  private async install(port: number, providers: ArkConnection[], release: () => Promise<void>) {
    const ids = providers.map((p) => p.id);
    const backups = new Map<string, string | undefined>();
    let replaced = false;
    let wasRunning = false;
    try {
      wasRunning = await this.autostart.running();
      for (const name of ["config.yaml", "credentials.json", "runner.py", "active.json"]) {
        backups.set(
          name,
          await readFile(path.join(this.directory, name), "utf8").catch(() => undefined),
        );
      }
      backups.set(
        "launch-agent",
        await readFile(this.autostart.unitFile, "utf8").catch(() => undefined),
      );
      const runtime = await installGatewayPython(this.directory);
      await this.stage("litellm", port, ids);
      await installLiteLLM(runtime);
      await this.stage("configuration", port, ids);
      // Credentials/configuration are snapshotted separately from Paseo.
      await this.autostart.stop();
      replaced = true;
      await writeGatewayConfiguration(this.directory, port, providers);
      await this.stage("autostart", port, ids);
      await this.autostart.register();
      await this.autostart.start();
      await this.waitHealthy();
      await this.stage("ready", port, ids);
    } catch {
      let recovered = true;
      if (replaced) {
        await this.autostart.stop().catch(() => {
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
  updateProviders(providers: () => Record<string, ArkConnection>) {
    this.options.providers = providers;
  }
}
const services = new Map<string, ModelGatewayService>();
export function getModelGatewayService(
  key: string,
  providers: () => Record<string, ArkConnection>,
) {
  let service = services.get(key);
  if (!service) {
    service = new ModelGatewayService({ providers });
    services.set(key, service);
  } else service.updateProviders(providers);
  return service;
}
