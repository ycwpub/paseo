import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import type { ArkAgent } from "@getpaseo/protocol/ark-models";

export const ARK_CONNECTION_MARKER = "PASEO_ARK_CONNECTION_ID";
export const ARK_AGENT_MARKER = "PASEO_ARK_AGENT";
export function isArkLauncherCommand(command: string, args: string[]): boolean {
  const [executable, ...prefix] = arkLaunchCommand("", "", "codex");
  const entryLength = prefix.indexOf("--paseo-home");
  return (
    command === executable &&
    prefix.slice(0, entryLength).every((arg, index) => args[index] === arg)
  );
}

export function arkLaunchCommand(home: string, id: string, agent: ArkAgent): string[] {
  const source = import.meta.url.endsWith(".ts");
  const entry = fileURLToPath(
    new URL(source ? "./ark-launcher.ts" : "./ark-launcher.js", import.meta.url),
  );
  return [
    process.execPath,
    ...(source ? ["--import", createRequire(import.meta.url).resolve("tsx")] : []),
    entry,
    "--paseo-home",
    home,
    "--connection",
    id,
    "--agent",
    agent,
    "--",
  ];
}
