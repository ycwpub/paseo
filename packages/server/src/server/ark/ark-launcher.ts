import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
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
import { ensurePrivateDirectory, writePrivateFileAtomic } from "../private-files.js";
import { resolveArkCredential } from "./ark-credentials.js";
import { buildArkNativeLaunch } from "./ark-native-config.js";
import { startArkProxy } from "./ark-proxy.js";
import { acquireArkManagedTransport, ARK_PROJECT_ENV } from "./ark-managed-transport.js";

export async function runArkLauncher(argv: string[]): Promise<number> {
  const separator = argv.indexOf("--"),
    options = argv.slice(0, separator === -1 ? argv.length : separator),
    passthrough = separator === -1 ? [] : argv.slice(separator + 1);
  const read = (name: string) => {
    const index = options.indexOf(name);
    return index >= 0 ? options[index + 1] : undefined;
  };
  const home = read("--paseo-home");
  if (!home) throw new Error("Missing Paseo home");
  const id = ArkConnectionIdSchema.parse(read("--connection")),
    agent = ArkAgentSchema.parse(read("--agent"));
  const binary = await findExecutable(agent);
  if (!binary) throw new Error(`Agent CLI ${agent} is not installed`);
  if (passthrough.length === 1 && ["--version", "-V", "-v"].includes(passthrough[0]!))
    return runChild(binary, passthrough, process.env);
  const proxy = await resolveArkLauncherTransport(home, id, agent);
  const connection = proxy.connection;
  let runtimeHome: string | undefined;
  try {
    const directory = path.join(home, "ark", "runtime");
    ensurePrivateDirectory(directory);
    runtimeHome = await mkdtemp(path.join(directory, `${id}-${agent}-`));
    const launch = buildArkNativeLaunch(connection, agent, { ...proxy, home: runtimeHome, binary });
    for (const [file, contents] of Object.entries(launch.files))
      await writePrivateFileAtomic(file, contents);
    const env = assembleArkLaunchEnvironment(connection, agent, launch.env);
    // SDK JS runtimes prepend their own cli.js; this launcher already selects the native CLI.
    const forwarded =
      agent === "claude" && passthrough[0]?.endsWith(".js") ? passthrough.slice(1) : passthrough;
    return await runChild(launch.command, [...launch.args, ...forwarded], env);
  } finally {
    await proxy.close();
    if (runtimeHome) await rm(runtimeHome, { recursive: true, force: true });
  }
}
async function resolveArkLauncherTransport(home: string, id: string, agent: ArkAgent) {
  const hasManagedTransport = Object.values(ARK_PROJECT_ENV).some(
    (key) => process.env[key] !== undefined,
  );
  if (hasManagedTransport) return acquireArkManagedTransport(process.env, id, agent);
  if (process.env.PASEO_PROJECT_NETWORK_ISOLATION === "1")
    throw new Error("Managed Ark Project transport was not prepared");
  const config = await loadPersistedConfigAsync(home);
  const connection = config.daemon?.arkConnections?.[id];
  if (!connection || !connection.agents.includes(agent))
    throw new Error("Ark agent binding was removed; reload configuration");
  const credential = await resolveArkCredential(connection.api_key);
  if (!credential.value)
    throw new Error(`API Key environment variable ${connection.api_key}: ${credential.status}`);
  const proxy = await startArkProxy({
    baseUrl: connection.base_url,
    wireApi: connection.wire_api,
    endpoint: connection.endpoint,
    apiKey: credential.value,
  });
  return { ...proxy, connection };
}
function assembleArkLaunchEnvironment(
  connection: ArkConnection,
  agent: ArkAgent,
  nativeEnv: NodeJS.ProcessEnv,
) {
  const env = { ...process.env };
  const overrides = { ...nativeEnv };
  delete env[connection.api_key];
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
async function runChild(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: "inherit" });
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
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signals.forEach((signal, index) => process.off(signal, listeners[index]!));
    };
    child.once("error", (error) => {
      cleanup();
      reject(error);
    });
    child.once("exit", (code, signal) => {
      cleanup();
      resolve(code ?? (signal ? 128 : 1));
    });
  });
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
