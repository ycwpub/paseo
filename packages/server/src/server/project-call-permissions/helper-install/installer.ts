import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { HelperInstallCleanupError } from "./service.js";
import {
  detectDebianExternalProxyCapability,
  type DetectDebianExternalProxyCapabilityOptions,
} from "../debian-external-proxy-platform.js";

const execFileAsync = promisify(execFile);
const COMPILER_FLAGS = [
  "-std=c11",
  "-O2",
  "-D_FORTIFY_SOURCE=2",
  "-fstack-protector-strong",
  "-fPIE",
  "-pie",
  "-Wall",
  "-Wextra",
  "-Werror",
  "-Wl,-z,relro",
  "-Wl,-z,now",
];

export interface PrepareLinuxHelperInstallOptions {
  signal?: AbortSignal;
}

export interface PreparedLinuxHelperInstall {
  directory: string;
  command: string;
  args: string[];
  cleanup: () => Promise<void>;
}

export interface LinuxHelperInstallDependencies extends DetectDebianExternalProxyCapabilityOptions {
  arch?: string;
  uid?: number;
  temporaryRoot?: string;
  cleanup?: (directory: string) => Promise<void>;
  compile?: (
    file: string,
    args: string[],
    options: PrepareLinuxHelperInstallOptions,
  ) => Promise<void>;
}

async function compileHelper(
  file: string,
  args: string[],
  options: PrepareLinuxHelperInstallOptions,
): Promise<void> {
  await execFileAsync(file, args, {
    signal: options.signal,
    timeout: 60_000,
    maxBuffer: 32 * 1024,
    encoding: "utf8",
  });
}

async function readHelperSource(): Promise<Buffer> {
  try {
    return await readFile(new URL("./resources/paseo-network-helper.c", import.meta.url));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // Development uses the desktop's single source of truth; builds stage it next to this module.
    return readFile(
      new URL(
        "../../../../../desktop/native/network-helper/linux/paseo-network-helper.c",
        import.meta.url,
      ),
    );
  }
}

async function compilePreparedHelper(
  sourcePath: string,
  binary: string,
  options: PrepareLinuxHelperInstallOptions,
  dependencies: LinuxHelperInstallDependencies,
): Promise<void> {
  try {
    await (dependencies.compile ?? compileHelper)(
      "cc",
      [...COMPILER_FLAGS, sourcePath, "-o", binary],
      options,
    );
  } catch (error) {
    options.signal?.throwIfAborted();
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === "ENOENT") {
      throw new Error("未找到 C 编译器 cc，请先安装 build-essential 后重试", { cause: error });
    }
    throw new Error(
      `网络 helper 编译失败：${(failure.stderr || failure.message || "未知错误").slice(0, 4096)}`,
      { cause: error },
    );
  }
}

export async function prepareLinuxHelperInstall(
  options: PrepareLinuxHelperInstallOptions = {},
  dependencies: LinuxHelperInstallDependencies = {},
): Promise<PreparedLinuxHelperInstall> {
  options.signal?.throwIfAborted();
  const capability = await detectDebianExternalProxyCapability(dependencies);
  if (!capability.available) throw new Error(capability.reason);
  const arch = dependencies.arch ?? process.arch;
  if (arch !== "x64" && arch !== "arm64") throw new Error("网络 helper 仅支持 x64 或 arm64 Linux");
  if ((dependencies.uid ?? process.getuid?.()) === 0) {
    throw new Error("请以普通用户编译 helper，仅安装事务按需使用 sudo");
  }
  const source = await readHelperSource();
  const transaction = await readFile(
    new URL("./resources/install-helper.py", import.meta.url),
    "utf8",
  );
  options.signal?.throwIfAborted();
  const directory = await mkdtemp(
    path.join(dependencies.temporaryRoot ?? tmpdir(), "paseo-helper-install-"),
  );
  const cleanup = async () => {
    if (dependencies.cleanup) await dependencies.cleanup(directory);
    else await rm(directory, { recursive: true, force: true });
  };
  try {
    await chmod(directory, 0o700);
    const sourcePath = path.join(directory, "paseo-network-helper.c");
    const binary = path.join(directory, "paseo-network-helper");
    await writeFile(sourcePath, source, { mode: 0o600 });
    options.signal?.throwIfAborted();
    await compilePreparedHelper(sourcePath, binary, options, dependencies);
    options.signal?.throwIfAborted();
    await chmod(binary, 0o700);
    const digest = createHash("sha256")
      .update(await readFile(binary))
      .digest("hex");
    options.signal?.throwIfAborted();
    return {
      directory,
      command: "/usr/bin/sudo",
      args: [
        "-k",
        "-p",
        "安装 Paseo 网络 helper，请输入当前用户密码：",
        "-u",
        "root",
        "--",
        "/usr/bin/python3",
        "-I",
        "-c",
        transaction,
        binary,
        digest,
      ],
      cleanup,
    };
  } catch (error) {
    try {
      await cleanup();
    } catch {
      // Pass resource ownership to the lifecycle service even when preparation never returned.
      throw new HelperInstallCleanupError(cleanup);
    }
    throw error;
  }
}
