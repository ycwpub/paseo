import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ModelGatewayInstallation } from "@getpaseo/protocol/model-gateway";
import {
  configuredPipIndexUrls,
  findSystemPython,
  installGatewayPython,
  pipInstallArguments,
} from "./installer.js";
import { GatewayInstallError } from "./errors.js";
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
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});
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
      "--disable-pip-version-check",
      "--no-input",
      "--timeout",
      "120",
      "--retries",
      "3",
      "litellm[proxy]>=1.113.5",
    ],
    expect.objectContaining({ env: expect.objectContaining({ PYTHONPATH: undefined }) }),
    expect.any(Function),
  );
});
it("bootstraps pip in an existing venv when the plan requests repair", async () => {
  plan.pip = { operation: "bootstrap" };
  await installGatewayPython(directory, plan);
  const python = path.join(plan.paths.venv, "bin/python");
  expect(fixture.exec.mock.calls.map((args) => args.slice(0, 2))).toEqual([
    [python, ["-m", "ensurepip", "--upgrade"]],
    [python, ["-m", "pip", "--version"]],
  ]);
});
it("explains missing ensurepip when bootstrapping an existing venv fails", async () => {
  plan.pip = { operation: "bootstrap" };
  fixture.exec.mockImplementation((_command, _args, _options, callback) =>
    callback(
      Object.assign(new Error("Command failed"), {
        code: 1,
        stderr: "No module named ensurepip",
      }),
    ),
  );
  const error = await installGatewayPython(directory, plan).catch((value: unknown) => value);
  expect(error).toBeInstanceOf(GatewayInstallError);
  expect(error).toMatchObject({ stage: "pip", exitCode: 1 });
  expect((error as GatewayInstallError).message).toContain("ensurepip");
  expect((error as GatewayInstallError).stderr).toContain("No module named ensurepip");
});
it("configures pip timeouts, retries and mirror fallbacks from environment", () => {
  expect(
    pipInstallArguments(
      "litellm",
      "/target",
      { PASEO_MODEL_GATEWAY_PIP_TIMEOUT: "45", PASEO_MODEL_GATEWAY_PIP_RETRIES: "5" },
      "https://mirror.example/simple",
    ),
  ).toEqual([
    "-m",
    "pip",
    "install",
    "--upgrade",
    "--target",
    "/target",
    "--disable-pip-version-check",
    "--no-input",
    "--timeout",
    "45",
    "--retries",
    "5",
    "--index-url",
    "https://mirror.example/simple",
    "litellm",
  ]);
  expect(
    configuredPipIndexUrls({
      PASEO_MODEL_GATEWAY_PIP_INDEX_URLS:
        "https://a.example/simple, https://b.example/simple https://a.example/simple",
    }),
  ).toEqual(["https://a.example/simple", "https://b.example/simple"]);
  expect(() =>
    configuredPipIndexUrls({ PASEO_MODEL_GATEWAY_PIP_INDEX_URLS: "ftp://mirror.example" }),
  ).toThrow(/http/);
});
it("retries pip without inherited proxy settings after a CONNECT proxy failure", async () => {
  vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:9");
  let calls = 0;
  fixture.exec.mockImplementation((_command, _args, _options, callback) => {
    calls++;
    if (calls === 1) {
      callback(
        Object.assign(new Error("Command failed"), {
          code: 1,
          stderr:
            "ERROR: ProxyError('Cannot connect to proxy.', OSError('Tunnel connection failed: 400 Bad Request'))",
        }),
      );
      return;
    }
    callback(null, { stdout: "", stderr: "" });
  });
  const runtime = await installGatewayPython(directory, plan);
  await runtime.install("litellm", "/target", "/installer/python");
  expect(fixture.exec).toHaveBeenCalledTimes(2);
  expect(fixture.exec.mock.calls[0][2].env.HTTPS_PROXY).toBe("http://127.0.0.1:9");
  expect(fixture.exec.mock.calls[1][2].env.HTTPS_PROXY).toBeUndefined();
  expect(fixture.exec.mock.calls[1][2].env.NO_PROXY).toBe("*");
});
it("falls back across configured pip mirrors", async () => {
  vi.stubEnv(
    "PASEO_MODEL_GATEWAY_PIP_INDEX_URLS",
    "https://mirror1.example/simple,https://mirror2.example/simple",
  );
  let calls = 0;
  fixture.exec.mockImplementation((_command, _args, _options, callback) => {
    calls++;
    if (calls === 1) {
      callback(
        Object.assign(new Error("Command failed"), {
          code: 1,
          stderr: "ERROR: Could not find a version that satisfies the requirement (HTTP 403)",
        }),
      );
      return;
    }
    callback(null, { stdout: "", stderr: "" });
  });
  const runtime = await installGatewayPython(directory, plan);
  await runtime.install("litellm", "/target", "/installer/python");
  expect(fixture.exec).toHaveBeenCalledTimes(2);
  expect(fixture.exec.mock.calls[0][1]).toContain("https://mirror1.example/simple");
  expect(fixture.exec.mock.calls[1][1]).toContain("https://mirror2.example/simple");
});
it("preserves sanitized stderr, exit code and cause from failed pip commands", async () => {
  fixture.exec.mockImplementation((_command, _args, _options, callback) =>
    callback(
      Object.assign(new Error("Command failed"), {
        code: 1,
        stderr:
          "ERROR: token=super-secret-value https://user:pass@mirror.example/simple Authorization: Bearer abcdefgh12345678",
      }),
    ),
  );
  const runtime = await installGatewayPython(directory, plan);
  const error = await runtime
    .install("litellm", "/target", "/installer/python")
    .catch((value: unknown) => value);
  expect(error).toBeInstanceOf(GatewayInstallError);
  expect(error).toMatchObject({
    stage: "pip",
    exitCode: 1,
    message: "LiteLLM 依赖下载安装失败，请检查网络、pip 源或代理设置",
  });
  const failure = error as GatewayInstallError;
  expect(failure.stderr).toContain("token=[REDACTED]");
  expect(failure.stderr).toContain("https://[REDACTED]@mirror.example/simple");
  expect(failure.stderr).not.toContain("super-secret-value");
  expect(failure.stderr).not.toContain("user:pass");
  expect(failure.stderr).not.toContain("abcdefgh12345678");
  expect(failure.cause).toBeInstanceOf(Error);
});
