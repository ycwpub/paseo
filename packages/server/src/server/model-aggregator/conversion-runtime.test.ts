import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConversionRuntimeManager } from "./conversion-runtime.js";
import { gatewayDirectory } from "../model-gateway/paths.js";
import { effectiveGatewayInstallPaths } from "../model-gateway/installation-plan.js";

const cleanups: string[] = [];

afterEach(async () => {
  while (cleanups.length) {
    const directory = cleanups.pop();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
});

async function fixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "agg-conversion-runtime-")));
  cleanups.push(root);
  const home = path.join(root, "home");
  const aggregatorDir = path.join(root, "aggregator");
  await mkdir(home, { recursive: true });
  await mkdir(aggregatorDir, { recursive: true });
  const paths = await effectiveGatewayInstallPaths(gatewayDirectory(home), home);
  await mkdir(path.dirname(paths.python), { recursive: true });
  await writeFile(paths.python, "");
  return { root, home, aggregatorDir, paths };
}

function probesFor(paths: { python: string; venv: string; litellm: string }) {
  const pythonInfo = (executable: string, prefix: string, base: string, basePrefix: string) => ({
    version: "3.12.12",
    executable,
    baseExecutable: base,
    prefix,
    basePrefix,
    pip: true,
    ensurepip: true,
    pipVersion: "24.0",
  });
  return {
    python: async (command: string) => {
      if (command === path.join(paths.venv, "bin/python")) {
        return pythonInfo(command, paths.venv, paths.python, path.dirname(paths.python));
      }
      if (command === paths.python) {
        return pythonInfo(command, path.dirname(paths.python), command, path.dirname(paths.python));
      }
      return undefined;
    },
    litellm: async (_python: string, packages: string) => {
      if (packages !== paths.litellm) return undefined;
      return {
        version: "1.113.5",
        origin: path.join(packages, "litellm", "__init__.py"),
        proxy: true,
      };
    },
    discover: async () => paths.python,
  };
}

async function makeInstalledRuntime(paths: { python: string; venv: string; litellm: string }) {
  await mkdir(path.join(paths.venv, "bin"), { recursive: true });
  await writeFile(path.join(paths.venv, "bin", "python"), "");
  await writeFile(path.join(paths.venv, "pyvenv.cfg"), "home = /usr/bin\n");
  await mkdir(path.join(paths.litellm, "litellm"), { recursive: true });
  await writeFile(path.join(paths.litellm, "litellm", "__init__.py"), "");
}

describe("aggregator conversion runtime", () => {
  it("reuses an existing Python/venv/LiteLLM install and reports it as ready", async () => {
    const config = await fixture();
    const paths = config.paths;
    await makeInstalledRuntime(paths);
    const manager = new ConversionRuntimeManager(config.home, config.aggregatorDir, {
      probes: probesFor(paths),
    });
    const summary = await manager.summary();
    expect(summary).toMatchObject({
      paths,
      interpreter: path.join(paths.venv, "bin/python"),
      ready: true,
      state: "ready",
    });
    expect(await manager.snapshotPaths()).toEqual({
      interpreter: path.join(paths.venv, "bin/python"),
      litellm: paths.litellm,
      python: paths.python,
      venv: paths.venv,
    });
    const plan = await manager.inspect(paths);
    expect(plan.canInstall).toBe(true);
    expect(plan.confirmationId).toBeUndefined();
    expect(plan.items).toHaveLength(3);
    expect(plan.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ component: "python", operation: "reuse" }),
        expect.objectContaining({ component: "venv", operation: "reuse" }),
        expect.objectContaining({ component: "litellm", operation: "reuse" }),
      ]),
    );
  });

  it("plans downloads and installation when the runtime is missing and guards confirmations", async () => {
    const config = await fixture();
    const paths = config.paths;
    const manager = new ConversionRuntimeManager(config.home, config.aggregatorDir, {
      probes: probesFor(paths),
    });
    expect(await manager.summary()).toMatchObject({ paths, ready: false, state: "missing" });
    const plan = await manager.inspect(paths);
    expect(plan.canInstall).toBe(true);
    expect(plan.confirmationId).toBeTruthy();
    const operations = Object.fromEntries(
      plan.items.map((item) => [item.component, item.operation]),
    );
    expect(operations).toMatchObject({
      python: "reuse",
      venv: "create",
      litellm: "install",
    });

    await expect(
      manager.install(plan.confirmationId!, { ...paths, venv: path.join(config.root, "other") }),
    ).rejects.toThrow(/安装路径已修改/u);
    await expect(manager.install("unknown-confirmation")).rejects.toThrow(/确认已过期或已使用/u);
    await expect(manager.install(plan.confirmationId!, paths)).rejects.toThrow(
      /确认已过期或已使用/u,
    );
  });
});
