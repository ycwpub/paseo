import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { DevSandbox } from "./dev.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("sandbox commands use a dedicated home and configuration without touching the inherited host", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-dev-test-"));
  roots.push(root);
  await mkdir(path.join(root, "packages/cli/dist"), { recursive: true });
  await writeFile(path.join(root, "packages/cli/dist/index.js"), "");
  const calls: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = [];
  const sandbox = new DevSandbox(root, async (args, env) => {
    calls.push({ args, env });
    return 0;
  });
  const result = await sandbox.up();
  expect(result.home).toBe(path.join(root, ".dev/agent-dock-sandbox/home"));
  const config = JSON.parse(await readFile(path.join(result.home, "config.json"), "utf8"));
  expect(config.daemon.listen).toMatch(/^127\.0\.0\.1:\d+$/);
  expect(config.features.webUi).toEqual({
    enabled: true,
    distDir: path.join(root, "packages/app/dist"),
  });
  await sandbox.run(["daemon", "status", "--json"]);
  expect(calls[0]?.args).toContain("start");
  expect(calls[1]?.env.PASEO_HOME).toBe(result.home);
  expect(calls[1]?.env.PASEO_HOST).toBeUndefined();
  await sandbox.down(true);
  expect((await sandbox.status()).home).toBe(result.home);
});

test("failed startup is reported and a missing build gives an actionable error", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-dev-missing-"));
  roots.push(root);
  const sandbox = new DevSandbox(root, async () => 7);
  await expect(sandbox.up()).rejects.toThrow("build:server");
  await mkdir(path.join(root, "packages/cli/dist"), { recursive: true });
  await writeFile(path.join(root, "packages/cli/dist/index.js"), "");
  await expect(sandbox.up()).rejects.toThrow("7");
});
