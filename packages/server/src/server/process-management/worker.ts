import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import { promises as fs } from "node:fs";
import { z } from "zod";
import type { ProcessConfig } from "@getpaseo/protocol/process-management";
import { acquireLock } from "./lock.js";
import { ServiceStore, type Runtime, IdentitySchema, type Identity } from "./store.js";
import { belongsTo, health, identity, listeners, matches } from "./system.js";
import {
  assertFerryControl,
  inspectFerry,
  prepareFerry,
  shutdownFerry,
  matchesFerryCommand,
} from "./ferry.js";
import { NativeFerryLaunchd } from "./launchd.js";
import { DurableLogTransport } from "./transport.js";
import { writeJsonFileAtomic } from "../atomic-file.js";

const exec = promisify(execFile);
export async function statusIdentity(config: ProcessConfig): Promise<Identity | null> {
  if (!config.statusCommand) return null;
  const { stdout } = await exec("/bin/sh", ["-c", config.statusCommand], {
    cwd: config.cwd,
    env: resolveEnvironment(config),
    timeout: 5000,
    maxBuffer: 65536,
  });
  const text = stdout.trim();
  const pid = /^\d+$/.test(text)
    ? Number(text)
    : z.object({ pid: z.number().int().positive() }).parse(JSON.parse(text)).pid;
  if (!Number.isSafeInteger(pid) || pid < 1)
    throw new Error("Status command must return a PID or JSON {pid}");
  const candidate = await identity(pid);
  const ports = await listeners(config.port);
  if (!candidate || ports.length !== 1 || !(await belongsTo(ports[0], candidate))) return null;
  return candidate;
}
export function resolveEnvironment(config: ProcessConfig): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const [key, reference] of Object.entries(config.env ?? {})) {
    if (process.env[reference] === undefined)
      throw new Error(`Environment reference ${reference} is unavailable`);
    env[key] = process.env[reference];
  }
  return env;
}
export function scheduleRestart(runtime: Runtime, now: number): boolean {
  runtime.restartTimes = runtime.restartTimes.filter((time) => time > now - 600000);
  if (runtime.restartTimes.length >= 5) {
    runtime.status = "paused";
    runtime.error = "Automatic restart paused: five restarts in ten minutes";
    return false;
  }
  runtime.nextRestartAt = now + Math.min(60000, 1000 * 2 ** runtime.restartTimes.length);
  runtime.status = "restarting";
  return true;
}
export async function groupMembers(pgid: number): Promise<Identity[]> {
  const { stdout } = await exec("ps", ["-axo", "pid=,pgid=,stat="], { timeout: 5000 });
  const pids = stdout
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([, group, state]) => Number(group) === pgid && !state?.startsWith("Z"))
    .map(([pid]) => Number(pid));
  return (await Promise.all(pids.map(identity))).filter(
    (member): member is Identity => member !== null,
  );
}
export async function stopOwned(
  config: ProcessConfig,
  runtime: Runtime,
  retained: Identity[] = [],
): Promise<void> {
  const target = runtime.identity;
  if (!target) return;
  const leaderAlive = await matches(target);
  let members: Identity[] = [target];
  if (runtime.ownedGroup) {
    const currentMembers = await groupMembers(target.pid);
    if (leaderAlive) members = currentMembers;
    else {
      const verified = (
        await Promise.all(
          retained.map(
            async (member) =>
              (await matches(member)) &&
              currentMembers.some(
                (current) =>
                  current.pid === member.pid &&
                  current.startedAt === member.startedAt &&
                  current.commandLine === member.commandLine,
              ),
          ),
        )
      ).some(Boolean);
      if (!verified) {
        if (currentMembers.length)
          throw new Error("Owned process group cannot be reverified; refusing stop");
        runtime.identity = null;
        return;
      }
      members = currentMembers;
    }
  } else if (!leaderAlive) {
    runtime.identity = null;
    return;
  }
  const ports = await listeners(config.port);
  if (
    ports.length &&
    !(
      await Promise.all(
        ports.map((pid) =>
          runtime.ownedGroup
            ? members.some((member) => member.pid === pid)
            : belongsTo(pid, target),
        ),
      )
    ).every(Boolean)
  )
    throw new Error("Port is occupied by an unrelated process; refusing stop");
  if (runtime.ownedGroup) {
    if (leaderAlive && !members.some((member) => member.pid === target.pid))
      throw new Error("Process group identity changed; refusing stop");
  }
  const alive = async () => (await Promise.all(members.map(matches))).some(Boolean);
  const signal = async (value: NodeJS.Signals) => {
    if (!(await alive())) return;
    const current = await identity(target.pid);
    if (
      current &&
      (current.startedAt !== target.startedAt || current.commandLine !== target.commandLine)
    )
      throw new Error("Process leader identity changed; refusing stop");
    try {
      process.kill(runtime.ownedGroup ? -target.pid : target.pid, value);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  };
  if (config.stopCommand)
    await exec("/bin/sh", ["-c", config.stopCommand], {
      cwd: config.cwd,
      env: resolveEnvironment(config),
      timeout: config.stopTimeoutMs,
      maxBuffer: 1024 * 1024,
    });
  else await signal("SIGTERM");
  const deadline = Date.now() + config.stopTimeoutMs;
  while (Date.now() < deadline && (await alive())) await sleep(50);
  if (await alive()) {
    await signal("SIGKILL");
    await sleep(100);
  }
  if (await alive()) throw new Error("Service did not stop within its deadline");
  runtime.identity = null;
  runtime.ownedGroup = false;
}

interface WorkerContext {
  home: string;
  id: string;
  store: ServiceStore;
  transport: DurableLogTransport;
  runtime: Runtime;
  stop: (config: Awaited<ReturnType<ServiceStore["config"]>>, runtime: Runtime) => Promise<void>;
  log: (stream: "stdout" | "stderr", text: string) => void;
  captureGroup: () => Promise<void>;
}

async function adoptService(
  context: WorkerContext,
  config: Awaited<ReturnType<ServiceStore["config"]>>,
  control: Awaited<ReturnType<ServiceStore["control"]>>,
) {
  const { id, store, runtime } = context;
  if (control.revision !== runtime.appliedRevision) {
    const adoption = await fs.readFile(join(store.directory(id), "takeover.json"), "utf8").then(
      (text) =>
        z.object({ revision: z.string(), identity: IdentitySchema }).parse(JSON.parse(text)),
      (error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      },
    );
    if (adoption?.revision === control.revision) {
      const ports = await listeners(config.port);
      if (
        !(await matches(adoption.identity)) ||
        ports.length !== 1 ||
        ports[0] !== adoption.identity.pid
      )
        throw new Error("Takeover identity or port changed before adoption");
      runtime.identity = adoption.identity;
      runtime.ownedGroup = false;
      if (config.kind === "ferry") runtime.externalFerry = true;
      runtime.status = "running";
      await fs.rm(join(store.directory(id), "takeover.json"));
      await store.event(id, "takeover", "Worker adopted the explicitly verified listener");
    }
  }
}

async function applyControl(
  context: WorkerContext,
  config: Awaited<ReturnType<ServiceStore["config"]>>,
) {
  const { id, store, runtime, stop } = context;
  const control = await store.control(id);
  await adoptService(context, config, control);
  if (control.revision !== runtime.appliedRevision && control.resetBudget) {
    runtime.restartTimes = [];
    runtime.restartCount = 0;
    runtime.nextRestartAt = 0;
    runtime.healthFailures = 0;
    runtime.error = null;
    if (runtime.status === "paused" || runtime.status === "failed") runtime.status = "stopped";
    if (!(await matches(runtime.identity))) await stop(config, runtime);
  }
  runtime.appliedRevision = control.revision;
  if (control.desired === "stopped") {
    await stopService(context, config);
    return true;
  }
  return false;
}

async function stopService(
  context: WorkerContext,
  config: Awaited<ReturnType<ServiceStore["config"]>>,
) {
  const { home, id, store, runtime, stop } = context;
  runtime.status = "stopping";
  let privateFerry = false;
  if (config.kind === "ferry" && runtime.identity) {
    const checked = await inspectFerry(home, config);
    if (checked && checked.pid !== runtime.identity.pid)
      throw new Error("Ferry process identity changed; refusing stop");
    if (checked) {
      privateFerry = true;
      await shutdownFerry(home, config, runtime.identity);
      const deadline = Date.now() + config.stopTimeoutMs;
      while (Date.now() < deadline && (await matches(runtime.identity))) await sleep(50);
    }
  }
  await stop(config, runtime);
  if (privateFerry) await new NativeFerryLaunchd(home).stop(id);
  runtime.status = "stopped";
  runtime.error = null;
  runtime.nextRestartAt = 0;
  await store.saveRuntime(id, runtime);
}

async function observeService(
  context: WorkerContext,
  config: Awaited<ReturnType<ServiceStore["config"]>>,
) {
  const { id, store, runtime, stop } = context;
  const alive = await matches(runtime.identity);
  if (alive && runtime.identity) {
    const ports = await listeners(config.port);
    const owned =
      ports.length > 0 &&
      (await Promise.all(ports.map((pid) => belongsTo(pid, runtime.identity!)))).every(Boolean);
    const statusMatches =
      !config.statusCommand || (await statusIdentity(config))?.pid === runtime.identity.pid;
    const healthStatus = owned && statusMatches ? await health(config.healthUrl) : "unhealthy";
    if (healthStatus === "unhealthy") runtime.healthFailures++;
    else runtime.healthFailures = 0;
    if (owned && healthStatus !== "unhealthy") runtime.status = "running";
    if (runtime.healthFailures >= 3) {
      await store.event(
        id,
        "health-failed",
        "Three consecutive health or port ownership checks failed",
      );
      await stop(config, runtime);
      runtime.error = "Service health failed";
      runtime.status = "failed";
      if (config.autoRestart) scheduleRestart(runtime, Date.now());
    }
  } else if (runtime.identity) {
    await stop(config, runtime);
    runtime.status = "failed";
    runtime.error = "Service exited unexpectedly";
    await store.event(id, "exit", runtime.error);
    if (config.autoRestart) scheduleRestart(runtime, Date.now());
  }
}

function usesPrivateFerry(config: ProcessConfig, runtime: Runtime): boolean {
  return config.kind === "ferry" && config.port !== 8790 && !runtime.externalFerry;
}

async function launchService(
  context: WorkerContext,
  config: Awaited<ReturnType<ServiceStore["config"]>>,
) {
  const { home, id, store, transport, runtime, log } = context;
  const privateFerry = usesPrivateFerry(config, runtime);
  const env = {
    ...resolveEnvironment(config),
    ...(privateFerry ? await prepareFerry(home, id) : {}),
  };
  const native = privateFerry && process.platform === "darwin";
  if (native) await new NativeFerryLaunchd(home).start(config);
  const descriptors = native ? null : await transport.descriptors();
  const child = native
    ? null
    : spawn(
        config.executable ?? "/bin/sh",
        config.executable ? (config.args ?? []) : ["-c", config.command],
        {
          cwd: config.cwd,
          env,
          detached: true,
          stdio: ["ignore", descriptors!.stdout.fd, descriptors!.stderr.fd],
        },
      );
  await descriptors?.stdout.close();
  await descriptors?.stderr.close();
  let spawnError: Error | null = null;
  child?.on("error", (error) => {
    spawnError = error;
  });
  child?.on("exit", (code, signal) => log("stderr", `\n[exit code=${code} signal=${signal}]\n`));
  await sleep(50);
  if (spawnError) throw spawnError;
  runtime.identity = child?.pid ? await identity(child.pid) : null;
  runtime.ownedGroup = !native;
  if (runtime.identity && runtime.ownedGroup) {
    await context.captureGroup();
  }
  await store.saveRuntime(id, runtime);
  return child?.pid;
}

async function awaitReady(
  context: WorkerContext,
  config: Awaited<ReturnType<ServiceStore["config"]>>,
  childPid: number | undefined,
) {
  const { home, id, store, runtime } = context;
  const deadline = Date.now() + config.startupTimeoutMs;
  while (
    Date.now() < deadline &&
    (config.kind === "ferry" ||
      config.statusCommand ||
      (runtime.identity && (await matches(runtime.identity))))
  ) {
    if (config.kind === "ferry") {
      const ports = await listeners(config.port);
      const shared =
        (config.port === 8790 || runtime.externalFerry) && ports.length === 1
          ? await identity(ports[0])
          : null;
      const candidate =
        shared && (await matchesFerryCommand(config, shared))
          ? shared
          : await inspectFerry(home, config);
      if (candidate) {
        runtime.identity = candidate;
        runtime.ownedGroup = false;
      }
    } else if (config.statusCommand) {
      const candidate = await statusIdentity(config).catch(() => null);
      if (candidate) {
        runtime.identity = candidate;
        runtime.ownedGroup = candidate.pid === childPid;
      }
    }
    const ports = await listeners(config.port);
    if (
      runtime.identity &&
      ports.length &&
      (await Promise.all(ports.map((pid) => belongsTo(pid, runtime.identity!)))).every(Boolean) &&
      (await health(config.healthUrl)) !== "unhealthy"
    ) {
      runtime.status = "running";
      runtime.error = null;
      runtime.healthFailures = 0;
      break;
    }
    if ((await store.control(id)).desired === "stopped") break;
    await sleep(100);
  }
  return runtime.status === "running";
}

async function startService(
  context: WorkerContext,
  config: Awaited<ReturnType<ServiceStore["config"]>>,
) {
  const { id, store, transport, runtime, stop } = context;
  const restarting = runtime.status === "restarting";
  runtime.status = "starting";
  if (restarting) {
    runtime.restartTimes.push(Date.now());
    runtime.restartCount++;
    await store.event(id, "auto-restart", `Automatic restart ${runtime.restartCount}`);
  }
  if ((await listeners(config.port)).length)
    throw new Error("端口已被占用且未核验控制目标，请刷新后重试");
  if (config.kind === "ferry") assertFerryControl(config);
  const childPid = await launchService(context, config);
  const ready = await awaitReady(context, config, childPid);
  await transport.drain(false, config.kind === "ferry");
  if (!ready && (await store.control(id)).desired !== "stopped") {
    await stop(config, runtime);
    throw new Error("Service failed to become ready within startup timeout");
  }
  if (ready)
    await store.event(id, "started", "Service process identity, listener and health verified");
}

export async function runWorker(home: string, id: string): Promise<void> {
  const store = new ServiceStore(home);
  const release = await acquireLock(join(store.directory(id), "worker.lock"), 100);
  const transport = await DurableLogTransport.open(store, id);
  const groupFile = join(store.directory(id), "owned-group.json");
  let retainedGroup = await fs.readFile(groupFile, "utf8").then(
    (text) => z.array(IdentitySchema).parse(JSON.parse(text)),
    (error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const stop = async (config: Awaited<ReturnType<ServiceStore["config"]>>, runtime: Runtime) => {
    await stopOwned(config, runtime, retainedGroup);
    retainedGroup = [];
    await writeJsonFileAtomic(groupFile, retainedGroup, undefined, 0o600);
  };
  let writes = Promise.resolve();
  const log = (stream: "stdout" | "stderr", text: string) => {
    writes = writes.then(() => store.appendLog(id, stream, text));
  };
  const runtime = await store.runtime(id);
  const context: WorkerContext = {
    home,
    id,
    store,
    transport,
    runtime,
    stop,
    log,
    captureGroup: async () => {
      if (!runtime.identity) return;
      retainedGroup = await groupMembers(runtime.identity.pid);
      await writeJsonFileAtomic(groupFile, retainedGroup, undefined, 0o600);
    },
  };
  runtime.worker = await identity(process.pid);
  const lifecycle = { exiting: false };
  process.on("SIGTERM", () => {
    lifecycle.exiting = true;
  });
  process.on("SIGINT", () => {
    lifecycle.exiting = true;
  });
  try {
    while (!lifecycle.exiting) {
      const config = await store.config(id);
      if (runtime.ownedGroup && runtime.identity && (await matches(runtime.identity))) {
        await context.captureGroup();
      }
      await transport.drain(false, config.kind === "ferry");
      if (config.kind === "ferry" && !runtime.identity) {
        const candidate = await inspectFerry(home, config);
        if (candidate) {
          runtime.identity = candidate;
          runtime.ownedGroup = false;
        }
      }
      try {
        if (await applyControl(context, config)) break;
        await observeService(context, config);
        if (
          !runtime.identity &&
          runtime.status !== "paused" &&
          runtime.status !== "failed" &&
          Date.now() >= runtime.nextRestartAt
        ) {
          await startService(context, config);
        }
      } catch (error) {
        runtime.appliedRevision = (await store.control(id)).revision;
        runtime.error = await store.redactForService(
          id,
          error instanceof Error ? error.message : String(error),
        );
        runtime.status = "failed";
        await store.event(id, "failed", runtime.error);
        if (config.autoRestart && !runtime.identity) scheduleRestart(runtime, Date.now());
      }
      await writes;
      await store.saveRuntime(id, runtime);
      await sleep(500);
    }
  } finally {
    await transport.drain(
      !(await matches(runtime.identity)),
      (await store.config(id)).kind === "ferry",
      runtime.status === "stopped" && runtime.identity === null && retainedGroup.length === 0,
    );
    await writes;
    runtime.worker = null;
    await store.saveRuntime(id, runtime);
    await release();
  }
}
