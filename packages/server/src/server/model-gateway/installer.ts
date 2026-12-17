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
import {
  GatewayInstallError,
  asGatewayInstallError,
  gatewayCommandError,
  sanitizeDiagnostic,
  type GatewayFailureStage,
} from "./errors.js";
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
const DEFAULT_PIP_SOCKET_TIMEOUT_SECONDS = 120;
const DEFAULT_PIP_RETRIES = 3;
const PIP_INSTALL_TIMEOUT_MS = 30 * 60_000;
const PROXY_ENV_KEYS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
] as const;
export interface InstallerCommandOptions {
  stage?: GatewayFailureStage;
  failureMessage?: string;
  timeoutMs?: number;
}
export async function runInstallerCommand(
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
  options: InstallerCommandOptions = {},
) {
  // Keep sanitized stderr, exit code and cause so the UI can explain the failing stage.
  try {
    return await execute(command, args, {
      env,
      timeout: options.timeoutMs ?? 900_000,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (error) {
    throw gatewayCommandError(command, args, error, {
      stage: options.stage ?? "python",
      message: options.failureMessage,
    });
  }
}
function positiveInteger(value: string | undefined, fallback: number, minimum: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= minimum ? parsed : fallback;
}
export function configuredPipIndexUrls(env: NodeJS.ProcessEnv = process.env): string[] | undefined {
  const raw = (
    env.PASEO_MODEL_GATEWAY_PIP_INDEX_URLS ??
    env.PASEO_MODEL_GATEWAY_PIP_INDEX_URL ??
    ""
  ).trim();
  if (!raw) return undefined;
  const urls = [...new Set(raw.split(/[\s,]+/).filter(Boolean))];
  for (const url of urls) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new GatewayInstallError(
        "pip 镜像地址格式无效，请检查 PASEO_MODEL_GATEWAY_PIP_INDEX_URLS。",
        { stage: "pip", detail: sanitizeDiagnostic(url, [], 500) },
      );
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new GatewayInstallError("pip 镜像地址必须使用 http 或 https。", {
        stage: "pip",
        detail: sanitizeDiagnostic(url, [], 500),
      });
    }
  }
  return urls;
}
export function pipInstallArguments(
  spec: string,
  target: string,
  env: NodeJS.ProcessEnv = process.env,
  indexUrl?: string,
): string[] {
  const timeout = positiveInteger(
    env.PASEO_MODEL_GATEWAY_PIP_TIMEOUT,
    DEFAULT_PIP_SOCKET_TIMEOUT_SECONDS,
    1,
  );
  const retries = positiveInteger(env.PASEO_MODEL_GATEWAY_PIP_RETRIES, DEFAULT_PIP_RETRIES, 0);
  return [
    "-m",
    "pip",
    "install",
    "--upgrade",
    "--target",
    target,
    "--disable-pip-version-check",
    "--no-input",
    "--timeout",
    String(timeout),
    "--retries",
    String(retries),
    ...(indexUrl ? ["--index-url", indexUrl] : []),
    spec,
  ];
}
function displayIndexUrl(url: string | undefined): string {
  if (!url) return "pip 默认源";
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return "pip 镜像";
  }
}
function withoutProxyEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  for (const key of PROXY_ENV_KEYS) delete next[key];
  next.NO_PROXY = "*";
  next.no_proxy = "*";
  return next;
}
function isProxyFailure(text: string): boolean {
  return /ProxyError|CONNECT tunnel failed|Tunnel connection failed|Proxy Authentication Required|Unable to connect to proxy|CONNECT.*(?:400|407)|proxy.*(?:400|407)/i.test(
    text,
  );
}
function isIndexFailure(text: string): boolean {
  return /ProxyError|CONNECT tunnel failed|Tunnel connection failed|Proxy Authentication Required|Unable to connect to proxy|timed out|timeout|ConnectionError|NewConnectionError|Max retries exceeded|ReadTimeout|ConnectTimeout|SSLError|SSL:|Could not find a version|No matching distribution|network|HTTP.*(?:403|404|5\d\d)|status code (?:403|404|5\d\d)/i.test(
    text,
  );
}
function failureText(failure: GatewayInstallError): string {
  return `${failure.message}\n${failure.detail ?? ""}\n${failure.stderr ?? ""}`;
}
type PipAttempt = (
  indexUrl: string | undefined,
  runEnv: NodeJS.ProcessEnv,
  mode: string,
) => Promise<unknown>;
async function attemptPipIndex(
  run: PipAttempt,
  indexUrl: string | undefined,
  env: NodeJS.ProcessEnv,
): Promise<{ ok: true; result: unknown } | { ok: false; retryNext: boolean }> {
  let failure: GatewayInstallError;
  try {
    return { ok: true, result: await run(indexUrl, env, "继承代理设置") };
  } catch (error) {
    failure = asGatewayInstallError(error, "pip");
  }
  if (!isProxyFailure(failureText(failure))) {
    return { ok: false, retryNext: isIndexFailure(failureText(failure)) };
  }
  try {
    return { ok: true, result: await run(indexUrl, withoutProxyEnv(env), "绕过代理") };
  } catch (error) {
    const direct = asGatewayInstallError(error, "pip");
    return { ok: false, retryNext: isIndexFailure(failureText(direct)) };
  }
}
async function installWithPip(
  env: NodeJS.ProcessEnv,
  spec: string,
  target: string,
  installer: string,
) {
  const indexes = configuredPipIndexUrls(env) ?? [undefined];
  const failures: string[] = [];
  let lastError: GatewayInstallError | undefined;
  const run: PipAttempt = async (indexUrl, runEnv, mode) => {
    const label = displayIndexUrl(indexUrl);
    try {
      return await runInstallerCommand(
        installer,
        pipInstallArguments(spec, target, env, indexUrl),
        { ...runEnv, PYTHONPATH: undefined },
        {
          stage: "pip",
          timeoutMs: PIP_INSTALL_TIMEOUT_MS,
          failureMessage: "LiteLLM 依赖下载安装失败，请检查网络、pip 源或代理设置",
        },
      );
    } catch (error) {
      const failure = asGatewayInstallError(error, "pip");
      lastError = failure;
      failures.push(
        `[${label} / ${mode}] ${failure.message}${failure.detail ? `\n${failure.detail}` : ""}`,
      );
      throw failure;
    }
  };
  for (const indexUrl of indexes) {
    const outcome = await attemptPipIndex(run, indexUrl, env);
    if (outcome.ok) return outcome.result;
    if (!outcome.retryNext) break;
  }
  const message = lastError?.message ?? "LiteLLM 依赖下载安装失败，请检查网络、pip 源或代理设置";
  const detail = failures.join("\n\n");
  throw new GatewayInstallError(message, {
    stage: "pip",
    detail: sanitizeDiagnostic(detail, [], 12_000),
    command: lastError?.command,
    exitCode: lastError?.exitCode,
    signal: lastError?.signal,
    stderr: lastError?.stderr,
    cause: lastError?.cause ?? lastError,
  });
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
        ["-I", "-B", "-c", "import sys, venv, ensurepip; print('%d.%d' % sys.version_info[:2])"],
        { timeout: 30000, maxBuffer: 1024 * 1024 },
      );
      const [major, minor] = stdout
        .trim()
        .split(".")
        .map((part) => Number(part));
      if (major === 3 && minor >= PYTHON_MIN_MINOR && minor < PYTHON_MAX_MINOR) return candidate;
    } catch {
      // Candidate is missing, unsupported, or lacks venv/ensurepip; try the next one.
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
      await runInstallerCommand(
        uv,
        ["python", "install", MANAGED_PYTHON],
        {
          ...process.env,
          UV_PYTHON_INSTALL_DIR: managed,
          UV_PYTHON_BIN_DIR: path.join(staging, "bin"),
          UV_CACHE_DIR: path.join(directory, "cache"),
          UV_PYTHON_PREFERENCE: "only-managed",
        },
        { stage: "python", failureMessage: "下载或安装 Python 失败，请检查网络或代理设置" },
      );
      const names = await readdir(managed);
      const installed = names.find((name) => name.startsWith(`cpython-${MANAGED_PYTHON}-`));
      if (!installed) {
        throw new GatewayInstallError("下载的 Python 目录不完整，请重新检查并重试。", {
          stage: "python",
        });
      }
      await rename(path.join(managed, installed), basePython);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    basePython = path.join(basePython, "bin/python3");
  } else {
    const { stat } = await import("node:fs/promises");
    const info = await stat(basePython).catch((error: unknown) => {
      throw new GatewayInstallError("Python 解释器不存在，请重新检查。", {
        stage: "python",
        cause: error,
      });
    });
    if (info.isDirectory()) {
      const names = await readdir(path.join(basePython, "bin"));
      const executable = [
        "python3",
        "python",
        ...names
          .filter((name) => /^python3\.\d+$/.test(name))
          .sort()
          .toReversed(),
      ].find((name) => names.includes(name));
      if (!executable) {
        throw new GatewayInstallError("Python 解释器不存在，请重新检查。", { stage: "python" });
      }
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
    await runInstallerCommand(basePython, ["-m", "venv", plan.paths.venv], env, {
      stage: "venv",
      failureMessage:
        "创建 Python 虚拟环境失败，请确认基础 Python 包含 venv 与 ensurepip（如 python3-venv）",
    });
  }
  if (plan.pip?.operation === "bootstrap") {
    await runInstallerCommand(
      python,
      ["-m", "ensurepip", "--upgrade"],
      { ...env, PYTHONPATH: undefined },
      {
        stage: "pip",
        failureMessage:
          "为已有 venv 引导 pip 失败，请确认基础 Python 包含 ensurepip（如 python3-venv）",
      },
    );
    await runInstallerCommand(
      python,
      ["-m", "pip", "--version"],
      { ...env, PYTHONPATH: undefined },
      {
        stage: "pip",
        failureMessage: "pip 引导后仍不可用，请检查 venv 环境。",
      },
    );
  } else if (plan.pip?.operation === "unavailable") {
    throw new GatewayInstallError(plan.pip.error ?? "pip 不可用，无法安装依赖。", {
      stage: "pip",
    });
  }
  return {
    python,
    env,
    install: (spec, target = plan.paths.litellm, installer = python) =>
      installWithPip(env, spec, target, installer),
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
    if (!allowDownload) {
      throw new GatewayInstallError("Python 安装工具已变化，请重新检查并确认。", {
        stage: "python",
      });
    }
  }
  const filename = uvAssetName();
  const url = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${filename}`;
  let archive: Response;
  let digest: Response;
  try {
    [archive, digest] = await Promise.all([
      fetch(url, { signal: AbortSignal.timeout(180000) }),
      fetch(url + ".sha256", { signal: AbortSignal.timeout(30000) }),
    ]);
  } catch (error) {
    throw new GatewayInstallError("下载 Python 安装工具失败，请检查网络或代理设置。", {
      stage: "python",
      detail: sanitizeDiagnostic(error instanceof Error ? error.message : String(error), [], 2000),
      cause: error,
    });
  }
  if (!archive.ok || !digest.ok) {
    throw new GatewayInstallError("下载 Python 安装工具失败，请检查网络或代理设置。", {
      stage: "python",
      detail: `HTTP ${archive.status}/${digest.status}`,
    });
  }
  const bytes = Buffer.from(await archive.arrayBuffer());
  const expected = (await digest.text()).trim().split(/\s+/)[0];
  if (!expected || createHash("sha256").update(bytes).digest("hex") !== expected) {
    throw new GatewayInstallError("Python 安装工具校验失败，请重新检查网络后重试。", {
      stage: "python",
    });
  }
  const file = path.join(directory, filename);
  await writeFile(file, bytes, { mode: 0o600 });
  await runInstallerCommand(
    "/usr/bin/tar",
    ["-xzf", file, "--strip-components=1", "-C", directory],
    undefined,
    { stage: "python", failureMessage: "解压 Python 安装工具失败。" },
  );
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
  const target = await realpath(path.join(packages, "litellm")).catch((error: unknown) => {
    throw new GatewayInstallError("LiteLLM 安装验证失败，请重新检查指定环境。", {
      stage: "litellm",
      cause: error,
    });
  });
  if (
    !installed?.proxy ||
    !meetsMinimumVersion(installed.version, LITELLM_MIN_VERSION) ||
    !installed.origin.startsWith(target + path.sep)
  ) {
    throw new GatewayInstallError("LiteLLM 安装验证失败，请重新检查指定环境。", {
      stage: "litellm",
      detail: installed
        ? `version=${installed.version}, proxy=${installed.proxy}, origin=${installed.origin}`
        : "未检测到可导入的 LiteLLM 包",
    });
  }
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
    await runInstallerCommand(
      runtime.python,
      ["-m", "venv", installer],
      { ...runtime.env, PYTHONPATH: undefined },
      {
        stage: "venv",
        failureMessage:
          "创建临时安装环境失败，请确认基础 Python 包含 venv 与 ensurepip（如 python3-venv）",
      },
    );
    await mkdir(incoming, { mode: 0o700 });
    try {
      await runtime.install(
        `litellm[proxy]>=${LITELLM_MIN_VERSION}`,
        incoming,
        path.join(installer, "bin/python"),
      );
    } catch (error) {
      throw asGatewayInstallError(error, "pip");
    }
    try {
      await mergePackageUpgrade(incoming, staging);
    } catch (error) {
      throw asGatewayInstallError(error, "litellm");
    }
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
    throw asGatewayInstallError(error, "litellm");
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
