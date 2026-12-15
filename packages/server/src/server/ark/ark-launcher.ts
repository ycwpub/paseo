import { spawn } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ArkAgentSchema,
  ArkConnectionIdSchema,
  type ArkAgent,
  type ArkConnection,
} from "@getpaseo/protocol/ark-models";
import { findExecutable } from "../../executable-resolution/executable-resolution.js";
import { loadPersistedConfigAsync } from "../persisted-config.js";
import { writePrivateFileAtomic } from "../private-files.js";
import { createExternalCommandProcessEnv } from "../paseo-env.js";
import { resolveArkCredential } from "./ark-credentials.js";
import { buildArkNativeLaunch } from "./ark-native-config.js";
import { startArkProxy } from "./ark-proxy.js";
import { acquireArkManagedTransport, ARK_PROJECT_ENV } from "./ark-managed-transport.js";
import {
  ARK_SELECTED_MODEL_ENV,
  extractArkModelArguments,
  resolveArkLaunchModel,
} from "./ark-model-resolver.js";
import { ArkRuntimeLedger } from "./ark-runtime-ledger.js";

export async function runArkLauncher(argv: string[]): Promise<number> {
  const separator = argv.indexOf("--"),
    options = argv.slice(0, separator === -1 ? argv.length : separator),
    passthrough = separator === -1 ? [] : argv.slice(separator + 1);
  const read = (name: string) => {
    const index = options.indexOf(name);
    if (index >= 0 && (!options[index + 1] || options[index + 1]!.startsWith("--")))
      throw new Error(`Missing ${name} value`);
    return index >= 0 ? options[index + 1] : undefined;
  };
  const home = read("--paseo-home");
  if (!home) throw new Error("Missing Paseo home");
  const id = ArkConnectionIdSchema.parse(read("--connection")),
    agent = ArkAgentSchema.parse(read("--agent"));
  if (passthrough.length === 1 && ["--version", "-V", "-v"].includes(passthrough[0]!))
    return runChild(await requireNativeBinary(agent), passthrough, process.env);
  const modelArgs = extractArkModelArguments(passthrough);
  const selected = read("--model");
  if (selected !== undefined) modelArgs.modelIds.push(selected);
  const proxy = await resolveArkLauncherTransport(home, id, agent, modelArgs.modelIds);
  const connection = proxy.connection;
  let runtimeHome: string | undefined;
  let registration: string | undefined;
  const ledger = new ArkRuntimeLedger(home);
  try {
    const binary = await requireNativeBinary(agent);
    const directory = await prepareArkRuntimeDirectory(home);
    runtimeHome = await mkdtemp(path.join(directory, `${id}-${agent}-`));
    const launch = buildArkNativeLaunch(connection, agent, { ...proxy, home: runtimeHome, binary });
    if (!Object.keys(launch.files).length)
      launch.files[path.join(runtimeHome, "launch.json")] = JSON.stringify({
        args: launch.args,
        env: launch.env,
      });
    for (const [file, contents] of Object.entries(launch.files))
      await writePrivateFileAtomic(file, contents);
    const env = assembleArkLaunchEnvironment(connection, agent, launch.env);
    registration = await ledger.register({
      connectionId: connection.id,
      modelIds: [proxy.modelId],
      agent,
      state: "active",
      files: Object.keys(launch.files),
    });
    // SDK JS runtimes prepend their own cli.js; this launcher already selects the native CLI.
    const forwarded =
      agent === "claude" && modelArgs.args[0]?.endsWith(".js")
        ? modelArgs.args.slice(1)
        : modelArgs.args;
    try {
      return await runChild(launch.command, [...launch.args, ...forwarded], env, async (pid) => {
        if (pid) await ledger.setActivity(registration!, { state: "active", pid });
      });
    } finally {
      await ledger.setActivity(registration, { state: "inactive" });
    }
  } finally {
    try {
      await proxy.close();
    } finally {
      if (runtimeHome) await rm(runtimeHome, { recursive: true, force: true });
      if (registration) await rm(registration, { force: true });
    }
  }
}
async function requireNativeBinary(agent: ArkAgent) {
  const binary = await findExecutable(agent);
  if (!binary) throw new Error(`Agent CLI ${agent} is not installed`);
  return binary;
}
async function prepareArkRuntimeDirectory(home: string) {
  home = path.resolve(home);
  if (!(await lstat(home)).isDirectory()) throw new Error("Unsafe Ark runtime home");
  const directories = [path.join(home, "ark"), path.join(home, "ark", "runtime")];
  for (const directory of directories) {
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await lstat(directory)).isDirectory()) throw new Error("Unsafe Ark runtime directory");
    await chmod(directory, 0o700);
  }
  return directories[1]!;
}
async function resolveArkLauncherTransport(
  home: string,
  id: string,
  agent: ArkAgent,
  modelIds: string[],
) {
  const hasManagedTransport = Object.values(ARK_PROJECT_ENV).some(
    (key) => process.env[key] !== undefined,
  );
  if (hasManagedTransport) return acquireArkManagedTransport(process.env, id, agent, modelIds);
  if (process.env.PASEO_PROJECT_NETWORK_ISOLATION === "1")
    throw new Error("Managed Ark Project transport was not prepared");
  const config = await loadPersistedConfigAsync(home);
  const connections = config.daemon?.arkConnections ?? {};
  const selection = resolveArkLaunchModel({
    connections,
    connectionId: id,
    agent,
    modelIds,
    canonicalModelId: process.env[ARK_SELECTED_MODEL_ENV],
  });
  const { connection, modelId } = selection;
  const credential = await resolveArkCredential(connection.api_key);
  if (!credential.value)
    throw new Error(`API Key environment variable ${connection.api_key}: ${credential.status}`);
  const proxy = await startArkProxy({
    baseUrl: connection.base_url,
    wireApi: connection.wire_api,
    endpoint: connection.endpoint,
    apiKey: credential.value,
  });
  return { ...proxy, connection, modelId };
}
function assembleArkLaunchEnvironment(
  connection: ArkConnection,
  agent: ArkAgent,
  nativeEnv: NodeJS.ProcessEnv,
) {
  const env = { ...process.env };
  const overrides = { ...nativeEnv };
  delete env[connection.api_key];
  delete env[ARK_SELECTED_MODEL_ENV];
  for (const key of Object.values(ARK_PROJECT_ENV)) delete env[key];
  if (agent === "opencode" && env.OPENCODE_CONFIG_CONTENT !== undefined) {
    const inherited = parseInheritedOpenCodeConfig(env.OPENCODE_CONFIG_CONTENT);
    const ark = JSON.parse(overrides.OPENCODE_CONFIG_CONTENT!);
    overrides.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      ...inherited,
      ...ark,
      provider: { ...inherited.provider, ...ark.provider },
    });
  }
  return Object.assign(env, overrides);
}
function parseInheritedOpenCodeConfig(content: string): Record<string, unknown> & {
  provider?: Record<string, unknown>;
} {
  try {
    const value = JSON.parse(content);
    const object = (entry: unknown) =>
      entry !== null && typeof entry === "object" && !Array.isArray(entry);
    if (!object(value) || (value.provider !== undefined && !object(value.provider)))
      throw new Error();
    return value;
  } catch {
    // Do not echo malformed config: it can contain bridge or provider credentials.
    throw new Error(
      "Invalid inherited OPENCODE_CONFIG_CONTENT: expected a JSON object with an object provider field",
    );
  }
}
async function runChild(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  onSpawn?: (pid?: number) => Promise<void>,
): Promise<number> {
  const child = spawn(command, args, {
    env: createExternalCommandProcessEnv(command, env),
    stdio: "inherit",
  });
  let timer: NodeJS.Timeout | undefined;
  const forward = (signal: NodeJS.Signals) => {
    child.kill(signal);
    timer ??= setTimeout(() => child.kill("SIGKILL"), 7000);
    timer.unref();
  };
  const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  const listeners = signals.map((signal) => {
    const listener = () => forward(signal);
    process.on(signal, listener);
    return listener;
  });
  const exited = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });
  const started = Promise.resolve().then(() => onSpawn?.(child.pid));
  void started.catch(() => forward("SIGTERM"));
  try {
    // A failed PID update must terminate and reap the child before ownership becomes inactive.
    const [exit, activity] = await Promise.allSettled([exited, started]);
    if (activity.status === "rejected") throw activity.reason;
    if (exit.status === "rejected") throw exit.reason;
    return exit.value;
  } finally {
    if (timer) clearTimeout(timer);
    signals.forEach((signal, index) => process.off(signal, listeners[index]!));
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void runArkLauncher(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
      return code;
    },
    (error) => {
      process.stderr.write(
        `Paseo Ark: ${error instanceof Error ? error.message : "launch failed"}\n`,
      );
      process.exitCode = 1;
    },
  );
}
