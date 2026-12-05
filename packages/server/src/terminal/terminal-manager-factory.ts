import {
  startWorkerTerminalManager,
  type DaemonTerminalManager,
  type StartWorkerTerminalManagerOptions,
} from "./worker-terminal-manager.js";

export type ConfiguredTerminalManagerOptions = StartWorkerTerminalManagerOptions;

export function createConfiguredTerminalManager(
  options: ConfiguredTerminalManagerOptions,
): Promise<DaemonTerminalManager> {
  return startWorkerTerminalManager(options);
}
