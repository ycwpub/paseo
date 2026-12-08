import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  checkProviderLaunchAvailable,
  resolveProviderLaunch,
  type ProviderRuntimeSettings,
} from "../../provider-launch-config.js";

/**
 * seed / relay / genius are Claude Code forks. seed and relay keep the same
 * flags, slash commands, and JSONL transcript layout as upstream Claude Code,
 * so they can be driven through the existing Claude Agent SDK transport with a
 * fork-specific binary and data directory. genius injects session context via a
 * raw `--append-system-prompt` flag that the Claude Agent SDK cannot express,
 * so it is reported as unsupported rather than being silently approximated.
 */
export type ClaudeFamilyForkProviderId = "seed" | "relay" | "genius";

const FORK_BINARIES: Record<ClaudeFamilyForkProviderId, string> = {
  seed: "seed",
  relay: "relay",
  genius: "genius",
};

export function isClaudeFamilyForkProvider(
  providerId: string | undefined,
): providerId is ClaudeFamilyForkProviderId {
  return providerId === "seed" || providerId === "relay" || providerId === "genius";
}

export function claudeFamilyForkBinary(providerId: ClaudeFamilyForkProviderId): string {
  return FORK_BINARIES[providerId];
}

/**
 * Resolves the fork's native binary through the same launch pipeline as
 * `resolveClaudeBinary`, but with the fork's default binary name. Throws when
 * the binary is not installed (mirroring the Claude Code behavior).
 */
export async function resolveClaudeFamilyForkBinary(
  runtimeSettings: ProviderRuntimeSettings | undefined,
  providerId: ClaudeFamilyForkProviderId,
): Promise<string> {
  const launch = await resolveProviderLaunch({
    commandConfig: runtimeSettings?.command,
    defaultBinary: claudeFamilyForkBinary(providerId),
  });
  const availability = await checkProviderLaunchAvailable(launch);
  if (availability.available) {
    return availability.resolvedPath ?? launch.command;
  }
  throw new Error(
    `${claudeFamilyForkBinary(providerId)} binary not found. Install the ${providerId} CLI and ensure it is available in your shell PATH.`,
  );
}

/**
 * seed keeps its data root at `<pkg>/.claude-runtime`, derived by walking two
 * levels up from the resolved binary and appending `.claude-runtime`. When the
 * binary cannot be resolved, fall back to `~/.claude-runtime`.
 */
export async function deriveSeedDataDir(bin: string): Promise<string> {
  try {
    const resolved = await fs.realpath(bin);
    return path.join(path.dirname(path.dirname(resolved)), ".claude-runtime");
  } catch {
    return path.join(os.homedir(), ".claude-runtime");
  }
}

export function resolveRelayConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.RELAY_CONFIG_DIR?.trim() || path.join(os.homedir(), ".relay");
}

export function resolveGeniusConfigDir(): string {
  return path.join(os.homedir(), ".genius");
}

export async function resolveClaudeFamilyForkConfigDir(
  providerId: ClaudeFamilyForkProviderId,
  bin: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  switch (providerId) {
    case "seed":
      return deriveSeedDataDir(bin);
    case "relay":
      return resolveRelayConfigDir(env);
    case "genius":
      return resolveGeniusConfigDir();
  }
}

/**
 * Describes why a fork cannot be launched through the Claude Agent SDK, or
 * `null` when the fork is supported.
 */
export function claudeFamilyForkUnsupportedReason(
  providerId: ClaudeFamilyForkProviderId,
): string | null {
  if (providerId === "genius") {
    return (
      "Genius injects session context via a raw `--append-system-prompt` CLI flag, " +
      "which the Claude Agent SDK cannot express (the SDK drives Claude Code through " +
      "its control protocol rather than through raw CLI flags)."
    );
  }
  return null;
}
