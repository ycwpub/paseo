import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { resolveArkCredential } from "../ark/ark-credentials.js";
import { writePrivateFileAtomic } from "../private-files.js";
import { gatewayAlias } from "./paths.js";

export const LITELLM_MIN_VERSION = "1.113.5";
const MANAGED_PYTHON = "3.12.12";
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
export async function findSystemPython(): Promise<string | undefined> {
  for (const candidate of PYTHON_CANDIDATES) {
    try {
      const { stdout } = await execute(
        candidate,
        ["-c", "import sys, venv; print('%d.%d' % sys.version_info[:2])"],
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
interface GatewayRuntime {
  python: string;
  env: NodeJS.ProcessEnv;
  install(spec: string): Promise<unknown>;
}
async function pathExists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false,
  );
}
export async function installGatewayPython(directory: string): Promise<GatewayRuntime> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const venv = path.join(directory, "venv");
  const python = path.join(venv, "bin", "python");
  const systemPython = await findSystemPython();
  if (systemPython) {
    const env = { ...process.env };
    if (!(await pathExists(python)))
      await runInstallerCommand(systemPython, ["-m", "venv", venv], env);
    return {
      python,
      env,
      install: (spec) => runInstallerCommand(python, ["-m", "pip", "install", spec], env),
    };
  }
  const uv = await ensureUv(directory);
  const env = {
    ...process.env,
    UV_PYTHON_INSTALL_DIR: path.join(directory, "python"),
    UV_CACHE_DIR: path.join(directory, "cache"),
    UV_PYTHON_PREFERENCE: "only-managed",
  };
  await runInstallerCommand(uv, ["python", "install", MANAGED_PYTHON], env);
  if (!(await pathExists(python)))
    await runInstallerCommand(uv, ["venv", "--python", MANAGED_PYTHON, venv], env);
  return {
    python,
    env,
    install: (spec) => runInstallerCommand(uv, ["pip", "install", "--python", python, spec], env),
  };
}
function uvAssetName(): string {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const platform = process.platform === "linux" ? "unknown-linux-musl" : "apple-darwin";
  return `uv-${arch}-${platform}.tar.gz`;
}
async function ensureUv(directory: string): Promise<string> {
  const uv = path.join(directory, "uv");
  try {
    await access(uv);
    return uv;
  } catch {
    // Download below.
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
async function installedLitellmVersion(
  python: string,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  try {
    const { stdout } = await execute(
      python,
      [
        "-c",
        "from importlib.metadata import version; from litellm.proxy.proxy_cli import run_server; print(version('litellm'))",
      ],
      { env, timeout: 120000, maxBuffer: 1024 * 1024 },
    );
    return stdout.trim();
  } catch {
    return undefined;
  }
}
export async function installLiteLLM(runtime: GatewayRuntime) {
  const installed = await installedLitellmVersion(runtime.python, runtime.env);
  if (meetsMinimumVersion(installed, LITELLM_MIN_VERSION)) return;
  await runtime.install(`litellm[proxy]>=${LITELLM_MIN_VERSION}`);
  await runInstallerCommand(
    runtime.python,
    ["-c", "from litellm.proxy.proxy_cli import run_server"],
    runtime.env,
  );
}
export async function writeGatewayConfiguration(
  directory: string,
  port: number,
  providers: ArkConnection[],
  credential = resolveArkCredential,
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
  for (const [index, provider] of providers.entries()) {
    const key = await credential(provider.api_key);
    if (!key.value) throw new Error(`找不到提供方 API Key 环境变量：${provider.api_key}`);
    const envKey = `MODEL_GATEWAY_KEY_${index}`;
    secrets[envKey] = key.value;
    const prefix = provider.wire_api === "messages" ? "anthropic/" : "openai/";
    for (const model of Object.values(normalizeArkConnection(provider).models)) {
      modelList.push({
        model_name: gatewayAlias(provider.id, model.endpoint),
        litellm_params: {
          model: prefix + model.endpoint,
          // LiteLLM's Anthropic adapter appends /v1/messages itself.
          api_base:
            provider.wire_api === "messages"
              ? provider.base_url.replace(/\/v1\/?$/, "")
              : provider.base_url,
          api_key: "os.environ/" + envKey,
          ...(provider.wire_api === "chat_completions" ? { use_chat_completions_api: true } : {}),
        },
        model_info: { mode: provider.wire_api === "responses" ? "responses" : "chat" },
      });
    }
  }
  if (!modelList.length) throw new Error("所选提供方没有模型，请先添加模型。");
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
    JSON.stringify({ port, providerIds: providers.map((p) => p.id) }),
  );
}
export const gatewayRunner =
  'import json, os, pathlib, signal, subprocess, sys\nroot = pathlib.Path(__file__).resolve().parent\nsecrets = json.loads((root / "credentials.json").read_text())\nactive = json.loads((root / "active.json").read_text())\nenv = dict(os.environ)\nenv.update(secrets["env"])\nenv["MODEL_GATEWAY_TOKEN"] = secrets["gatewayToken"]\nenv["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"\nenv["LITELLM_LOG"] = "ERROR"\ncommand = [str(root / "venv/bin/python"), "-c",\n    "from litellm.proxy.proxy_cli import run_server; run_server()",\n    "--config", str(root / "config.yaml"), "--host", "127.0.0.1",\n    "--port", str(active["port"])]\nchild = subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)\ndef stop(signum, frame):\n    child.send_signal(signum)\nsignal.signal(signal.SIGTERM, stop)\nsignal.signal(signal.SIGINT, stop)\nredactions = [secrets["gatewayToken"]] + list(secrets["env"].values())\nfor line in iter(child.stdout.readline, b""):\n    text = line.decode("utf-8", errors="replace")\n    for value in redactions:\n        if value:\n            text = text.replace(value, "[redacted]")\n    sys.stdout.write(text)\n    sys.stdout.flush()\nsys.exit(child.wait())\n';
