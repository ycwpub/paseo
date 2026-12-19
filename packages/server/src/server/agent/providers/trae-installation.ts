import { basename } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { ProviderUpdateCheck } from "@getpaseo/plugin/server/provider";
import type { AgentClientInstallation } from "../agent-sdk-types.js";
import { execCommand } from "../../../utils/spawn.js";
import {
  checkProviderLaunchAvailable,
  createProviderEnv,
  createProviderEnvSpec,
  type ProviderRuntimeSettings,
} from "../provider-launch-config.js";
import { readCommandVersionOutput } from "./diagnostic-utils.js";
import { compareWithLatestRelease } from "./release-check.js";
import { runUpdateCommand } from "./update-command.js";

const TRAE_INSTALL_URL = "https://docs.trae.cn/cli_get-started-with-trae-cli";
const TRAE_UPDATE_CHECK_TIMEOUT_MS = 20_000;
const TRAE_CLI_NAMES = new Set(["traecli", "traex"]);
const TRAE_VERSION_PATTERN = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u;

export interface TraeCommandConfig {
  /** The configured ACP command, such as `["/path/traecli", "acp", "serve"]`. */
  command: readonly [string, ...string[]];
  env?: Record<string, string>;
}

export interface InstalledTraeCli {
  executable: string;
  env: Record<string, string> | undefined;
}

function executableName(command: string): string {
  return basename(command)
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat|ps1)$/u, "");
}

function configuredTraeCli(command: readonly string[]): string | null {
  const first = command[0];
  return first && TRAE_CLI_NAMES.has(executableName(first)) ? first : null;
}

/**
 * Finds the TRAE CLI behind the configured ACP command. An Ark-derived Provider launches a helper
 * binary that forwards to `traecli`, so the CLI is looked up on the Provider's PATH instead.
 */
export async function resolveTraeCli(input: TraeCommandConfig): Promise<InstalledTraeCli | null> {
  const runtimeSettings: ProviderRuntimeSettings = {
    command: { mode: "replace", argv: [...input.command] },
    env: input.env,
  };
  const providerEnv = createProviderEnv({ runtimeSettings });
  const configured = configuredTraeCli(input.command);
  if (configured) {
    const availability = await checkProviderLaunchAvailable({
      command: configured,
      args: [],
      source: "override",
      env: providerEnv,
    });
    if (!availability.available) return null;
    return { executable: availability.resolvedPath ?? configured, env: input.env };
  }
  const availability = await checkProviderLaunchAvailable({
    command: "traecli",
    args: [],
    source: "default",
    env: providerEnv,
  });
  if (!availability.available) return null;
  return { executable: availability.resolvedPath ?? "traecli", env: input.env };
}

/** Reads the version from `traecli --version`, which prints `traecli <version>` first. */
export function parseTraeCliVersion(output: string): string | undefined {
  const first = output.split(/\r?\n/u)[0]?.trim();
  if (!first) return undefined;
  const labeled = /^(?:traecli|traex)\s+(\S+)$/iu.exec(first);
  if (labeled?.[1]) return labeled[1];
  return TRAE_VERSION_PATTERN.test(first) ? first : undefined;
}

/**
 * Reads the answer of `traecli update check`. The latest version is compared with the installed
 * version; the CLI's own status line covers the case where one of the two versions is missing.
 */
export function readTraeCliUpdateCheck(
  output: string,
  installedVersion?: string,
): ProviderUpdateCheck {
  const text = stripVTControlCharacters(output).trim();
  const current = /Current TRAE CLI version:\s*(\S+)/iu.exec(text)?.[1];
  const latest = /Latest TRAE CLI version:\s*(\S+)/iu.exec(text)?.[1];
  const status = /Status:\s*(.+)/iu.exec(text)?.[1]?.trim();
  const installed = installedVersion ?? current;
  const comparison = installed && latest ? compareWithLatestRelease({ installed, latest }) : null;
  if (comparison && comparison.status !== "unknown") return comparison;
  if (status && /update available/iu.test(status) && latest) {
    return { status: "available", versions: [latest] };
  }
  if (status && /up to date|已是最新/iu.test(status)) return { status: "current" };
  if (comparison) return comparison;
  return { status: "unknown", message: text || "traecli update check 未输出结果" };
}

export function createTraeInstallation(input: TraeCommandConfig): AgentClientInstallation {
  const installedMissingMessage = "未安装 TRAE CLI";
  return {
    installUrl: TRAE_INSTALL_URL,
    updateUrl: TRAE_INSTALL_URL,
    async inspect({ signal }) {
      const cli = await resolveTraeCli(input);
      if (!cli) return { status: "not_installed" };
      const output = await readCommandVersionOutput({
        command: cli.executable,
        args: ["--version"],
        env: cli.env,
        signal,
      });
      const version = parseTraeCliVersion(output);
      return version ? { status: "installed", version } : { status: "installed" };
    },
    async checkForUpdates({ installedVersion, signal }) {
      const cli = await resolveTraeCli(input);
      if (!cli) return { status: "unknown", message: installedMissingMessage };
      const { stdout, stderr } = await execCommand(cli.executable, ["update", "check"], {
        ...createProviderEnvSpec({ runtimeSettings: { env: cli.env } }),
        timeout: TRAE_UPDATE_CHECK_TIMEOUT_MS,
        signal,
      });
      return readTraeCliUpdateCheck(`${stdout}\n${stderr}`, installedVersion);
    },
    async update(context) {
      const cli = await resolveTraeCli(input);
      if (!cli) return { status: "failed", message: installedMissingMessage };
      return runUpdateCommand(
        {
          command: cli.executable,
          args: ["update"],
          env: createProviderEnvSpec({ runtimeSettings: { env: cli.env } }),
          successMessage:
            "TRAE CLI 已更新。新创建的 Agent 将使用新版本；正在运行的 Agent 重启后生效。",
        },
        context,
      );
    },
  };
}
