import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ModelGatewayInstallation } from "@getpaseo/protocol/model-gateway";
import { installLiteLLM, type GatewayRuntime } from "./installer.js";
const fixture = vi.hoisted(() => ({ exec: vi.fn(), probe: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: (...args: unknown[]) => fixture.exec(...args) }));
vi.mock("./installation-plan.js", () => ({ installationProbes: { litellm: fixture.probe } }));
let root: string;
let plan: ModelGatewayInstallation;
let runtime: GatewayRuntime;
beforeEach(async () => {
  fixture.exec.mockReset();
  fixture.probe.mockReset();
  root = await mkdtemp(path.join(os.tmpdir(), "gateway-package-"));
  const packages = path.join(root, "packages");
  await mkdir(path.join(packages, "litellm"), { recursive: true });
  await writeFile(path.join(packages, "litellm/__init__.py"), "old");
  await writeFile(path.join(packages, "unrelated"), "keep");
  plan = {
    paths: { python: "/base/python", venv: "/venv", litellm: packages },
    items: [{ component: "litellm", operation: "upgrade", path: packages }],
    canInstall: true,
  };
  fixture.exec.mockImplementation((_command, _args, _options, callback) =>
    callback(null, { stdout: "", stderr: "" }),
  );
  fixture.probe.mockImplementation(async (_python, target) => ({
    origin: await realpath(path.join(target, "litellm/__init__.py")),
    version: "1.113.5",
    proxy: true,
  }));
  runtime = {
    python: "/venv/bin/python",
    env: {},
    install: vi.fn(async (_spec, target) => {
      await mkdir(path.join(target!, "litellm"), { recursive: true });
      await writeFile(path.join(target!, "litellm/__init__.py"), "new");
    }),
  };
});
afterEach(() => rm(root, { recursive: true, force: true }));
it("validates a staged package tree before switching and rolls back its contents", async () => {
  const update = await installLiteLLM(runtime, plan);
  expect(await readFile(path.join(plan.paths.litellm, "litellm/__init__.py"), "utf8")).toBe("old");
  await update!.commit();
  expect(await readFile(path.join(plan.paths.litellm, "litellm/__init__.py"), "utf8")).toBe("new");
  expect(await readFile(path.join(plan.paths.litellm, "unrelated"), "utf8")).toBe("keep");
  await update!.rollback();
  expect(await readFile(path.join(plan.paths.litellm, "litellm/__init__.py"), "utf8")).toBe("old");
  await update!.cleanup();
});
it("preserves the old package tree when dependency installation fails", async () => {
  vi.mocked(runtime.install).mockRejectedValueOnce(new Error("network failed"));
  const error = await installLiteLLM(runtime, plan).catch((value: unknown) => value);
  expect(error).toMatchObject({ stage: "pip", message: "network failed" });
  expect(await readFile(path.join(plan.paths.litellm, "litellm/__init__.py"), "utf8")).toBe("old");
});
it("reports missing venv/ensurepip when creating the temporary installer fails", async () => {
  fixture.exec.mockImplementation((_command, _args, _options, callback) =>
    callback(
      Object.assign(new Error("Command failed"), {
        code: 1,
        stderr: "Error: Command returned non-zero exit status 1.\\nNo module named ensurepip",
      }),
    ),
  );
  const error = await installLiteLLM(runtime, plan).catch((value: unknown) => value);
  expect(error).toMatchObject({
    stage: "venv",
    exitCode: 1,
    message: "创建临时安装环境失败，请确认基础 Python 包含 venv 与 ensurepip（如 python3-venv）",
  });
  expect((error as { stderr?: string }).stderr).toContain("No module named ensurepip");
  expect(runtime.install).not.toHaveBeenCalled();
  expect(await readFile(path.join(plan.paths.litellm, "litellm/__init__.py"), "utf8")).toBe("old");
});
it("checks reusable packages without running pip or ensurepip", async () => {
  plan.items[0].operation = "reuse";
  await installLiteLLM(runtime, plan);
  expect(runtime.install).not.toHaveBeenCalled();
  expect(fixture.exec).not.toHaveBeenCalled();
});
it("rejects a reused package that changed instead of automatically reinstalling it", async () => {
  plan.items[0].operation = "reuse";
  fixture.probe.mockResolvedValueOnce({
    origin: "/other/litellm/__init__.py",
    version: "1.113.5",
    proxy: true,
  });
  await expect(installLiteLLM(runtime, plan)).rejects.toThrow(/验证失败/);
  expect(runtime.install).not.toHaveBeenCalled();
});
it("replaces upgraded distribution metadata and bootstraps pip outside the selected venv", async () => {
  await mkdir(path.join(plan.paths.litellm, "litellm-1.100.0.dist-info"));
  await mkdir(path.join(plan.paths.litellm, "unrelated-1.0.dist-info"));
  vi.mocked(runtime.install).mockImplementationOnce(async (_spec, target) => {
    await mkdir(path.join(target!, "litellm"));
    await writeFile(path.join(target!, "litellm/__init__.py"), "new");
    await mkdir(path.join(target!, "litellm-1.113.5.dist-info"));
  });
  const update = await installLiteLLM(runtime, plan);
  await update!.commit();
  const { readdir } = await import("node:fs/promises");
  const contents = await readdir(plan.paths.litellm);
  expect(contents).not.toContain("litellm-1.100.0.dist-info");
  expect(contents).toContain("litellm-1.113.5.dist-info");
  expect(contents).toContain("unrelated-1.0.dist-info");
  expect(fixture.exec.mock.calls[0][1]).toEqual([
    "-m",
    "venv",
    expect.stringContaining(".installer"),
  ]);
  expect(vi.mocked(runtime.install).mock.calls[0][2]).toContain(".installer/bin/python");
  await update!.finish();
  await update!.cleanup();
});
