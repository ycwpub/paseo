import os from "node:os";
import path from "node:path";

/**
 * Independent aggregator home. Deliberately separate from the LiteLLM gateway
 * `local/` directory and from Paseo's own home, so removing Paseo does not
 * remove the proxy or its credential snapshot.
 */
export function aggregatorDirectory(userHome = os.homedir()): string {
  if (process.platform === "linux") {
    const dataHome = process.env.XDG_DATA_HOME ?? path.join(userHome, ".local", "share");
    return path.join(dataHome, "ModelGateways", "aggregator");
  }
  return path.join(userHome, "Library", "Application Support", "ModelGateways", "aggregator");
}

export function aggregatorLabel(): string {
  return "local.paseo.model-aggregator";
}

export const AGGREGATOR_FILES = {
  config: "aggregator.json",
  secrets: "secrets.json",
  runtime: "runtime.json",
  runner: "aggregator-runner.mjs",
  stdoutLog: "aggregator.out.log",
  stderrLog: "aggregator.err.log",
} as const;

export function aggregatorPaths(directory: string) {
  return {
    directory,
    config: path.join(directory, AGGREGATOR_FILES.config),
    secrets: path.join(directory, AGGREGATOR_FILES.secrets),
    runtime: path.join(directory, AGGREGATOR_FILES.runtime),
    runner: path.join(directory, AGGREGATOR_FILES.runner),
    outLog: path.join(directory, AGGREGATOR_FILES.stdoutLog),
    errLog: path.join(directory, AGGREGATOR_FILES.stderrLog),
  };
}

/** OS service unit location (outside the private data directory). */
export function aggregatorServiceUnitFile(
  userHome = os.homedir(),
  label = aggregatorLabel(),
): string {
  if (process.platform === "linux") {
    return path.join(userHome, ".config", "systemd", "user", `${label}.service`);
  }
  return path.join(userHome, "Library", "LaunchAgents", `${label}.plist`);
}
