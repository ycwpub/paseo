import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";

const execFileAsync = promisify(execFile);
export type ArkCredentialStatus = "found" | "missing" | "empty" | "unreadable";
export interface ArkCredential {
  status: ArkCredentialStatus;
  source?: "environment" | "login-shell";
  /** Runtime only: never include this object in logs or protocol responses. */
  value?: string;
}
async function readLoginShell(name: string): Promise<string | undefined> {
  const marker = `PASEO_ARK_${randomUUID().replaceAll("-", "")}:`;
  const script = `if [ "\${${name}+defined}" = defined ]; then printf '%s%s' '${marker}' "\${${name}}"; fi`;
  const { stdout } = await execFileAsync("/bin/bash", ["-lc", script], {
    timeout: 10000,
    maxBuffer: 1024 * 1024,
    encoding: "utf8",
  });
  const index = stdout.lastIndexOf(marker);
  return index === -1 ? undefined : stdout.slice(index + marker.length);
}
export async function resolveArkCredential(
  name: string,
  options: {
    env?: NodeJS.ProcessEnv;
    readShell?: (name: string) => Promise<string | undefined>;
  } = {},
): Promise<ArkCredential> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    throw new Error("Invalid API Key environment variable name");
  const env = options.env ?? process.env;
  if (env[name] !== undefined)
    return {
      status: env[name] ? "found" : "empty",
      source: "environment",
      ...(env[name] ? { value: env[name] } : {}),
    };
  try {
    const value = await (options.readShell ?? readLoginShell)(name);
    let status: ArkCredentialStatus = "missing";
    if (value !== undefined) status = value ? "found" : "empty";
    return {
      status,
      source: "login-shell",
      ...(value ? { value } : {}),
    };
  } catch {
    return { status: "unreadable", source: "login-shell" };
  }
}
