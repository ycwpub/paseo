import { execFile } from "node:child_process";
import type { Stats } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { LINUX_HELPER_INSTALL_PATH } from "@getpaseo/protocol/security/helper-install-rpc-schemas";
import {
  detectDebianExternalProxyCapability,
  type DetectDebianExternalProxyCapabilityOptions,
} from "../debian-external-proxy-platform.js";

export const SYSTEM_HELPER_PATH = LINUX_HELPER_INSTALL_PATH;
const LEGACY_HELPER_PATH = "/opt/Paseo/resources/network-helper/paseo-network-helper";
const execFileAsync = promisify(execFile);

const statusSchema = z
  .object({
    version: z.string().min(1),
    capability: z.literal("project_proxy"),
    privilege_active: z.literal(true),
    strict_ready: z.literal(true),
  })
  .strict();

const idsSchema = z.tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int()]);
const probeSchema = z
  .object({
    namespace: z.string().regex(/^net:\[\d+\]$/u),
    uid: idsSchema,
    gid: idsSchema,
    groups: z.array(z.number().int()).length(0),
    noNewPrivileges: z.literal(1),
  })
  .strict();

// /proc includes saved and filesystem IDs, not just the effective credentials.
const NAMESPACE_PROBE = String.raw`
const fs = require("node:fs/promises");
(async () => {
const status = await fs.readFile("/proc/self/status", "utf8");
const ids = name => status.split("\n").find(line => line.startsWith(name + ":")).split(":")[1].trim().split(/\s+/).filter(Boolean).map(Number);
console.log(JSON.stringify({
  namespace: await fs.readlink("/proc/self/ns/net"),
  uid: ids("Uid"), gid: ids("Gid"), groups: ids("Groups"),
  noNewPrivileges: ids("NoNewPrivs")[0]
}));
})().catch(error => { console.error(error); process.exitCode = 1; });
`;

export interface LinuxHelperInspection {
  path: string | null;
  ready: boolean;
  reason: string;
  installationBlockedReason?: string | null;
}

export interface InspectLinuxHelperOptions extends DetectDebianExternalProxyCapabilityOptions {
  env?: NodeJS.ProcessEnv;
  helperPath?: string | null;
  nodePath?: string;
  uid?: number;
  gid?: number;
  lstat?: (
    path: string,
  ) => Promise<Pick<Stats, "uid" | "gid" | "mode" | "isFile" | "isDirectory" | "isSymbolicLink">>;
  run?: (file: string, args: string[]) => Promise<string>;
  readNamespace?: () => Promise<string>;
}

async function runHelper(file: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(file, args, {
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 16 * 1024,
    env: { ...process.env, NODE_OPTIONS: "", NODE_PATH: "" },
  });
  return stdout;
}

async function validatePath(
  helperPath: string,
  stat: NonNullable<InspectLinuxHelperOptions["lstat"]>,
): Promise<void> {
  if (!path.posix.isAbsolute(helperPath) || path.posix.normalize(helperPath) !== helperPath) {
    throw new Error("网络 helper 必须使用规范的绝对路径");
  }
  const file = await stat(helperPath);
  if (
    file.isSymbolicLink() ||
    !file.isFile() ||
    file.uid !== 0 ||
    file.gid !== 0 ||
    (file.mode & 0o7777) !== 0o4755
  ) {
    throw new Error("网络 helper 必须为非符号链接的 root:root 4755 普通文件");
  }
  let parent = path.posix.dirname(helperPath);
  for (;;) {
    const directory = await stat(parent);
    if (
      directory.isSymbolicLink() ||
      !directory.isDirectory() ||
      directory.uid !== 0 ||
      (directory.mode & 0o022) !== 0
    ) {
      throw new Error("网络 helper 父目录必须归 root 所有且不可由组或其他用户写入");
    }
    if (parent === "/") break;
    parent = path.posix.dirname(parent);
  }
}

async function verifyRuntime(candidate: string, options: InspectLinuxHelperOptions): Promise<void> {
  const uid = options.uid ?? process.getuid?.();
  const gid = options.gid ?? process.getgid?.();
  if (!uid || !gid) throw new Error("请以普通用户运行 Paseo 以验证 helper 降权");
  const run = options.run ?? runHelper;
  statusSchema.parse(JSON.parse(await run(candidate, ["--status-json"])));
  const hostNamespace = await (options.readNamespace ?? (() => readlink("/proc/self/ns/net")))();
  const probe = probeSchema.parse(
    JSON.parse(
      await run(candidate, ["--", options.nodePath ?? process.execPath, "-e", NAMESPACE_PROBE]),
    ),
  );
  if (
    !/^net:\[\d+\]$/u.test(hostNamespace) ||
    probe.namespace === hostNamespace ||
    probe.uid.some((value) => value !== uid) ||
    probe.gid.some((value) => value !== gid)
  ) {
    throw new Error("namespace 隔离或 UID/GID 降权验证失败");
  }
}

export async function inspectLinuxHelper(
  options: InspectLinuxHelperOptions = {},
): Promise<LinuxHelperInspection> {
  const capability = await detectDebianExternalProxyCapability(options);
  if (!capability.available) return { path: null, ready: false, reason: capability.reason };

  const explicit = (
    options.helperPath ?? (options.env ?? process.env).PASEO_LINUX_NETWORK_HELPER_PATH
  )?.trim();
  const candidates = explicit ? [explicit] : [SYSTEM_HELPER_PATH, LEGACY_HELPER_PATH];
  const blocked =
    explicit && explicit !== SYSTEM_HELPER_PATH
      ? {
          installationBlockedReason: `请将目标 Host 的 PASEO_LINUX_NETWORK_HELPER_PATH 改为 ${SYSTEM_HELPER_PATH} 或移除该变量，再刷新状态。当前显式配置优先于安装路径。`,
        }
      : {};
  const stat = options.lstat ?? lstat;
  for (const candidate of candidates) {
    try {
      await validatePath(candidate, stat);
    } catch (error) {
      if (!explicit && (error as NodeJS.ErrnoException).code === "ENOENT") continue;
      return {
        path: candidate,
        ready: false,
        ...blocked,
        reason: error instanceof Error ? error.message : "无法验证网络 helper 权限",
      };
    }
    try {
      await verifyRuntime(candidate, options);
      return { path: candidate, ready: true, reason: "" };
    } catch {
      return {
        path: candidate,
        ready: false,
        ...blocked,
        reason: "网络 helper 未就绪：状态、namespace 隔离或 UID/GID 降权验证失败",
      };
    }
  }
  return { path: null, ready: false, reason: "网络 helper 尚未安装" };
}
