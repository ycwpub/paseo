import { promises as fs } from "node:fs";
import { join, isAbsolute, basename } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import type { ProcessConfig } from "@getpaseo/protocol/process-management";
import { ServiceStore, type Identity } from "./store.js";
import { identity, listeners, matches } from "./system.js";

export function canonicalizeFerry(config: ProcessConfig): ProcessConfig {
  if (config.kind !== "ferry") return config;
  if (config.port === 8790 && (config.autoStart || config.autoRestart))
    throw new Error("历史共享 Ferry 仅支持手动启停，请关闭登录自启和自动恢复");
  if (config.autoRestart)
    throw new Error("Bounded native Ferry automatic restart is unsupported; disable this setting");
  const match = /^(?:"([^"]+)"|'([^']+)'|([^\s;'"`$|&<>]+))(?:\s+start(?:\s+--port\s+\d+)?)?$/.exec(
    config.command.trim(),
  );
  const executable = config.executable ?? match?.[1] ?? match?.[2] ?? match?.[3];
  if (!executable)
    throw new Error("Ferry command must be an executable followed by start --port <port>");
  return {
    ...config,
    executable,
    args: ["start", "--port", String(config.port)],
    command: `${executable.includes(" ") ? JSON.stringify(executable) : executable} start --port ${config.port}`,
    stopCommand: undefined,
    statusCommand: undefined,
    healthUrl: `http://127.0.0.1:${config.port}/v1/models`,
  };
}
export function ferryEnvironment(home: string, id: string): NodeJS.ProcessEnv {
  const directory = join(new ServiceStore(home).directory(id), "ferry-home");
  return { FERRY_HOME: directory, HOME: join(directory, "user-home"), FERRY_LOG_STDERR: "1" };
}
export async function prepareFerry(home: string, id: string): Promise<NodeJS.ProcessEnv> {
  const env = ferryEnvironment(home, id);
  await fs.mkdir(env.HOME!, { recursive: true, mode: 0o700 });
  const expected = await fs.realpath(new ServiceStore(home).directory(id));
  if (
    (await fs.realpath(env.FERRY_HOME!)) !== join(expected, "ferry-home") ||
    (await fs.realpath(env.HOME!)) !== join(expected, "ferry-home", "user-home")
  )
    throw new Error("Ferry home must not point outside the private service directory");
  // Independent settings prevent Ferry's updater from becoming a second restart executor.
  await fs.writeFile(
    join(env.FERRY_HOME!, "settings.json"),
    JSON.stringify({ autoUpdate: false }),
    { mode: 0o600 },
  );
  return env;
}
const FerryRuntimeSchema = z.object({
  pid: z.number().int().positive(),
  port: z.number().int(),
  token: z.string(),
  startedAt: z.string(),
});
export async function inspectFerry(
  home: string,
  config: ProcessConfig & { id: string },
): Promise<Identity | null> {
  const env = ferryEnvironment(home, config.id);
  let data;
  try {
    data = FerryRuntimeSchema.parse(
      JSON.parse(await fs.readFile(join(env.FERRY_HOME!, "runtime.json"), "utf8")),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (data.port !== config.port || data.port === 8790)
    throw new Error("Ferry runtime port does not match the isolated service");
  const current = await identity(data.pid);
  if (!current) return null;
  if (
    !/\b__daemon\b/.test(current.commandLine) ||
    !current.commandLine.includes(`--port ${config.port}`)
  )
    throw new Error("Ferry daemon command identity does not match");
  const ports = await listeners(config.port);
  if (!ports.length) return null;
  if (!ports.every((pid) => pid === data.pid))
    throw new Error("Ferry port belongs to an unrelated process");
  const response = await fetch(`http://127.0.0.1:${config.port}/_ferry/status`, {
    headers: { "x-ferry-token": data.token },
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error("Private Ferry control identity could not be verified");
  const status = z
    .object({ pid: z.number(), port: z.number(), started_at: z.string() })
    .parse(await response.json());
  if (
    status.pid !== data.pid ||
    status.port !== config.port ||
    status.started_at !== data.startedAt
  )
    throw new Error("Private Ferry runtime and control identities differ");
  return current;
}
export function assertFerryControl(config: ProcessConfig) {
  if (!config.executable || !isAbsolute(config.cwd))
    throw new Error("Ferry configuration is incomplete");
}
export async function matchesFerryCommand(
  config: ProcessConfig,
  candidate: Identity,
): Promise<boolean> {
  if (!config.executable) return false;
  const path = isAbsolute(config.executable)
    ? config.executable
    : (
        await promisify(execFile)("which", [config.executable], { cwd: config.cwd, timeout: 5000 })
      ).stdout.trim();
  const executable = await fs.realpath(path);
  const commands = new Set(
    [path, executable].map((value) => `${value} __daemon --port ${config.port}`),
  );
  if (commands.has(candidate.commandLine)) return true;
  // Node-based Ferry entrypoints are launched through their real script path.
  const separator = candidate.commandLine.indexOf(" ");
  const interpreter = candidate.commandLine.slice(0, separator);
  return (
    /^node(?:js)?$/.test(basename(interpreter)) &&
    commands.has(candidate.commandLine.slice(separator + 1))
  );
}
export async function shutdownFerry(
  home: string,
  config: ProcessConfig & { id: string },
  expected: Identity,
): Promise<void> {
  assertFerryControl(config);
  const current = await inspectFerry(home, config);
  if (
    !current ||
    current.pid !== expected.pid ||
    current.startedAt !== expected.startedAt ||
    current.commandLine !== expected.commandLine ||
    !(await matches(expected))
  )
    throw new Error("Private Ferry identity is not verified; refusing native shutdown");
  const data = FerryRuntimeSchema.parse(
    JSON.parse(
      await fs.readFile(
        join(ferryEnvironment(home, config.id).FERRY_HOME!, "runtime.json"),
        "utf8",
      ),
    ),
  );
  const response = await fetch(`http://127.0.0.1:${config.port}/_ferry/shutdown`, {
    method: "POST",
    headers: { "x-ferry-token": data.token },
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error("Verified native Ferry shutdown was refused");
  await response.body?.cancel();
}
