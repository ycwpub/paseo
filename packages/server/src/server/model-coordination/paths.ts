import os from "node:os";
import path from "node:path";

export function coordinationDirectory(userHome = os.homedir()): string {
  if (process.platform === "linux") {
    const dataHome = process.env.XDG_DATA_HOME ?? path.join(userHome, ".local", "share");
    return path.join(dataHome, "ModelGateways", "coordination");
  }
  return path.join(userHome, "Library", "Application Support", "ModelGateways", "coordination");
}

export function coordinationLabel(): string {
  return "local.paseo.model-coordination";
}

export const COORDINATION_FILES = {
  config: "coordination.json",
  secrets: "secrets.json",
  runtime: "runtime.json",
  runner: "model-coordinator.mjs",
  stdoutLog: "coordination.out.log",
  stderrLog: "coordination.err.log",
} as const;

export function coordinationPaths(directory: string) {
  return {
    directory,
    config: path.join(directory, COORDINATION_FILES.config),
    secrets: path.join(directory, COORDINATION_FILES.secrets),
    runtime: path.join(directory, COORDINATION_FILES.runtime),
    runner: path.join(directory, COORDINATION_FILES.runner),
    outLog: path.join(directory, COORDINATION_FILES.stdoutLog),
    errLog: path.join(directory, COORDINATION_FILES.stderrLog),
  };
}

export function coordinationServiceUnitFile(
  userHome = os.homedir(),
  label = coordinationLabel(),
): string {
  if (process.platform === "linux") {
    return path.join(userHome, ".config", "systemd", "user", `${label}.service`);
  }
  return path.join(userHome, "Library", "LaunchAgents", `${label}.plist`);
}
