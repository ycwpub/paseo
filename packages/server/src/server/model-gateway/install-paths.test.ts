import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ModelGatewayInstallation } from "@getpaseo/protocol/model-gateway";
import { findSystemPython, installGatewayPython } from "./installer.js";
const fixture = vi.hoisted(() => ({ exec: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: (...args: unknown[]) => fixture.exec(...args) }));
let root: string;
let directory: string;
let plan: ModelGatewayInstallation;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "gateway-execution-"));
  directory = path.join(root, "gateway");
  plan = {
    paths: {
      python: path.join(root, "base/bin/python3"),
      venv: path.join(root, "custom venv"),
      litellm: path.join(root, "custom packages"),
    },
    canInstall: true,
    items: [
      { component: "python", operation: "reuse", path: path.join(root, "base/bin/python3") },
      { component: "venv", operation: "reuse", path: path.join(root, "custom venv") },
      { component: "litellm", operation: "reuse", path: path.join(root, "custom packages") },
    ],
  };
  await mkdir(path.dirname(plan.paths.python), { recursive: true });
  await writeFile(plan.paths.python, "base");
  fixture.exec.mockReset();
  fixture.exec.mockImplementation((_command, _args, _options, callback) =>
    callback(null, { stdout: "", stderr: "" }),
  );
});
afterEach(() => rm(root, { recursive: true, force: true }));
it("uses the approved custom venv and package path without recreating dependencies", async () => {
  const runtime = await installGatewayPython(directory, plan);
  expect(runtime.python).toBe(path.join(plan.paths.venv, "bin/python"));
  expect(runtime.env.PYTHONPATH).toBe(plan.paths.litellm);
  expect(fixture.exec).not.toHaveBeenCalled();
});
it("creates exactly the approved venv with the selected base interpreter", async () => {
  plan.items[1].operation = "create";
  await installGatewayPython(directory, plan);
  expect(fixture.exec).toHaveBeenCalledWith(
    plan.paths.python,
    ["-m", "venv", plan.paths.venv],
    expect.any(Object),
    expect.any(Function),
  );
});
it("downloads Python to a staging directory then moves it to the approved pyenv target", async () => {
  const target = path.join(root, ".pyenv/versions/3.12.12");
  plan.paths.python = target;
  plan.items[0] = { component: "python", operation: "download", path: target };
  plan.items[1].operation = "create";
  await mkdir(directory);
  await writeFile(path.join(directory, "uv"), "uv");
  fixture.exec.mockImplementation((command, _args, options, callback) => {
    if (command !== path.join(directory, "uv")) return callback(null, { stdout: "", stderr: "" });
    void (async () => {
      const bin = path.join(options.env.UV_PYTHON_INSTALL_DIR, "cpython-3.12.12-test", "bin");
      await mkdir(bin, { recursive: true });
      await writeFile(path.join(bin, "python3"), "downloaded");
      callback(null, { stdout: "", stderr: "" });
    })();
  });
  await installGatewayPython(directory, plan);
  expect(await readFile(path.join(target, "bin/python3"), "utf8")).toBe("downloaded");
  expect(fixture.exec.mock.calls[0][2].env.UV_PYTHON_INSTALL_DIR).not.toContain(
    path.join(directory, "python"),
  );
  expect(fixture.exec.mock.calls[0][2].env.UV_PYTHON_BIN_DIR).toContain(".download-");
  expect(fixture.exec.mock.calls.at(-1)?.slice(0, 2)).toEqual([
    path.join(target, "bin/python3"),
    ["-m", "venv", plan.paths.venv],
  ]);
});
it("discovers compatible pyenv versions outside PATH without downloading another Python", async () => {
  const python = path.join(root, ".pyenv/versions/3.11.9/bin/python3");
  await mkdir(path.dirname(python), { recursive: true });
  await writeFile(python, "python");
  fixture.exec.mockImplementation((_command, _args, _options, callback) =>
    callback(null, { stdout: "3.11", stderr: "" }),
  );
  expect(await findSystemPython(root)).toBe(python);
  expect(fixture.exec.mock.calls[0][1]).toContain("-B");
});
it("uses isolated pip with the approved target and no inherited package search path", async () => {
  const runtime = await installGatewayPython(directory, plan);
  await runtime.install(
    "litellm[proxy]>=1.113.5",
    "/staged packages",
    "/temporary installer/bin/python",
  );
  expect(fixture.exec).toHaveBeenCalledWith(
    "/temporary installer/bin/python",
    [
      "-m",
      "pip",
      "install",
      "--upgrade",
      "--target",
      "/staged packages",
      "litellm[proxy]>=1.113.5",
    ],
    expect.objectContaining({ env: expect.objectContaining({ PYTHONPATH: undefined }) }),
    expect.any(Function),
  );
});
