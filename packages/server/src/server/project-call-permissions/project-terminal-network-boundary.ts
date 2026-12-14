import type { TerminalManager } from "../../terminal/terminal-manager.js";
import type { ProjectNetworkEnforcer } from "./project-network-enforcer.js";
import { buildTerminalEnvironment } from "../../terminal/terminal.js";
import { resolveDefaultTerminalShell } from "../../terminal/default-terminal-shell.js";
import { resolveProjectNetworkProcess } from "../../utils/project-network-process.js";

type TerminalLaunchOptions = Parameters<TerminalManager["createTerminal"]>[0];

export function installProjectTerminalNetworkBoundary<T>(input: {
  platform?: NodeJS.Platform;
  manager: { createTerminal: (options: TerminalLaunchOptions) => Promise<T> };
  enforcer: Pick<ProjectNetworkEnforcer, "prepareExecutionEnvironment">;
  prepareManagedTransport?: (
    input: TerminalLaunchOptions & {
      networkEnv: Record<string, string>;
    },
  ) => Promise<Record<string, string> | undefined>;
}): void {
  const launch = input.manager.createTerminal.bind(input.manager);
  input.manager.createTerminal = async (options) => {
    const networkEnv = await input.enforcer.prepareExecutionEnvironment(
      options.workspaceId,
      "terminal_process",
    );
    const managedEnv = await input.prepareManagedTransport?.({ ...options, networkEnv });
    const env = { ...options.env, ...networkEnv, ...managedEnv };
    if (networkEnv.PASEO_PROJECT_NETWORK_ISOLATION !== "1") return launch({ ...options, env });
    const command = options.command ?? resolveDefaultTerminalShell();
    const environment = buildTerminalEnvironment({
      shell: command,
      env: { ...env, PASEO_WORKSPACE_ID: options.workspaceId },
    });
    const networkProcess = resolveProjectNetworkProcess({
      platform: input.platform,
      command,
      args: options.args ?? [],
      env: environment,
    });
    return launch({
      ...options,
      command: networkProcess.command,
      args: networkProcess.args,
      env: (networkProcess.env ?? environment) as Record<string, string>,
    });
  };
}
