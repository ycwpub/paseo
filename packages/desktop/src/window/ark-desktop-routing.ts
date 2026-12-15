import { runDesktopStartup, type DesktopStartupDependencies } from "../desktop-startup.js";
import { parseOpenProjectPathFromArgv } from "../open-project-routing.js";
import { isInternalArkLaunchRequest } from "./ark-launch-request.js";

export function parseDesktopProjectPathFromArgv(input: {
  argv: string[];
  isDefaultApp: boolean;
}): string | null {
  return isInternalArkLaunchRequest(input.argv) ? null : parseOpenProjectPathFromArgv(input);
}

export async function runDesktopStartupForArgv(
  argv: string[],
  deps: DesktopStartupDependencies,
): Promise<void> {
  if (isInternalArkLaunchRequest(argv)) {
    throw new Error("Internal Ark launcher requires ELECTRON_RUN_AS_NODE=1");
  }
  await runDesktopStartup(deps);
}
