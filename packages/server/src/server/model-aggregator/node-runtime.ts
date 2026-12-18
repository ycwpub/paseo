import { access } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Resolve a standalone Node executable for the independent runner.
 *
 * We never rely on the Paseo/Electron helper as the only runtime, because the
 * proxy must survive Paseo quitting. An explicit configured path wins, then
 * PATH lookup, then common version-manager / OS locations.
 */
export async function resolveNodePath(configured?: string): Promise<string | undefined> {
  const candidates: string[] = [];
  if (configured?.trim()) candidates.push(configured.trim());

  const pathDirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs)
    candidates.push(path.join(dir, process.platform === "win32" ? "node.exe" : "node"));

  if (process.platform === "darwin") {
    candidates.push(
      "/opt/homebrew/bin/node",
      "/usr/local/bin/node",
      "/usr/bin/node",
      path.join(process.env.HOME ?? "", ".nvm/versions/node"),
    );
  } else if (process.platform === "linux") {
    candidates.push(
      "/usr/bin/node",
      "/usr/local/bin/node",
      path.join(process.env.HOME ?? "", ".local/bin/node"),
    );
  }

  for (const candidate of candidates) {
    // The nvm directory entry is not an executable itself; skip directories.
    if (candidate.endsWith(".nvm/versions/node")) continue;
    try {
      await access(candidate, constants.X_OK);
      // Verify it really runs and reports a modern enough version.
      const { stdout } = await execFileAsync(candidate, ["--version"], { timeout: 4000 });
      const major = Number(/^v?(\d+)/.exec(stdout.trim())?.[1] ?? 0);
      if (major >= 20) return candidate;
    } catch {
      /* try next candidate */
    }
  }

  // Last resort: nvm installs versioned node under ~/.nvm/versions/node/vX/bin/node.
  const nvmRoot = path.join(process.env.HOME ?? "", ".nvm", "versions", "node");
  try {
    const { readdir } = await import("node:fs/promises");
    const versions = (await readdir(nvmRoot)).sort().toReversed();
    for (const version of versions) {
      const candidate = path.join(nvmRoot, version, "bin", "node");
      try {
        await access(candidate, constants.X_OK);
        return candidate;
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* no nvm */
  }
  return undefined;
}
