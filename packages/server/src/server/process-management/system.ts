import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createSystemManagedProcessTable } from "../managed-processes/managed-processes.js";
import type { Identity } from "./store.js";

const exec = promisify(execFile);
const table = createSystemManagedProcessTable();
export async function identity(pid: number): Promise<Identity | null> {
  const result = await table.inspect(pid);
  if (result.status === "error")
    throw new Error("Process identity inspection failed", { cause: result.error });
  if (result.status === "not-found") return null;
  const snapshot = result.snapshot;
  if (!snapshot.startedAt || !snapshot.commandLine)
    throw new Error("Process identity is incomplete");
  const { stdout } = await exec("ps", ["-p", String(pid), "-o", "lstart="], {
    timeout: 5000,
    env: { ...process.env, LC_ALL: "C", LANG: "C" },
  }).catch((error) => {
    if (error.code === 1) return { stdout: "" };
    throw error;
  });
  if (!stdout.trim()) return null;
  const timestamp = new Date(stdout.trim());
  if (!Number.isFinite(timestamp.getTime())) throw new Error("Process start time is not parseable");
  return { pid, startedAt: timestamp.toISOString(), commandLine: snapshot.commandLine };
}
export async function matches(expected: Identity | null): Promise<boolean> {
  if (!expected) return false;
  const current = await identity(expected.pid);
  return current?.startedAt === expected.startedAt && current.commandLine === expected.commandLine;
}
export async function listeners(port: number): Promise<number[]> {
  if (process.platform !== "darwin" && process.platform !== "linux")
    throw new Error("Listener ownership unsupported on this platform");
  try {
    const { stdout } = await exec("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    return [...new Set(stdout.trim().split(/\s+/).filter(Boolean).map(Number))];
  } catch (error) {
    const failure = error as { code?: number | string; stdout?: string; stderr?: string };
    if (failure.code === 1 && !failure.stdout?.trim() && !failure.stderr?.trim()) return [];
    throw new Error("Listener ownership inspection failed", { cause: error });
  }
}
export async function belongsTo(pid: number, parent: Identity): Promise<boolean> {
  if (!(await matches(parent))) return false;
  let current = pid;
  const seen = new Set<number>();
  for (let depth = 0; depth < 64; depth++) {
    if (current === parent.pid) return await matches(parent);
    if (current <= 1 || seen.has(current)) return false;
    seen.add(current);
    const { stdout } = await exec("ps", ["-p", String(current), "-o", "ppid="], {
      timeout: 5000,
    }).catch((error) => {
      if (error.code === 1) return { stdout: "" };
      throw error;
    });
    current = Number(stdout.trim());
  }
  return false;
}
export async function health(url?: string): Promise<"healthy" | "unhealthy" | "disabled"> {
  if (!url) return "disabled";
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: "error" });
    await response.body?.cancel();
    return response.ok ? "healthy" : "unhealthy";
  } catch {
    return "unhealthy";
  }
}
