import { expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

it("inspects and kills disposable processes through real isolated daemon RPC", async () => {
  const script = fileURLToPath(
    new URL("../../../test/process-management/system-acceptance.ts", import.meta.url),
  );
  const result = await promisify(execFile)(process.execPath, ["--import", "tsx", script], {
    timeout: 30000,
  });
  expect(result.stdout).toContain("PASS system RPC SIGTERM");
  expect(result.stdout).toContain("PASS system RPC SIGKILL");
  expect(result.stdout).toContain("PASS system RPC TCP and connected UDP");
  expect(result.stdout).toContain("PASS isolated system daemon");
}, 40000);
