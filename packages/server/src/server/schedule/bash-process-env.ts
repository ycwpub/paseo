import { delimiter } from "node:path";
import { resolvePaseoCliBinDir } from "../../terminal/terminal.js";
import { createExternalProcessEnv } from "../paseo-env.js";

export function buildBashScheduleEnvironment(
  baseEnv: NodeJS.ProcessEnv,
  cliBinDir: string | null = resolvePaseoCliBinDir(),
): Record<string, string> {
  const env = createExternalProcessEnv(baseEnv);
  if (!cliBinDir) {
    return env;
  }

  // Use the daemon's CLI even when PATH contains a different desktop installation.
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  // An empty PATH entry means the working directory, so only deduplicate the CLI.
  const entries = env[pathKey]?.split(delimiter).filter((entry) => entry !== cliBinDir) ?? [];
  env[pathKey] = [cliBinDir, ...entries].join(delimiter);
  return env;
}
