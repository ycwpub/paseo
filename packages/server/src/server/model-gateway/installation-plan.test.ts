import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  effectiveGatewayInstallPaths,
  inspectGatewayInstallation,
  type InstallationProbes,
} from "./installation-plan.js";

let home: string;
let directory: string;
let probes: InstallationProbes;
beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "gateway-plan-"));
  directory = path.join(home, "gateway");
  probes = {
    python: vi.fn().mockResolvedValue(undefined),
    litellm: vi.fn().mockResolvedValue(undefined),
    discover: vi.fn().mockResolvedValue(undefined),
  };
});
afterEach(() => rm(home, { recursive: true, force: true }));
const inspect = (paths = {}) =>
  inspectGatewayInstallation({ userHome: home, directory, paths, probes });
async function environment() {
  const base = path.join(home, "python/bin/python3");
  const venv = path.join(home, "existing venv");
  await mkdir(path.dirname(base), { recursive: true });
  await writeFile(base, "python");
  await mkdir(path.join(venv, "bin"), { recursive: true });
  await writeFile(path.join(venv, "pyvenv.cfg"), "home = python");
  await writeFile(path.join(venv, "bin/python"), "venv");
  vi.mocked(probes.python).mockImplementation(async (python) => ({
    version: "3.12.12",
    executable: python,
    baseExecutable: base,
    prefix: python.startsWith(venv) ? venv : path.join(home, "python"),
    basePrefix: path.join(home, "python"),
  }));
  return { base, venv };
}
it("defaults missing Python to user pyenv and performs only read-only probes", async () => {
  const plan = await inspect();
  expect(plan.canInstall).toBe(true);
  expect(plan.paths).toEqual({
    python: path.join(home, ".pyenv/versions/3.12.12"),
    venv: path.join(directory, "venv"),
    litellm: path.join(directory, "venv/lib/python3.12/site-packages"),
  });
  expect(plan.items.map((item) => [item.component, item.operation])).toEqual([
    ["python", "download"],
    ["installer", "download"],
    ["venv", "create"],
    ["litellm", "install"],
  ]);
  const { access } = await import("node:fs/promises");
  await expect(access(directory)).rejects.toThrow();
});
it("expands custom paths and retains a missing exact install destination", async () => {
  const plan = await inspect({
    python: "~/custom python",
    venv: "~/custom venv",
    litellm: "~/packages",
  });
  expect(plan.paths.python).toBe(path.join(home, "custom python"));
  expect(plan.paths.venv).toBe(path.join(home, "custom venv"));
  expect(plan.paths.litellm).toBe(path.join(home, "packages"));
  expect(probes.discover).not.toHaveBeenCalled();
});
it("reuses an explicitly selected interpreter, venv and importable package", async () => {
  const { base, venv } = await environment();
  const packages = path.join(home, "packages");
  await mkdir(path.join(packages, "litellm"), { recursive: true });
  await writeFile(path.join(packages, "litellm/__init__.py"), "");
  vi.mocked(probes.litellm).mockResolvedValue({
    version: "1.113.5",
    origin: path.join(packages, "litellm/__init__.py"),
    proxy: true,
  });
  const plan = await inspect({ python: base, venv, litellm: path.join(packages, "litellm") });
  expect(plan.canInstall).toBe(true);
  expect(plan.items.every((item) => item.operation === "reuse")).toBe(true);
  expect(plan.paths.litellm).toBe(packages);
  expect(probes.litellm).toHaveBeenCalledWith(path.join(venv, "bin/python"), packages);
});
it("discovers the base interpreter of an existing selected venv", async () => {
  const { base, venv } = await environment();
  const plan = await inspect({ venv });
  expect(plan.paths.python).toBe(base);
  expect(plan.items.find((item) => item.component === "venv")?.operation).toBe("reuse");
  expect(probes.discover).not.toHaveBeenCalled();
});
it("rejects an invalid explicit interpreter without fallback", async () => {
  const python = path.join(home, "broken");
  await writeFile(python, "invalid");
  const plan = await inspect({ python });
  expect(plan.canInstall).toBe(false);
  expect(plan.items[0].error).toMatch(/Python/);
  expect(probes.discover).not.toHaveBeenCalled();
});
it("rejects occupied invalid venv paths", async () => {
  const venv = path.join(home, "wrong");
  await mkdir(venv);
  await writeFile(path.join(venv, "important"), "keep");
  const plan = await inspect({ venv });
  expect(plan.canInstall).toBe(false);
  expect(plan.items.find((item) => item.component === "venv")?.error).toMatch(/venv/);
});
it("rejects conflicting base interpreters", async () => {
  const { base, venv } = await environment();
  const other = path.join(home, "other");
  await writeFile(other, "python");
  vi.mocked(probes.python).mockImplementation(async (python) => ({
    version: "3.12.12",
    executable: python,
    baseExecutable: python === other ? other : base,
    prefix: python.startsWith(venv) ? venv : home,
    basePrefix: home,
  }));
  const plan = await inspect({ python: other, venv });
  expect(plan.canInstall).toBe(false);
  expect(plan.items.find((item) => item.component === "venv")?.error).toMatch(/冲突/);
});
it("blocks packages from a different origin or with missing proxy dependencies", async () => {
  const { base, venv } = await environment();
  const packages = path.join(home, "packages");
  await mkdir(path.join(packages, "litellm"), { recursive: true });
  await writeFile(path.join(packages, "litellm/__init__.py"), "");
  for (const result of [
    { version: "1.113.5", origin: "/other/litellm/__init__.py", proxy: true },
    { version: "1.113.5", origin: path.join(packages, "litellm/__init__.py"), proxy: false },
  ]) {
    vi.mocked(probes.litellm).mockResolvedValue(result);
    const plan = await inspect({ python: base, venv, litellm: packages });
    expect(plan.canInstall).toBe(false);
    expect(plan.items.find((item) => item.component === "litellm")?.error).toBeTruthy();
  }
});
it("lists an upgrade for a verified older package", async () => {
  const { base, venv } = await environment();
  const packages = path.join(home, "packages");
  await mkdir(path.join(packages, "litellm"), { recursive: true });
  await writeFile(path.join(packages, "litellm/__init__.py"), "");
  vi.mocked(probes.litellm).mockResolvedValue({
    version: "1.100.0",
    origin: path.join(packages, "litellm/__init__.py"),
    proxy: true,
  });
  const plan = await inspect({ python: base, venv, litellm: packages });
  expect(plan.canInstall).toBe(true);
  expect(plan.items.find((item) => item.component === "litellm")?.operation).toBe("upgrade");
});
it("checks and reuses an existing package when a new venv will be created", async () => {
  const { base } = await environment();
  const packages = path.join(home, "packages");
  await mkdir(path.join(packages, "litellm"), { recursive: true });
  await writeFile(path.join(packages, "litellm/__init__.py"), "");
  vi.mocked(probes.litellm).mockResolvedValue({
    version: "1.113.5",
    origin: path.join(packages, "litellm/__init__.py"),
    proxy: true,
  });
  const plan = await inspect({
    python: base,
    venv: path.join(home, "new venv"),
    litellm: packages,
  });
  expect(plan.canInstall).toBe(true);
  expect(plan.items.find((item) => item.component === "litellm")?.operation).toBe("reuse");
  expect(probes.litellm).toHaveBeenCalledWith(base, packages, true);
});
it("rejects a dangling installer symlink rather than authorizing an unlisted download", async () => {
  const { symlink } = await import("node:fs/promises");
  await mkdir(directory);
  await symlink(path.join(home, "missing uv"), path.join(directory, "uv"));
  const plan = await inspect();
  expect(plan.canInstall).toBe(false);
  expect(plan.items.find((item) => item.component === "installer")).toMatchObject({
    operation: "reuse",
    error: expect.any(String),
  });
});
it("plans to reuse pip in a healthy existing venv", async () => {
  const { base, venv } = await environment();
  const packages = path.join(home, "packages");
  await mkdir(path.join(packages, "litellm"), { recursive: true });
  await writeFile(path.join(packages, "litellm/__init__.py"), "");
  vi.mocked(probes.litellm).mockResolvedValue({
    version: "1.113.5",
    origin: path.join(packages, "litellm/__init__.py"),
    proxy: true,
  });
  vi.mocked(probes.python).mockImplementation(async (python) => ({
    version: "3.12.12",
    executable: python,
    baseExecutable: base,
    prefix: python.startsWith(venv) ? venv : path.join(home, "python"),
    basePrefix: path.join(home, "python"),
    pip: true,
    ensurepip: true,
    pipVersion: "24.3.1",
  }));
  const plan = await inspect({ python: base, venv, litellm: packages });
  expect(plan.canInstall).toBe(true);
  expect(plan.pip).toEqual({ operation: "reuse", version: "24.3.1" });
});
it("plans to bootstrap pip in an existing venv when ensurepip is available", async () => {
  const { base, venv } = await environment();
  const packages = path.join(home, "packages");
  await mkdir(path.join(packages, "litellm"), { recursive: true });
  await writeFile(path.join(packages, "litellm/__init__.py"), "");
  vi.mocked(probes.litellm).mockResolvedValue({
    version: "1.113.5",
    origin: path.join(packages, "litellm/__init__.py"),
    proxy: true,
  });
  vi.mocked(probes.python).mockImplementation(async (python) => ({
    version: "3.12.12",
    executable: python,
    baseExecutable: base,
    prefix: python.startsWith(venv) ? venv : path.join(home, "python"),
    basePrefix: path.join(home, "python"),
    pip: false,
    ensurepip: true,
  }));
  const plan = await inspect({ python: base, venv, litellm: packages });
  expect(plan.canInstall).toBe(true);
  expect(plan.pip).toEqual({ operation: "bootstrap" });
});
it("blocks an existing venv that lacks both pip and ensurepip", async () => {
  const { base, venv } = await environment();
  const packages = path.join(home, "packages");
  await mkdir(path.join(packages, "litellm"), { recursive: true });
  await writeFile(path.join(packages, "litellm/__init__.py"), "");
  vi.mocked(probes.litellm).mockResolvedValue({
    version: "1.113.5",
    origin: path.join(packages, "litellm/__init__.py"),
    proxy: true,
  });
  vi.mocked(probes.python).mockImplementation(async (python) => ({
    version: "3.12.12",
    executable: python,
    baseExecutable: base,
    prefix: python.startsWith(venv) ? venv : path.join(home, "python"),
    basePrefix: path.join(home, "python"),
    pip: false,
    ensurepip: false,
  }));
  const plan = await inspect({ python: base, venv, litellm: packages });
  expect(plan.canInstall).toBe(false);
  expect(plan.pip).toMatchObject({
    operation: "unavailable",
    error: expect.stringMatching(/pip.*ensurepip/),
  });
});
it("reports default effective paths before an installation exists", async () => {
  expect(await effectiveGatewayInstallPaths(directory, home)).toEqual({
    python: path.join(home, ".pyenv/versions/3.12.12"),
    venv: path.join(directory, "venv"),
    litellm: path.join(directory, "venv/lib/python3.12/site-packages"),
  });
});
it("reports saved runtime paths and normalizes the LiteLLM package directory", async () => {
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "runtime.json"),
    JSON.stringify({
      python: "/custom/python/bin/python3",
      venv: "/custom/venv",
      litellm: "/custom/packages/litellm",
    }),
  );
  expect(await effectiveGatewayInstallPaths(directory, home)).toEqual({
    python: "/custom/python/bin/python3",
    venv: "/custom/venv",
    litellm: "/custom/packages",
  });
});
it("derives effective paths for legacy venv installations without runtime.json", async () => {
  const venv = path.join(directory, "venv");
  await mkdir(venv, { recursive: true });
  await writeFile(
    path.join(venv, "pyvenv.cfg"),
    "home = /legacy/python/bin\nexecutable = /legacy/python/bin/python3.12\nversion = 3.12.12\n",
  );
  expect(await effectiveGatewayInstallPaths(directory, home)).toEqual({
    python: "/legacy/python/bin/python3.12",
    venv,
    litellm: path.join(venv, "lib/python3.12/site-packages"),
  });
});
it("blocks creating a venv from a Python without ensurepip", async () => {
  const base = path.join(home, "python/bin/python3");
  await mkdir(path.dirname(base), { recursive: true });
  await writeFile(base, "python");
  vi.mocked(probes.python).mockResolvedValue({
    version: "3.12.12",
    executable: base,
    baseExecutable: base,
    prefix: path.join(home, "python"),
    basePrefix: path.join(home, "python"),
    pip: false,
    ensurepip: false,
  });
  const plan = await inspect({ python: base });
  expect(plan.canInstall).toBe(false);
  expect(plan.items.find((item) => item.component === "venv")?.error).toMatch(/ensurepip/);
  expect(plan.pip).toMatchObject({ operation: "unavailable" });
});
