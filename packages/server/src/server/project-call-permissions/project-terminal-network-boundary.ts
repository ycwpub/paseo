import type { TerminalManager } from "../../terminal/terminal-manager.js";
import type { ProjectNetworkEnforcer } from "./project-network-enforcer.js";
import { buildTerminalEnvironment, resolveDefaultTerminalShell } from "../../terminal/terminal.js";
import { resolveProjectNetworkProcess } from "../../utils/project-network-process.js";

type TerminalLaunchOptions = Parameters<TerminalManager["createTerminal"]>[0];

export function installProjectTerminalNetworkBoundary<T>(input: {
  platform?: NodeJS.Platform;
  manager: { createTerminal: (options: TerminalLaunchOptions) => Promise<T> };
  enforcer: Pick<ProjectNetworkEnforcer, "prepareExecutionEnvironment">;
}): void {
  if ((input.platform ?? process.platform) !== "darwin") return;
  const launch = input.manager.createTerminal.bind(input.manager);
  input.manager.createTerminal = async (options) => {
    const networkEnv = await input.enforcer.prepareExecutionEnvironment(
      options.workspaceId,
      "terminal_process",
    );
    const env = { ...options.env, ...networkEnv };
    if (networkEnv.PASEO_PROJECT_NETWORK_ISOLATION !== "1") return launch({ ...options, env });
    const command = options.command ?? resolveDefaultTerminalShell();
    const networkProcess = resolveProjectNetworkProcess({
      command,
      args: options.args ?? [],
      env: buildTerminalEnvironment({
        shell: command,
        env: { ...env, PASEO_WORKSPACE_ID: options.workspaceId },
      }),
    });
    return launch({
      ...options,
      command: networkProcess.command,
      args: networkProcess.args,
      env: networkProcess.env as Record<string, string>,
    });
  };
}
