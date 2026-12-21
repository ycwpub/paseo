import { randomUUID } from "node:crypto";
import { gatewayProcessAction, gatewayProcessSnapshot } from "../model-gateway/process.js";
import { aggregatorProcessAction, aggregatorProcessSnapshot } from "../model-aggregator/process.js";
import { SystemProcesses } from "./system-processes.js";
import { isAbsolute, join } from "node:path";
import { promises as fs } from "node:fs";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import {
  ProcessManagementActionSchema,
  type ProcessManagementAction,
  type ProcessManagementResult,
  type ProcessSnapshot,
  type ProcessConfig,
} from "@getpaseo/protocol/process-management";
import { ServiceStore } from "./store.js";
import { belongsTo, health, identity, listeners, matches } from "./system.js";
import { acquireLock } from "./lock.js";
import { LaunchdAdapter, workerArguments, workerWorkingDirectory } from "./launchd.js";
import {
  assertFerryControl,
  canonicalizeFerry,
  inspectFerry,
  matchesFerryCommand,
} from "./ferry.js";
import { writeJsonFileAtomic } from "../atomic-file.js";

function snapshotPortStatus(
  ports: readonly number[],
  owned: boolean,
): ProcessSnapshot["portStatus"] {
  if (ports.length === 0) return "free";
  return owned ? "listening" : "occupied";
}

function snapshotStatus(
  owned: boolean,
  healthStatus: ProcessSnapshot["healthStatus"],
  alive: boolean,
  ports: readonly number[],
  runtimeStatus: ProcessSnapshot["status"],
): ProcessSnapshot["status"] {
  if (owned && healthStatus !== "unhealthy") return "running";
  if (!alive && ports.length) return "external";
  return runtimeStatus === "running" ? "failed" : runtimeStatus;
}

function restoreProjectedConfig(
  config: ProcessConfig,
  previous: ProcessConfig | null,
  projection: ProcessConfig | null,
): ProcessConfig {
  const restored = { ...config };
  for (const field of [
    "name",
    "cwd",
    "command",
    "executable",
    "args",
    "healthUrl",
    "stopCommand",
    "statusCommand",
  ] as const) {
    const value = config[field];
    // A projection is an unchanged field, not a replacement credential.
    if (previous && projection && isDeepStrictEqual(value, projection[field])) {
      Object.assign(restored, { [field]: previous[field] });
      continue;
    }
    const values = typeof value === "string" ? [value] : (value ?? []);
    if (values.some((item) => item.includes("[REDACTED]")))
      throw new Error(`Cannot save changed redacted field '${field}'; provide its complete value`);
  }
  return restored;
}

