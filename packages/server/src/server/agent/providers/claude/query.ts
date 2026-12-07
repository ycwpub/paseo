import { type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { query, type Options, type Query, type SpawnOptions } from "@anthropic-ai/claude-agent-sdk";

import {
  createProviderEnv,
  createProviderEnvSpec,
  type ProviderRuntimeSettings,
} from "../../provider-launch-config.js";
import { buildSelfNodeCommand, createExternalProcessEnv } from "../../../paseo-env.js";
import { execCommand, spawnProcess } from "../../../../utils/spawn.js";
import { applyLaunchWrap } from "../../../../utils/launch-wrap.js";
import { PROJECT_NETWORK_ENV } from "../../../../utils/project-network-process.js";
import type { AgentLaunchContext } from "../../agent-sdk-types.js";
import { finalizeAgentEnvironment } from "../../agent-launch-environment.js";
import {
  adaptAidenClaudeSpawnArgs,
  isAidenRuntimeProvider,
  materializeAidenModelFallbackPreload,
  mergeNodeRequireOption,
} from "../aiden/runtime-compat.js";

// Keep the raw SDK query import in this module only. Claude process launch behavior
// must stay shared between production and tests so Windows .cmd/.bat handling cannot
// diverge from the daemon path.

export type ClaudeOptions = Options;
export type ClaudeQueryInput = Parameters<typeof query>[0] & { options: ClaudeOptions };
export type ClaudeQueryFactory = (input: ClaudeQueryInput) => Query;

export interface ClaudeQueryContext {
  runtimeSettings?: ProviderRuntimeSettings;
  customProviderId?: string;
  aidenConfigDir?: string;
  launchEnv?: Record<string, string>;
  managed?: boolean;
  /** Start Claude Code as `[...wrap, command, ...args]`. */
  wrap?: AgentLaunchContext["wrap"];
  finalizeEnv?: AgentLaunchContext["finalizeEnv"];
  queryFactory?: ClaudeQueryFactory;
  /** Called with the spawned child process so the caller can tree-kill it on close. */
  onChildProcess?: (child: ChildProcess) => void;
}

function isChildProcessWithStreams(child: ChildProcess): child is ChildProcessWithoutNullStreams {
  return child.stdin !== null && child.stdout !== null && child.stderr !== null;
}

function resolveClaudeSpawnCommand(
  spawnOptions: Pick<SpawnOptions, "command" | "args">,
  runtimeSettings?: ProviderRuntimeSettings,
  customProviderId?: string,
): { command: string; args: string[] } {
  const commandConfig = runtimeSettings?.command;
  if (!commandConfig || commandConfig.mode === "default") {
    return {
      command: spawnOptions.command,
      args: [...spawnOptions.args],
    };
  }

  if (commandConfig.mode === "append") {
    return {
      command: spawnOptions.command,
      args: [...spawnOptions.args, ...(commandConfig.args ?? [])],
    };
  }

  if (isAidenRuntimeProvider(customProviderId, "claude")) {
    const adapted = adaptAidenClaudeSpawnArgs(spawnOptions.args);
    return {
      command: commandConfig.argv[0],
      args: [...commandConfig.argv.slice(1), ...adapted.launcherArgs, ...adapted.passthroughArgs],
    };
  }

  return {
    command: commandConfig.argv[0],
    args: [...commandConfig.argv.slice(1), ...spawnOptions.args],
  };
}

type ClaudeLaunchEnvironment = Pick<
  ClaudeQueryContext,
  "runtimeSettings" | "customProviderId" | "aidenConfigDir" | "launchEnv"
>;

function createClaudeSpawnEnvSpec(
  baseEnv: SpawnOptions["env"],
  { runtimeSettings, customProviderId, aidenConfigDir, launchEnv }: ClaudeLaunchEnvironment,
  preloadPath?: string,
) {
  const baseProviderEnv = createProviderEnv({ baseEnv, runtimeSettings, overlays: [launchEnv] });
  const aidenRuntimeEnv =
    preloadPath && isAidenRuntimeProvider(customProviderId, "claude")
      ? {
          NODE_OPTIONS: mergeNodeRequireOption(baseProviderEnv.NODE_OPTIONS, preloadPath),
          PASEO_AIDEN_RUNTIME_TARGET: "claudecode",
          ...(aidenConfigDir ? { PASEO_AIDEN_CONFIG_DIR: aidenConfigDir } : {}),
        }
      : {};
  const spec = createProviderEnvSpec({
    baseEnv,
    runtimeSettings,
    overlays: [launchEnv, aidenRuntimeEnv],
  });
  // Session-open hooks may supply a client identity. Clear inherited SDK/parent identities.
  spec.envOverlay.CLAUDE_CODE_ENTRYPOINT = launchEnv?.CLAUDE_CODE_ENTRYPOINT;
  return spec;
}

export interface ClaudeLaunchVersionProbe extends ClaudeLaunchEnvironment {
  executable: string;
  cwd: string;
  env: SpawnOptions["env"];
}

export async function probeClaudeLaunchVersion(
  launch: ClaudeLaunchVersionProbe,
): Promise<{ stdout: string; stderr: string }> {
  const { command, args } = resolveClaudeSpawnCommand(
    { command: launch.executable, args: ["--version"] },
    launch.runtimeSettings,
  );
  const preloadPath = await prepareClaudePreload(launch);
  return execCommand(command, args, {
    ...createClaudeSpawnEnvSpec(launch.env, launch, preloadPath),
    cwd: launch.cwd,
    shell: false,
    timeout: 5_000,
  });
}

function applyRuntimeSettingsToClaudeOptions(
  options: ClaudeOptions,
  context: ClaudeQueryContext,
  preloadPath?: string,
): ClaudeOptions {
  const { runtimeSettings, customProviderId, onChildProcess, wrap } = context;
  return {
    ...options,
    spawnClaudeCodeProcess: (spawnOptions) => {
      if (context.managed) {
        if (spawnOptions.env?.[PROJECT_NETWORK_ENV.enabled] !== "1") {
          throw new Error("Managed Claude requires Project process isolation");
        }
        const child = spawnProcess(spawnOptions.command, spawnOptions.args, {
          cwd: spawnOptions.cwd,
          env: finalizeAgentEnvironment(context, spawnOptions.env as Record<string, string>),
          envMode: "internal",
          signal: spawnOptions.signal,
          stdio: ["pipe", "pipe", "pipe"],
          shell: false,
        });
        onChildProcess?.(child);
        if (typeof options.stderr === "function") {
          child.stderr?.on("data", (chunk: Buffer | string) => options.stderr?.(chunk.toString()));
        }
        if (!isChildProcessWithStreams(child)) {
          throw new Error("Claude process was spawned without stdio streams");
        }
        return child;
      }
      const resolved = resolveClaudeSpawnCommand(spawnOptions, runtimeSettings, customProviderId);
      // When the SDK passes a default JS runtime ("node"/"bun"), replace it with
      // process.execPath — the actual node binary running the daemon. This avoids
      // PATH lookup failures in the managed runtime bundle.
      // When the SDK passes a native binary path (from pathToClaudeCodeExecutable)
      // or the user overrides the command via runtime settings, use that directly.
      const isDefaultRuntime = resolved.command === "node" || resolved.command === "bun";
      const providerEnvSpec = createClaudeSpawnEnvSpec(spawnOptions.env, context, preloadPath);
      // Keep the SDK's own version marker. Without it and without an entrypoint, Claude Code
      // labels the process a bare `claude -p` run (`sdk-cli`) and never writes the automatic
      // chat title (`ai-title`) to the transcript. The SDK sets this to its own version on
      // every query, so the value never comes from a parent Claude Code session.
      providerEnvSpec.envOverlay.CLAUDE_AGENT_SDK_VERSION =
        spawnOptions.env.CLAUDE_AGENT_SDK_VERSION;
      const providerEnv = createExternalProcessEnv(spawnOptions.env, providerEnvSpec.envOverlay);
      const selfNodeCommand = isDefaultRuntime
        ? buildSelfNodeCommand(resolved.args, providerEnv)
        : null;
      const command = selfNodeCommand?.command ?? resolved.command;
      const args = selfNodeCommand?.args ?? resolved.args;
      const launch = applyLaunchWrap({ command, args }, wrap);
      const child = spawnProcess(launch.command, launch.args, {
        cwd: spawnOptions.cwd,
        ...finalizeClaudeProcessEnvironment(context, selfNodeCommand, providerEnv),
        signal: spawnOptions.signal,
        stdio: ["pipe", "pipe", "pipe"],
        // Bypass cmd.exe on Windows: the SDK passes --mcp-config with inline JSON
        // containing double quotes, which cmd.exe mangles (strips quotes, breaks parsing).
        // The command is always a resolved binary path, so shell routing is unnecessary.
        shell: false,
      });
      onChildProcess?.(child);
      if (typeof options.stderr === "function") {
        child.stderr?.on("data", (chunk: Buffer | string) => {
          options.stderr?.(chunk.toString());
        });
      }
      if (!isChildProcessWithStreams(child)) {
        throw new Error("Claude process was spawned without stdio streams");
      }
      return child;
    },
  };
}

function prepareClaudePreload(
  context: ClaudeLaunchEnvironment & { managed?: boolean },
): Promise<string | undefined> {
  return !context.managed && isAidenRuntimeProvider(context.customProviderId, "claude")
    ? materializeAidenModelFallbackPreload()
    : Promise.resolve(undefined);
}

function finalizeClaudeProcessEnvironment(
  context: ClaudeQueryContext,
  selfNodeCommand: { env: Record<string, string> } | null,
  providerEnv: Record<string, string>,
) {
  if (selfNodeCommand)
    return {
      env: finalizeAgentEnvironment(context, selfNodeCommand.env),
      envMode: "internal" as const,
    };
  return { env: finalizeAgentEnvironment(context, providerEnv) };
}

export async function claudeQuery(
  input: ClaudeQueryInput,
  context: ClaudeQueryContext = {},
): Promise<Query> {
  const preloadPath = await prepareClaudePreload(context);
  const launchQuery = context.queryFactory ?? query;
  return launchQuery({
    ...input,
    options: applyRuntimeSettingsToClaudeOptions(input.options, context, preloadPath),
  });
}
