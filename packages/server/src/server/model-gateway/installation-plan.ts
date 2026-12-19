import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import type {
  ModelGatewayInstallation,
  ModelGatewayInstallPaths,
} from "@getpaseo/protocol/model-gateway";
import { findSystemPython, LITELLM_MIN_VERSION, MANAGED_PYTHON } from "./installer.js";
import { meetsMinimumVersion } from "./installer.js";

interface PythonProbe {
  version: string;
  executable: string;
  baseExecutable: string;
  prefix: string;
  basePrefix: string;
  pip?: boolean;
  ensurepip?: boolean;
  pipVersion?: string;
}
interface LitellmProbe {
  version: string;
  origin: string;
  proxy: boolean;
}
export interface InstallationProbes {
  python(command: string): Promise<PythonProbe | undefined>;
  litellm(python: string, packages: string, isolated?: boolean): Promise<LitellmProbe | undefined>;
  discover(): Promise<string | undefined>;
}
const execute = promisify(execFile);
async function probe<T>(
  python: string,
  script: string,
  args: string[] = [],
  isolated = false,
): Promise<T | undefined> {
  try {
    const result = await execute(
      python,
      ["-I", "-B", ...(isolated ? ["-S"] : []), "-c", script, ...args],
      {
        timeout: 30000,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, LITELLM_LOCAL_MODEL_COST_MAP: "True" },
      },
    );
    return JSON.parse(result.stdout.trim()) as T;
  } catch {
    return undefined;
  }
}
export const installationProbes: InstallationProbes = {
  python: (python) =>
    probe<PythonProbe>(
      python,
      'import json, sys, ssl, venv, importlib.util, importlib.metadata\npip = importlib.util.find_spec("pip") is not None\nensurepip = importlib.util.find_spec("ensurepip") is not None\npipVersion = None\nif pip:\n try:\n  pipVersion = importlib.metadata.version("pip")\n except Exception:\n  pass\nprint(json.dumps(dict(version="%d.%d.%d" % sys.version_info[:3], executable=sys.executable, baseExecutable=getattr(sys, "_base_executable", sys.executable), prefix=sys.prefix, basePrefix=sys.base_prefix, pip=pip, ensurepip=ensurepip, pipVersion=pipVersion)))',
    ),
  litellm: (python, packages, isolated) =>
    probe<LitellmProbe>(
      python,
      'import sys, json, pathlib, importlib.metadata as m\nsys.path.insert(0, sys.argv[1])\ntry:\n import litellm\n origin=str(pathlib.Path(litellm.__file__).resolve())\n version=next(d.version for d in m.distributions(path=[sys.argv[1]]) if d.metadata["Name"].lower()=="litellm")\nexcept Exception:\n sys.exit(1)\ntry:\n from litellm.proxy.proxy_cli import run_server\n proxy=True\nexcept Exception:\n proxy=False\nprint(json.dumps(dict(version=version, origin=origin, proxy=proxy)))',
      [packages],
      isolated,
    ),
  discover: findSystemPython,
};
export function resolveInstallPath(value: string, home: string): string {
  let expanded = value;
  if (value === "~") expanded = home;
  else if (value.startsWith("~/")) expanded = path.join(home, value.slice(2));
  if (
    !path.isAbsolute(expanded) ||
    expanded.includes(String.fromCharCode(0)) ||
    /[\r\n]/.test(expanded)
  )
    throw new Error("安装路径必须是绝对路径或 ~/ 路径。");
  return path.resolve(expanded);
}
async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error("无法读取安装路径，请检查目录权限。", { cause: error });
  }
}
async function canonical(file: string) {
  return realpath(file).catch(() => file);
}
async function interpreter(target: string) {
  if (!(await exists(target))) return undefined;
  const info = await lstat(target);
  if (!info.isDirectory()) return target;
  const bin = path.join(target, "bin");
  const names = await readdir(bin).catch(() => []);
  for (const candidate of [
    "python3",
    "python",
    ...names
      .filter((name) => /^python3\.\d+$/.test(name))
      .sort()
      .toReversed(),
  ]) {
    const file = path.join(bin, candidate);
    if (await exists(file)) return file;
  }
  return undefined;
}
function compatible(info: PythonProbe | undefined): info is PythonProbe {
  if (!info) return false;
  const [major, minor] = info.version.split(".").map(Number);
  return major === 3 && minor >= 10 && minor < 16;
}
type InstallItem = ModelGatewayInstallation["items"][number];
async function inspectVenv(target: string, probes: InstallationProbes) {
  const present = await exists(target);
  const python = path.join(target, "bin/python");
  const info = present ? await probes.python(python) : undefined;
  const valid =
    compatible(info) &&
    (await exists(path.join(target, "pyvenv.cfg"))) &&
    (await canonical(info.prefix)) === (await canonical(target)) &&
    info.prefix !== info.basePrefix;
  return { target, present, python, info, valid };
}
async function inspectPython(
  target: string,
  explicit: boolean,
  venv: Awaited<ReturnType<typeof inspectVenv>>,
  probes: InstallationProbes,
) {
  let selected = target;
  if (!explicit && venv.valid && venv.info) selected = venv.info.baseExecutable;
  let command = await interpreter(selected);
  let info = command ? await probes.python(command) : undefined;
  if (!explicit && !(await exists(selected))) {
    const discovered = await probes.discover();
    const found = discovered ? await probes.python(discovered) : undefined;
    if (compatible(found)) {
      selected = found.executable;
      command = selected;
      info = found;
    }
  }
  const present = await exists(selected);
  const item: InstallItem = {
    component: "python",
    operation: present ? "reuse" : "download",
    path: selected,
    version: info?.version ?? MANAGED_PYTHON,
  };
  if (present && !compatible(info))
    item.error = "指定 Python 不可用，需要可执行且包含标准库的 Python 3.10–3.15。";
  return {
    target: selected,
    command,
    info,
    present,
    item,
    version: compatible(info) ? info.version : MANAGED_PYTHON,
  };
}
async function inspectInstaller(directory: string): Promise<InstallItem> {
  const target = path.join(directory, "uv");
  const present = await exists(target);
  const usable = await access(target, constants.X_OK).then(
    () => true,
    () => false,
  );
  const item: InstallItem = {
    component: "installer",
    operation: present ? "reuse" : "download",
    path: target,
    version: "0.9.18",
  };
  if (present && !usable) item.error = "Python 安装工具不可执行，请检查独立目录中的 uv。";
  return item;
}
async function venvItem(
  venv: Awaited<ReturnType<typeof inspectVenv>>,
  python: Awaited<ReturnType<typeof inspectPython>>,
): Promise<InstallItem> {
  const item: InstallItem = {
    component: "venv",
    operation: venv.present ? "reuse" : "create",
    path: venv.target,
  };
  if (venv.present && !venv.valid) item.error = "指定目录不是可用的 venv，请修改路径。";
  if (
    venv.valid &&
    python.info &&
    venv.info &&
    (await canonical(python.info.baseExecutable)) !== (await canonical(venv.info.baseExecutable))
  )
    item.error = "venv 与指定 Python 的解释器冲突，请修改路径后重新检查。";
  if (venv.valid && !compatible(python.info))
    item.error = "已有 venv 与指定 Python 无法匹配，请修改路径后重新检查。";
  if (!venv.present && python.present && python.info?.ensurepip === false)
    item.error =
      "指定 Python 缺少 ensurepip，无法创建带 pip 的 venv；请安装 python3-venv 或选择其他 Python。";
  return item;
}
function inspectPip(
  venv: Awaited<ReturnType<typeof inspectVenv>>,
  python: Awaited<ReturnType<typeof inspectPython>>,
): ModelGatewayInstallation["pip"] | undefined {
  if (venv.present) {
    if (!venv.valid || !venv.info) return undefined;
    if (venv.info.pip === true) {
      return {
        operation: "reuse",
        ...(venv.info.pipVersion ? { version: venv.info.pipVersion } : {}),
      };
    }
    if (venv.info.pip === false) {
      if (venv.info.ensurepip === false) {
        return {
          operation: "unavailable",
          error:
            "已有 venv 缺少 pip 且基础 Python 缺少 ensurepip，无法自动修复；请安装 python3-venv 或选择新的 venv 路径。",
        };
      }
      return { operation: "bootstrap" };
    }
    return undefined;
  }
  if (python.present && compatible(python.info) && python.info.ensurepip === false) {
    return {
      operation: "unavailable",
      error:
        "基础 Python 缺少 ensurepip，无法创建带 pip 的 venv；请安装 python3-venv 或选择其他 Python。",
    };
  }
  return { operation: "create" };
}
async function inspectPackage(
  target: string,
  python: Awaited<ReturnType<typeof inspectPython>>,
  venv: Awaited<ReturnType<typeof inspectVenv>>,
  probes: InstallationProbes,
): Promise<InstallItem> {
  const present = await exists(path.join(target, "litellm"));
  let installed: LitellmProbe | undefined;
  if (venv.valid) installed = await probes.litellm(venv.python, target);
  else if (compatible(python.info) && python.command && present)
    installed = await probes.litellm(python.command, target, true);
  const item: InstallItem = {
    component: "litellm",
    operation: "install",
    path: target,
    version: installed?.version ?? LITELLM_MIN_VERSION,
  };
  if ((await exists(target)) && !(await lstat(target)).isDirectory())
    item.error = "LiteLLM 路径必须是 site-packages 或包目录。";
  if (installed) {
    item.operation = meetsMinimumVersion(installed.version, LITELLM_MIN_VERSION)
      ? "reuse"
      : "upgrade";
    const origin = await canonical(installed.origin);
    const expected = await canonical(path.join(target, "litellm"));
    if (!origin.startsWith(expected + path.sep))
      item.error = "LiteLLM 来自其他目录，请检查指定路径。";
    else if (!installed.proxy)
      item.error = "LiteLLM 代理依赖缺失，无法在所选 venv 中加载；请修复环境或选择新的安装路径。";
  } else if (present)
    item.error = "指定 LiteLLM 无法在所选 Python 与 venv 中加载，请检查版本与依赖。";
  return item;
}
async function validatePackageDestination(target: string, item: InstallItem) {
  if (target === path.dirname(target)) {
    item.error = "LiteLLM 安装不能使用文件系统根目录。";
    return;
  }
  if (!(await exists(target)) || (await exists(path.join(target, "litellm")))) return;
  const entries = await readdir(target).catch(() => undefined);
  if (entries?.length && path.basename(target) !== "site-packages")
    item.error = "已有目录包含其他文件，请选择 LiteLLM 包目录、site-packages 或新的安装目录。";
}
async function savedPaths(directory: string): Promise<Partial<ModelGatewayInstallPaths>> {
  try {
    return JSON.parse(
      await readFile(path.join(directory, "runtime.json"), "utf8"),
    ) as ModelGatewayInstallPaths;
  } catch {
    return {}; /* Existing installations use directory/venv. */
  }
}
function safeResolveInstallPath(value: unknown, home: string): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    return resolveInstallPath(value, home);
  } catch {
    return undefined;
  }
}
async function readVenvConfig(venv: string) {
  const text = await readFile(path.join(venv, "pyvenv.cfg"), "utf8").catch(() => undefined);
  if (!text) return {};
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator === -1) continue;
    values.set(line.slice(0, separator).trim().toLowerCase(), line.slice(separator + 1).trim());
  }
  const version = values.get("version");
  return {
    executable: values.get("executable") || undefined,
    version,
    minor: version ? /^(\d+\.\d+)/.exec(version)?.[1] : undefined,
  };
}
export async function effectiveGatewayInstallPaths(
  directory: string,
  userHome: string,
): Promise<ModelGatewayInstallPaths> {
  const saved: Partial<ModelGatewayInstallPaths> = await savedPaths(directory).catch(() => ({}));
  const venv = safeResolveInstallPath(saved.venv, userHome) ?? path.join(directory, "venv");
  const config = await readVenvConfig(venv);
  const python =
    safeResolveInstallPath(saved.python, userHome) ??
    safeResolveInstallPath(config.executable, userHome) ??
    path.join(userHome, ".pyenv/versions", config.version ?? MANAGED_PYTHON);
  let litellm =
    safeResolveInstallPath(saved.litellm, userHome) ??
    path.join(venv, `lib/python${config.minor ?? "3.12"}/site-packages`);
  if (path.basename(litellm) === "litellm") litellm = path.dirname(litellm);
  return { python, venv, litellm };
}
export async function inspectGatewayInstallation(options: {
  directory: string;
  userHome: string;
  paths?: Partial<ModelGatewayInstallPaths>;
  probes?: InstallationProbes;
}): Promise<ModelGatewayInstallation> {
  const { directory, userHome } = options;
  const supplied = options.paths ?? {};
  const saved = await savedPaths(directory);
  const probes = options.probes ?? {
    ...installationProbes,
    discover: () => findSystemPython(userHome),
  };
  const venvPath = resolveInstallPath(
    supplied.venv ?? saved.venv ?? path.join(directory, "venv"),
    userHome,
  );
  const venv = await inspectVenv(venvPath, probes);
  const pythonPath = resolveInstallPath(
    supplied.python ?? saved.python ?? path.join(userHome, ".pyenv/versions", MANAGED_PYTHON),
    userHome,
  );
  const python = await inspectPython(pythonPath, !!(supplied.python || saved.python), venv, probes);
  let litellm = resolveInstallPath(
    supplied.litellm ??
      saved.litellm ??
      path.join(
        venvPath,
        `lib/python${python.version.split(".").slice(0, 2).join(".")}/site-packages`,
      ),
    userHome,
  );
  if (path.basename(litellm) === "litellm") litellm = path.dirname(litellm);
  const items = [python.item];
  if (!python.present) items.push(await inspectInstaller(directory));
  const environment = await venvItem(venv, python);
  if (python.target === venvPath || litellm === venvPath || python.target === litellm)
    environment.error = "Python、venv 与 LiteLLM 目标路径不能相同。";
  const packages = await inspectPackage(litellm, python, venv, probes);
  await validatePackageDestination(litellm, packages);
  items.push(environment, packages);
  const pip = inspectPip(venv, python);
  return {
    paths: { python: python.target, venv: venvPath, litellm },
    pythonVersion: python.version,
    items,
    ...(pip ? { pip } : {}),
    canInstall: !items.some((item) => item.error) && pip?.operation !== "unavailable",
  };
}
