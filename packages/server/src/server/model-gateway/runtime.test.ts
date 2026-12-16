import { afterEach, beforeEach, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gatewayRuntimePython, gatewayRunner } from "./installer.js";
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "gateway-runtime-"));
});
afterEach(() => rm(directory, { recursive: true, force: true }));
it("retains the original interpreter for installations without runtime.json", async () => {
  expect(await gatewayRuntimePython(directory)).toBe(path.join(directory, "venv/bin/python"));
});
it("runs the selected custom interpreter and package tree independently with redacted logs", async () => {
  const python = path.join(directory, "custom venv/bin/python");
  const packages = path.join(directory, "custom packages");
  await mkdir(path.dirname(python), { recursive: true });
  await writeFile(python, '#!/bin/sh\nexec /usr/bin/python3 "$@"\n');
  await chmod(python, 0o700);
  await mkdir(path.join(packages, "litellm/proxy"), { recursive: true });
  await writeFile(path.join(packages, "litellm/__init__.py"), "");
  await writeFile(path.join(packages, "litellm/proxy/__init__.py"), "");
  await writeFile(
    path.join(packages, "litellm/proxy/proxy_cli.py"),
    'import os\ndef run_server():\n print("custom package loaded " + os.environ["MODEL_GATEWAY_TOKEN"])\n',
  );
  await writeFile(
    path.join(directory, "credentials.json"),
    JSON.stringify({ gatewayToken: "TEST_GATEWAY_TOKEN", env: {} }),
  );
  await writeFile(path.join(directory, "active.json"), JSON.stringify({ port: 4300 }));
  await writeFile(
    path.join(directory, "runtime.json"),
    JSON.stringify({ interpreter: python, litellm: packages }),
  );
  await writeFile(path.join(directory, "runner.py"), gatewayRunner);
  expect(await gatewayRuntimePython(directory)).toBe(python);
  const result = await promisify(execFile)(
    "/usr/bin/python3",
    [path.join(directory, "runner.py")],
    { timeout: 10000 },
  );
  expect(result.stdout).toContain("custom package loaded [redacted]");
  expect(result.stdout).not.toContain("TEST_GATEWAY_TOKEN");
});
