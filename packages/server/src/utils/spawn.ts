import type { ChildProcess } from "node:child_process";
import {
  spawnProcess as spawnCli,
  execCommand as execCli,
  type SpawnProcessOptions as CliSpawnOptions,
} from "@getpaseo/plugin/server";

import {
  createExternalCommandProcessEnv,
  stripAppImageRuntimeEnv,
  stripLinuxDesktopRuntimeEnv,
  type ProcessEnvRecord,
} from "../server/paseo-env.js";
import { resolveProjectNetworkProcess } from "./project-network-process.js";
import { isArkLauncherCommand } from "../server/ark/ark-launch-command.js";

export { stripAppImageRuntimeEnv, stripLinuxDesktopRuntimeEnv };

interface ExternalEnvOptions {
  baseEnv?: ProcessEnvRecord;
  envMode?: "external" | "internal";
  env?: ProcessEnvRecord;
  envOverlay?: ProcessEnvRecord;
}

export type SpawnProcessOptions = Omit<CliSpawnOptions, "env"> & ExternalEnvOptions;

interface ExecCommandOptions extends ExternalEnvOptions {
  cwd?: string;
  encoding?: BufferEncoding;
  killSignal?: NodeJS.Signals;
  timeout?: number;
  maxBuffer?: number;
  shell?: boolean | string;
  signal?: AbortSignal;
}

interface ExecCommandResult {
  stdout: string;
  stderr: string;
}

export function spawnProcess(
  command: string,
  args: string[],
  options?: SpawnProcessOptions,
): ChildProcess {
  const { baseEnv, env, envOverlay, envMode, ...spawnOptions } = options ?? {};
  const resolvedBaseEnv = env ?? baseEnv ?? process.env;
  const childEnv =
    envMode === "internal"
      ? ({ ...resolvedBaseEnv, ...envOverlay } as NodeJS.ProcessEnv)
      : createExternalCommandProcessEnv(
          command,
          resolvedBaseEnv,
          ...(envOverlay ? [envOverlay] : []),
        );
  // The packaged executable is an Electron Helper. Only our own Ark entrypoint
  // needs Node mode; all other external runtime controls remain sanitized.
  if (isArkLauncherCommand(command, args)) childEnv.ELECTRON_RUN_AS_NODE = "1";
  const networkProcess = resolveProjectNetworkProcess({
    command,
    args,
    env: childEnv,
    shell: spawnOptions.shell,
  });

  return spawnCli(networkProcess.command, networkProcess.args, {
    ...spawnOptions,
    env: networkProcess.env ?? childEnv,
    signal: options?.signal,
  });
}

export async function execCommand(
  command: string,
  args: string[],
  options?: ExecCommandOptions,
): Promise<ExecCommandResult> {
  const { baseEnv, env, envOverlay } = options ?? {};
  const resolvedBaseEnv = env ?? baseEnv ?? process.env;
  const childEnv =
    options?.envMode === "internal"
      ? ({ ...resolvedBaseEnv, ...envOverlay } as NodeJS.ProcessEnv)
      : createExternalCommandProcessEnv(
          command,
          resolvedBaseEnv,
          ...(envOverlay ? [envOverlay] : []),
        );
  if (isArkLauncherCommand(command, args)) childEnv.ELECTRON_RUN_AS_NODE = "1";
  const networkProcess = resolveProjectNetworkProcess({
    command,
    args,
    env: childEnv,
    shell: options?.shell,
  });

  return execCli(networkProcess.command, networkProcess.args, {
    cwd: options?.cwd,
    env: networkProcess.env ?? childEnv,
    encoding: options?.encoding ?? "utf8",
    killSignal: options?.killSignal,
    timeout: options?.timeout,
    maxBuffer: options?.maxBuffer,
    shell: options?.shell,
    signal: options?.signal,
  }) as Promise<ExecCommandResult>;
}