export class ProcessManagementService {
  private readonly systemProcesses: SystemProcesses;
  readonly store: ServiceStore;
  constructor(
    readonly home: string,
    readonly userHome: string = home,
  ) {
    this.systemProcesses = new SystemProcesses({ home, userHome: this.userHome });
    this.store = new ServiceStore(home);
  }
  async snapshot(id: string): Promise<ProcessSnapshot> {
    const config = await this.store.config(id);
    const runtime = await this.store.runtime(id);
    const publicConfig = await this.store.publicConfig(id);
    try {
      if (config.kind === "ferry" && !(await matches(runtime.identity))) {
        runtime.identity = await inspectFerry(this.home, config);
        if (runtime.identity) runtime.status = "running";
      }
      const alive = await matches(runtime.identity);
      const ports = await listeners(config.port);
      const owned = Boolean(
        alive &&
        runtime.identity &&
        ports.length > 0 &&
        (await Promise.all(ports.map((pid) => belongsTo(pid, runtime.identity!)))).every(Boolean),
      );
      const portStatus = snapshotPortStatus(ports, owned);
      const healthStatus = owned ? await health(config.healthUrl) : "unchecked";
      const status = snapshotStatus(owned, healthStatus, alive, ports, runtime.status);
      const observed = !alive && ports.length === 1 ? await identity(ports[0]) : null;
      return {
        id,
        config: publicConfig,
        status,
        pid: alive ? runtime.identity!.pid : (observed?.pid ?? null),
        startedAt: alive ? runtime.identity!.startedAt : (observed?.startedAt ?? null),
        checkedAt: new Date().toISOString(),
        portStatus,
        healthStatus,
        restartCount: runtime.restartCount,
        error: runtime.error ? await this.store.redactForService(id, runtime.error) : null,
      };
    } catch (error) {
      return {
        id,
        config: publicConfig,
        status: "unknown",
        pid: null,
        startedAt: null,
        checkedAt: new Date().toISOString(),
        portStatus: "unknown",
        healthStatus: "unknown",
        restartCount: runtime.restartCount,
        error: await this.store.redactForService(
          id,
          error instanceof Error ? error.message : String(error),
        ),
      };
    }
  }
  async manage(input: ProcessManagementAction): Promise<ProcessManagementResult> {
    const action = ProcessManagementActionSchema.parse(input);
    const gatewayResult = await gatewayProcessAction(this.userHome, action);
    if (gatewayResult) {
      const result = await this.manage({ type: "list" });
      return { ...result, ...gatewayResult };
    }
    const aggregatorResult = await aggregatorProcessAction(this.userHome, action);
    if (aggregatorResult) {
      const result = await this.manage({ type: "list" });
      return { ...result, ...aggregatorResult };
    }
    if (action.type === "system-list" || action.type === "system-kill") {
      return {
        processes: [],
        system: await this.systemProcesses.manage(action),
        capabilities: {
          autoStart: process.platform === "darwin",
          platform: process.platform,
          systemProcesses: true,
        },
      };
    }
    if (action.type === "system-disk-scan") {
      return {
        processes: [],
        diskScan: await this.systemProcesses.scanDiskCleanup(action.refresh === true),
        capabilities: {
          autoStart: process.platform === "darwin",
          platform: process.platform,
          systemProcesses: true,
        },
      };
    }
    if (action.type !== "list" && action.type !== "logs") {
      const id = action.type === "save" ? (action.config.id ?? randomUUID()) : action.id;
      const release = await acquireLock(join(this.store.root, ".locks", id), 360000);
      try {
        await this.mutate(
          action.type === "save" ? { ...action, config: { ...action.config, id } } : action,
        );
      } finally {
        await release();
      }
    }
    const processes = await Promise.all(
      (await this.store.listIds()).map((id) => this.snapshot(id)),
    );
    processes.push(...(await gatewayProcessSnapshot(this.userHome)));
    processes.push(...(await aggregatorProcessSnapshot(this.userHome)));
    const result: ProcessManagementResult = {
      processes,
      capabilities: {
        systemProcesses: process.platform === "darwin" || process.platform === "linux",
        platform: process.platform,
        autoStart: process.platform === "darwin",
        ferry: {
          autoStart: process.platform === "darwin",
          autoRestart: false,
          recoveryPolicy: "支持原生登录自启；当前不支持异常自动恢复，可在失败后手动重启。",
        },
      },
    };
    if (action.type === "logs") {
      await this.store.config(action.id);
      const page = await this.store.eventsPage(action.id, {
        cursor: action.eventCursor,
        limit: action.eventLimit,
        since: action.since,
        type: action.eventType,
      });
      return {
        ...result,
        ...(await this.store.logs(
          action.id,
          action.cursor,
          action.limit,
          action.stream,
          action.since,
        )),
        events: page.events,
        eventCursor: page.cursor,
      };
    }
    return result;
  }
  private async mutate(
    action: Exclude<
      ProcessManagementAction,
      { type: "list" | "logs" | "system-list" | "system-kill" | "system-disk-scan" }
    >,
  ): Promise<void> {
    if (action.type === "save") {
      await this.saveConfiguration(action.config);
      return;
    }
    const config = await this.store.config(action.id);
    if (action.type === "remove") {
      const runtime = await this.store.runtime(action.id);
      if (
        (await matches(runtime.identity)) ||
        (await matches(runtime.worker)) ||
        (config.kind === "ferry" && (await inspectFerry(this.home, config)))
      )
        await this.requestState(action.id, "stopped", config.stopTimeoutMs + 10000);
      await new LaunchdAdapter(this.home).remove(action.id);
      await fs.rm(this.store.directory(action.id), { recursive: true });
      return;
    }
    const adoption = await this.externalIdentity(config, action.type === "takeover");
    if (action.type === "takeover" && !adoption)
      throw new Error("接管需要一个已核验的外部监听进程");
    if (action.type === "restart")
      await this.requestState(action.id, "stopped", config.stopTimeoutMs + 10000, adoption);
    if (config.kind === "ferry" && action.type !== "stop") assertFerryControl(config);
    await this.requestState(
      action.id,
      action.type === "stop" ? "stopped" : "running",
      config.startupTimeoutMs + config.stopTimeoutMs + 10000,
      action.type === "restart" ? undefined : adoption,
    );
  }
  private async externalIdentity(config: ProcessConfig & { id: string }, force = false) {
    const runtime = await this.store.runtime(config.id);
    if (!force && (await matches(runtime.identity))) return undefined;
    if (config.kind === "ferry" && (await inspectFerry(this.home, config))) return undefined;
    const ports = await listeners(config.port);
    if (!ports.length) return undefined;
    if (ports.length !== 1) throw new Error("端口存在多个监听进程，无法确定控制目标");
    const candidate = await identity(ports[0]);
    const binding = config.executable
      ? [config.executable, ...(config.args ?? [])].join(" ")
      : config.command;
    if (
      !candidate ||
      !(
        candidate.commandLine === binding ||
        (config.kind === "ferry" && (await matchesFerryCommand(config, candidate)))
      )
    )
      throw new Error(
        "External listener does not match configured command; 外部进程与启动配置不匹配",
      );
    const row = (await this.systemProcesses.list()).processes.find(
      (item) => item.pid === candidate.pid,
    );
    if (!row?.canKill) throw new Error(row?.protectedReason ?? "无法核验外部进程所属用户");
    if (!(await matches(candidate))) throw new Error("外部进程身份已变化，请刷新后重试");
    return candidate;
  }
  private async saveConfiguration(input: ProcessConfig): Promise<void> {
    const id = input.id ?? randomUUID();
    const runtime = await this.store.runtime(id);
    if ((await matches(runtime.identity)) || (await matches(runtime.worker)))
      throw new Error("Stop the service before editing configuration");
    const previous = await this.store.config(id).catch(() => null);
    if (previous?.kind === "ferry" && (await inspectFerry(this.home, previous)))
      throw new Error("Stop the native Ferry service before editing configuration");
    const restored = restoreProjectedConfig(
      input,
      previous,
      previous ? await this.store.publicConfig(id) : null,
    );
    if (!isAbsolute(restored.cwd)) throw new Error("Working directory must be absolute");
    const config = { ...canonicalizeFerry(restored), id };
    await new LaunchdAdapter(this.home).configure(config);
    await this.store.saveConfig(config);
    await this.store.event(id, "saved", "Service configuration saved");
  }
  private async requestState(
    id: string,
    desired: "running" | "stopped",
    timeout = 30000,
    adoption?: import("./store.js").Identity,
  ) {
    const revision = randomUUID();
    if (adoption)
      await writeJsonFileAtomic(
        join(this.store.directory(id), "takeover.json"),
        { revision, identity: adoption },
        undefined,
        0o600,
      );
    await this.store.saveControl(id, { desired, revision, resetBudget: desired === "running" });
    await this.store.event(
      id,
      `${desired === "running" ? "start" : "stop"}-requested`,
      `Desired state: ${desired}`,
    );
    let runtime = await this.store.runtime(id);
    if (!(await matches(runtime.worker))) {
      const args = workerArguments(this.home, id);
      const child = spawn(process.execPath, args, {
        detached: true,
        stdio: "ignore",
        cwd: workerWorkingDirectory(this.home),
      });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      child.unref();
    }
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      runtime = await this.store.runtime(id);
      if (runtime.appliedRevision === revision) {
        if (
          runtime.status === desired &&
          (desired === "running" ? await matches(runtime.identity) : runtime.worker === null)
        )
          return;
        if (
          runtime.status === "failed" ||
          runtime.status === "paused" ||
          runtime.status === "restarting"
        )
          throw new Error(runtime.error ?? "进程控制失败");
      }
      await sleep(100);
    }
    throw new Error("Process operation timed out; inspect service status and events");
  }
}
