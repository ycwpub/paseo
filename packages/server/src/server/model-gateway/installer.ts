import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  access,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { ModelGatewayInstallation } from "@getpaseo/protocol/model-gateway";
import { writePrivateFileAtomic } from "../private-files.js";
import type { GatewayRoute } from "./routes.js";

export const LITELLM_MIN_VERSION = "1.113.5";
export const MANAGED_PYTHON = "3.12.12";
const UV_VERSION = "0.9.18";
const PYTHON_CANDIDATES = [
  "/opt/homebrew/bin/python3",
  "/usr/local/bin/python3",
  "python3",
  "python3.13",
  "python3.12",
  "python3.11",
  "python3.10",
] as const;
// litellm 1.113.5 requires Python >= 3.10 and < 3.16.
const PYTHON_MIN_MINOR = 10;
const PYTHON_MAX_MINOR = 16;
const execute = promisify(execFile);
export async function runInstallerCommand(
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
) {
  // Never include raw subprocess output: it can contain credentials or index tokens.
  try {
    return await execute(command, args, { env, timeout: 900000, maxBuffer: 4 * 1024 * 1024 });
  } catch {
    throw new Error(`代理安装命令失败：${path.basename(command)} ${args[0] ?? ""}`);
  }
}
export async function findSystemPython(userHome = os.homedir()): Promise<string | undefined> {
  const versions = path.join(userHome, ".pyenv/versions");
  const installed = await readdir(versions).catch(() => []);
  const candidates = [
    ...installed
      .filter((name) => /^3\.(?:1[0-5])\./.test(name))
      .sort()
      .toReversed()
      .map((name) => path.join(versions, name, "bin/python3")),
    path.join(userHome, ".local/bin/python3.12"),
    ...PYTHON_CANDIDATES,
  ];
  for (const candidate of candidates) {
    try {
      const { stdout } = await execute(
        candidate,
        ["-I", "-B", "-c", "import sys, venv; print('%d.%d' % sys.version_info[:2])"],
        { timeout: 30000, maxBuffer: 1024 * 1024 },
      );
      const [major, minor] = stdout
        .trim()
        .split(".")
        .map((part) => Number(part));
      if (major === 3 && minor >= PYTHON_MIN_MINOR && minor < PYTHON_MAX_MINOR) return candidate;
    } catch {
      // Candidate is missing, unsupported, or lacks the venv module; try the next one.
    }
  }
  return undefined;
}
export interface GatewayRuntime {
  python: string;
  env: NodeJS.ProcessEnv;
  install(spec: string, target?: string, installer?: string): Promise<unknown>;
}
export async function installGatewayPython(
  directory: string,
  plan: ModelGatewayInstallation,
): Promise<GatewayRuntime> {
  let basePython = plan.paths.python;
  if (plan.items.find((item) => item.component === "python")?.operation === "download") {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const uv = await ensureUv(
      directory,
      plan.items.some((item) => item.component === "installer" && item.operation === "download"),
    );
    await mkdir(path.dirname(basePython), { recursive: true, mode: 0o700 });
    const staging = await mkdtemp(basePython + ".download-");
    try {
      const managed = path.join(staging, "managed");
      await runInstallerCommand(uv, ["python", "install", MANAGED_PYTHON], {
        ...process.env,
        UV_PYTHON_INSTALL_DIR: managed,
        UV_PYTHON_BIN_DIR: path.join(staging, "bin"),
        UV_CACHE_DIR: path.join(directory, "cache"),
        UV_PYTHON_PREFERENCE: "only-managed",
      });
      const names = await readdir(managed);
      const installed = names.find((name) => name.startsWith(`cpython-${MANAGED_PYTHON}-`));
      if (!installed) throw new Error("下载的 Python 目录不完整。");
      await rename(path.join(managed, installed), basePython);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    basePython = path.join(basePython, "bin/python3");
  } else {
    const { stat } = await import("node:fs/promises");
    if ((await stat(basePython)).isDirectory()) {
      const names = await readdir(path.join(basePython, "bin"));
      const executable = [
        "python3",
        "python",
        ...names
          .filter((name) => /^python3\.\d+$/.test(name))
          .sort()
          .toReversed(),
      ].find((name) => names.includes(name));
      if (!executable) throw new Error("Python 解释器不存在，请重新检查。");
      basePython = path.join(basePython, "bin", executable);
    }
  }
  const python = path.join(plan.paths.venv, "bin/python");
  const env = {
    ...process.env,
    PYTHONPATH: plan.paths.litellm,
    LITELLM_LOCAL_MODEL_COST_MAP: "True",
  };
  if (plan.items.find((item) => item.component === "venv")?.operation === "create") {
    await mkdir(path.dirname(plan.paths.venv), { recursive: true, mode: 0o700 });
    await runInstallerCommand(basePython, ["-m", "venv", plan.paths.venv], env);
  }
  return {
    python,
    env,
    install: (spec, target = plan.paths.litellm, installer = python) =>
      runInstallerCommand(
        installer,
        ["-m", "pip", "install", "--upgrade", "--target", target, spec],
        { ...env, PYTHONPATH: undefined },
      ),
  };
}
function uvAssetName(): string {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const platform = process.platform === "linux" ? "unknown-linux-musl" : "apple-darwin";
  return `uv-${arch}-${platform}.tar.gz`;
}
async function ensureUv(directory: string, allowDownload: boolean): Promise<string> {
  const uv = path.join(directory, "uv");
  try {
    await access(uv);
    return uv;
  } catch {
    if (!allowDownload) throw new Error("Python 安装工具已变化，请重新检查并确认。");
  }
  const filename = uvAssetName();
  const url = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${filename}`;
  const [archive, digest] = await Promise.all([
    fetch(url, { signal: AbortSignal.timeout(180000) }),
    fetch(url + ".sha256", { signal: AbortSignal.timeout(30000) }),
  ]);
  if (!archive.ok || !digest.ok) throw new Error("下载 Python 安装工具失败");
  const bytes = Buffer.from(await archive.arrayBuffer());
  const expected = (await digest.text()).trim().split(/\s+/)[0];
  if (!expected || createHash("sha256").update(bytes).digest("hex") !== expected)
    throw new Error("Python 安装工具校验失败");
  const file = path.join(directory, filename);
  await writeFile(file, bytes, { mode: 0o600 });
  await runInstallerCommand("/usr/bin/tar", [
    "-xzf",
    file,
    "--strip-components=1",
    "-C",
    directory,
  ]);
  await chmod(uv, 0o700);
  return uv;
}
export function meetsMinimumVersion(installed: string | undefined, minimum: string): boolean {
  if (!installed) return false;
  const parts = (value: string) =>
    value.split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0);
  const installedParts = parts(installed);
  const minimumParts = parts(minimum);
  for (let index = 0; index < Math.max(installedParts.length, minimumParts.length); index++) {
    const difference = (installedParts[index] ?? 0) - (minimumParts[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}
export interface GatewayPackageUpdate {
  commit(): Promise<void>;
  rollback(): Promise<void>;
  finish(): Promise<void>;
  cleanup(): Promise<void>;
}
async function mergePackageUpgrade(incoming: string, staging: string) {
  const entries = await readdir(incoming);
  const metadata = (name: string) =>
    name.endsWith(".dist-info") ? name.split("-")[0].toLowerCase() : undefined;
  const replaced = new Set(entries.map(metadata).filter(Boolean));
  for (const name of await readdir(staging)) {
    if (replaced.has(metadata(name)))
      await rm(path.join(staging, name), { recursive: true, force: true });
  }
  // Merge namespace packages while preserving distributions outside this upgrade.
  await cp(incoming, staging, { recursive: true });
}
async function verifyLiteLLM(python: string, packages: string) {
  const { installationProbes } = await import("./installation-plan.js");
  const installed = await installationProbes.litellm(python, packages);
  const { realpath } = await import("node:fs/promises");
  const target = await realpath(path.join(packages, "litellm"));
  if (
    !installed?.proxy ||
    !meetsMinimumVersion(installed.version, LITELLM_MIN_VERSION) ||
    !installed.origin.startsWith(target + path.sep)
  )
    throw new Error("LiteLLM 安装验证失败，请重新检查指定环境。");
}
export async function installLiteLLM(
  runtime: GatewayRuntime,
  plan: ModelGatewayInstallation,
): Promise<GatewayPackageUpdate | undefined> {
  const item = plan.items.find((component) => component.component === "litellm");
  if (item?.operation === "reuse") {
    await verifyLiteLLM(runtime.python, plan.paths.litellm);
    return;
  }
  const target = plan.paths.litellm;
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(target + ".install-");
  const backup = staging + ".previous";
  const installer = staging + ".installer";
  const incoming = staging + ".packages";
  let previousMoved = false;
  let activated = false;
  try {
    const present = await access(target).then(
      () => true,
      () => false,
    );
    if (present) await cp(target, staging, { recursive: true });
    // Bootstrap pip from bundled wheels in a temporary venv; never mutate the selected venv.
    await runInstallerCommand(runtime.python, ["-m", "venv", installer], {
      ...runtime.env,
      PYTHONPATH: undefined,
    });
    await mkdir(incoming, { mode: 0o700 });
    await runtime.install(
      `litellm[proxy]>=${LITELLM_MIN_VERSION}`,
      incoming,
      path.join(installer, "bin/python"),
    );
    await mergePackageUpgrade(incoming, staging);
    await verifyLiteLLM(runtime.python, staging);
    return {
      async commit() {
        if (present) {
          await rename(target, backup);
          previousMoved = true;
        }
        await rename(staging, target);
        activated = true;
      },
      async rollback() {
        if (activated) {
          await rm(target, { recursive: true, force: true });
          activated = false;
        }
        if (previousMoved) {
          await rename(backup, target);
          previousMoved = false;
        }
      },
      finish: () => rm(backup, { recursive: true, force: true }),
      cleanup: () => rm(staging, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  } finally {
    await Promise.all([
      rm(installer, { recursive: true, force: true }),
      rm(incoming, { recursive: true, force: true }),
    ]);
  }
}
export async function gatewayRuntimePython(directory: string) {
  const text = await readFile(path.join(directory, "runtime.json"), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  // COMPAT(modelGatewayInstallPaths): old installations use the original venv.
  if (text === undefined) return path.join(directory, "venv/bin/python");
  const runtime = JSON.parse(text) as { interpreter?: string };
  if (
    !runtime.interpreter ||
    !path.isAbsolute(runtime.interpreter) ||
    runtime.interpreter.includes(String.fromCharCode(0)) ||
    /[\r\n]/.test(runtime.interpreter)
  )
    throw new Error("代理运行路径配置无效。");
  return runtime.interpreter;
}
export async function writeGatewayConfiguration(
  directory: string,
  port: number,
  routes: GatewayRoute[],
  providerIds?: string[],
) {
  const secrets: Record<string, string> = {};
  let gatewayToken: string;
  try {
    gatewayToken = (
      JSON.parse(await readFile(path.join(directory, "credentials.json"), "utf8")) as {
        gatewayToken: string;
      }
    ).gatewayToken;
  } catch {
    gatewayToken = "sk-" + randomBytes(32).toString("hex");
  }
  const modelList = [];
  for (const [index, route] of routes.entries()) {
    const envKey = `MODEL_GATEWAY_KEY_${index}`;
    secrets[envKey] = route.apiKey;
    const prefix = route.wireApi === "messages" ? "anthropic/" : "openai/";
    modelList.push({
      model_name: route.alias,
      litellm_params: {
        model: prefix + route.model,
        // LiteLLM's Anthropic adapter appends /v1/messages itself.
        api_base:
          route.wireApi === "messages" ? route.baseUrl.replace(/\/v1\/?$/, "") : route.baseUrl,
        api_key: "os.environ/" + envKey,
        ...(route.wireApi === "chat_completions" ? { use_chat_completions_api: true } : {}),
      },
      model_info: {
        mode: route.wireApi === "responses" ? "responses" : "chat",
        ...(route.supportsVision !== undefined ? { supports_vision: route.supportsVision } : {}),
        ...(route.supportsReasoning !== undefined
          ? { supports_reasoning: route.supportsReasoning }
          : {}),
      },
    });
  }
  // Empty model_list is intentional: service lifecycle is independent of model registration.
  await writePrivateFileAtomic(path.join(directory, "routes.json"), JSON.stringify(routes));
  await writePrivateFileAtomic(
    path.join(directory, "credentials.json"),
    JSON.stringify({ gatewayToken, env: secrets }),
  );
  // JSON is valid YAML; no extra serialization dependency is needed.
  await writePrivateFileAtomic(
    path.join(directory, "config.yaml"),
    JSON.stringify(
      {
        model_list: modelList,
        general_settings: { master_key: "os.environ/MODEL_GATEWAY_TOKEN" },
        litellm_settings: {
          drop_params: false,
          set_verbose: false,
          turn_off_message_logging: true,
        },
      },
      null,
      2,
    ),
  );
  await writePrivateFileAtomic(path.join(directory, "runner.py"), gatewayRunner);
  await writePrivateFileAtomic(
    path.join(directory, "active.json"),
    JSON.stringify({
      port,
      providerIds: providerIds ?? [],
      aliases: routes.map((route) => route.alias),
    }),
  );
}
export const gatewayRunner = `import json, os, pathlib, signal, subprocess, sys
root = pathlib.Path(__file__).resolve().parent
secrets = json.loads((root / "credentials.json").read_text())
active = json.loads((root / "active.json").read_text())
runtime_file = root / "runtime.json"
runtime = json.loads(runtime_file.read_text()) if runtime_file.exists() else {}
env = dict(os.environ)
env.update(secrets["env"])
env["MODEL_GATEWAY_TOKEN"] = secrets["gatewayToken"]
env["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
env["LITELLM_LOG"] = "ERROR"
if runtime:
    env["PYTHONPATH"] = runtime["litellm"]
command = [runtime["interpreter"] if runtime else str(root / "venv/bin/python"), "-c",
    "from litellm.proxy.proxy_cli import run_server; run_server()",
    "--config", str(root / "config.yaml"), "--host", "127.0.0.1",
    "--port", str(active["port"])]
child = subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
def stop(signum, frame):
    child.send_signal(signum)
signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
redactions = [secrets["gatewayToken"]] + list(secrets["env"].values())
for line in iter(child.stdout.readline, b""):
    text = line.decode("utf-8", errors="replace")
    for value in redactions:
        if value:
            text = text.replace(value, "[redacted]")
    sys.stdout.write(text)
    sys.stdout.flush()
sys.exit(child.wait())
`;
