import { expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

it("runs isolated daemon RPC and real CLI without using shared daemon ports", async () => {
  const exec = promisify(execFile);
  const script = fileURLToPath(
    new URL("../../../test/process-management/acceptance.ts", import.meta.url),
  );
  // Keep the daemon graph outside Vite's transform runtime and use the worktree's built server.
  const result = await exec(process.execPath, ["--import", "tsx", script], { timeout: 80000 });
  expect(result.stdout).toContain("PASS isolated daemon");
}, 90000);
