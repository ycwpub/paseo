import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { identity } from "./system.js";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
async function reclaim(directory: string) {
  const script = fileURLToPath(
    new URL(
      import.meta.url.endsWith(".ts") ? "./lock-reclaim.ts" : "./lock-reclaim.js",
      import.meta.url,
    ),
  );
  const args = [
    process.execPath,
    ...(script.endsWith(".ts") ? ["--import", "tsx"] : []),
    script,
    directory,
  ];
  // A kernel advisory lock is released even if its holder crashes. Keep its inode stable.
  const command = process.platform === "darwin" ? "lockf" : "flock";
  const flags = process.platform === "darwin" ? ["-k", "-t", "0"] : ["-n"];
  await exec(command, [...flags, `${directory}.reclaim`, ...args], { timeout: 10000 }).catch(
    (error) => {
      if (error.code !== 75 && error.code !== 1) throw error;
    },
  );
}

export async function acquireLock(
  directory: string,
  timeout = 10000,
): Promise<() => Promise<void>> {
  await fs.mkdir(dirname(directory), { recursive: true, mode: 0o700 });
  const owner = await identity(process.pid);
  if (!owner) throw new Error("Cannot identify lock owner");
  const token = randomUUID();
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      await fs.mkdir(directory, { mode: 0o700 });
      await fs.writeFile(join(directory, "owner.json"), JSON.stringify({ ...owner, token }), {
        mode: 0o600,
      });
      return async () => {
        const recorded = await fs.readFile(join(directory, "owner.json"), "utf8").then(
          (text) => JSON.parse(text),
          (error) => {
            if (error.code === "ENOENT") return null;
            throw error;
          },
        );
        if (recorded?.token === token) await fs.rm(directory, { recursive: true, force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await reclaim(directory);
      if (!(await fs.stat(directory).catch(() => null))) continue;
      if (Date.now() >= deadline)
        throw new Error("Another process operation is still running", { cause: error });
      await sleep(50);
    }
  }
}
