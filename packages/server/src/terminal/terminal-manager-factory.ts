import type { ShutdownTerminalManager } from "./terminal-manager.js";
import { createWorkerTerminalManager } from "./worker-terminal-manager.js";

export interface ConfiguredTerminalManagerOptions {
  getTerminalActivityUrl?: () => string | null;
}

export function createConfiguredTerminalManager(
  options: ConfiguredTerminalManagerOptions = {},
): ShutdownTerminalManager {
  return createWorkerTerminalManager(options);
}
