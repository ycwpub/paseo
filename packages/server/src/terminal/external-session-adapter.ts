/**
 * B15 外部实时接管 —— 真实 OS 边界的进程枚举与 tty 输入输出 adapter。
 *
 * 本模块是 external-session-{discovery,adapter,manager}.ts 三件套中的 adapter 层：把真实 OS
 * 的进程枚举（ps）、tty 归属判定（lsof/fuser）与 /dev 端点的读写接进 Paseo。adapter 只做
 * 「真实 OS 边界」的原始操作，不做 generation/cursor/lease 校验——那是
 * external-session-manager.send 的职责（见 external-session-manager.ts）。
 *
 * 边界说明：本文件通过注入 execFile/fs（openEndpoint）完成单元测试，覆盖解析与错误路径；
 * 真实 macOS/Linux OS 枚举与 tty 读写的正确性属最终阶段「真实 macOS/Linux OS 边界另验」，
 * 本文件不自我宣称已通过真实环境验证。
 */

import { execFile as nodeExecFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { open as fsOpen } from "node:fs/promises";
import { normalizeProcessIdentity, type ProcessSnapshot } from "./external-session-discovery.js";

/** 注入的 execFile 签名：仅 utf8 文本、带 maxBuffer，测试以 mock 覆盖。 */
export type ExternalExecFile = (
  file: string,
  args: readonly string[],
  options: { encoding: "utf8"; maxBuffer: number; env?: NodeJS.ProcessEnv },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => unknown;

/** 端点读结果：与 fs/promises FileHandle.read 的返回口径一致。 */
export interface EndpointReadResult {
  bytesRead: number;
}

/** 可注入的端点写结果：与 fs/promises FileHandle.write 的返回口径一致。 */
export interface EndpointWriteResult {
  bytesWritten: number;
}

/** 端点句柄抽象：默认由 node:fs/promises 的 FileHandle 实现，测试可注入 mock。 */
export interface EndpointHandle {
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number | null,
  ): Promise<EndpointReadResult>;
  write(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number | null,
  ): Promise<EndpointWriteResult>;
  close(): Promise<void>;
}

/** 打开端点（返回句柄）的注入点，测试 mock 覆盖打开/读写错误路径。 */
export type OpenEndpoint = (endpoint: string, flags: number) => Promise<EndpointHandle>;

export interface ExternalSessionAdapterOptions {
  /** 注入的 execFile，测试 mock ps/lsof/fuser 输出。 */
  execFile?: ExternalExecFile;
  /** 注入的平台，测试跨平台分支（lsof vs fuser）。 */
  platform?: NodeJS.Platform;
  /** 注入的时钟，etimes 反推 startTime 时使用。 */
  now?: () => number;
  /** execFile 的 maxBuffer，避免大进程表输出被截断。 */
  maxBuffer?: number;
  /** 注入的端点打开逻辑，测试 mock /dev 读写。 */
  openEndpoint?: OpenEndpoint;
}

export interface ExternalSessionAdapter {
  listProcesses(): Promise<ProcessSnapshot[]>;
  resolveTtyOwner(endpoint: string): Promise<ProcessSnapshot[]>;
  readEndpointOutput(endpoint: string, maxBytes: number): Promise<string>;
  sendInput(endpoint: string, input: string): Promise<void>;
}

/** ps 列集：pid、启动时间（lstart）、命令名、uid、控制 tty。macOS 与 Linux 通用。 */
const PS_LSTART_ARGS = ["-axo", "pid=,lstart=,comm=,uid=,tty="];
/**
 * lstart 不可用平台的回退列集：etimes（已运行秒数）+ now() 反推 startTime。
 * 用于 lstart 列被 ps 拒绝、或 lstart 文本在非英文 locale 下无法被 Date.parse 解析时。
 */
const PS_ETIMES_ARGS = ["-axo", "pid=,etimes=,comm=,uid=,tty="];

const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;

/** 默认端点打开实现：直接走 node:fs/promises.open，返回适配后的句柄。 */
async function defaultOpenEndpoint(endpoint: string, flags: number): Promise<EndpointHandle> {
  const handle = await fsOpen(endpoint, flags);
  return {
    read: (buffer, offset, length, position) => handle.read(buffer, offset, length, position),
    write: (buffer, offset, length, position) => handle.write(buffer, offset, length, position),
    close: () => handle.close(),
  };
}

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") {
      return code;
    }
  }
  return "UNKNOWN";
}

function isEagain(error: unknown): boolean {
  const code = errorCode(error);
  return code === "EAGAIN" || code === "EWOULDBLOCK";
}

/** 构造带明确中文信息与 OS errno 的错误。 */
function endpointError(action: string, endpoint: string, cause: unknown): Error {
  return new Error(`${action}：endpoint=${endpoint}（os errno=${errorCode(cause)}）`);
}

function runExec(
  execFile: ExternalExecFile,
  file: string,
  args: readonly string[],
  maxBuffer: number,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: "utf8", maxBuffer, env }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(stdout);
    });
  });
}

/** tty 名称 → /dev endpoint：ttysNNN、pts/N 等加 /dev/ 前缀；?? / 空 → null。 */
function mapTtyToEndpoint(tty: string): string | null {
  if (tty === "" || tty === "??") {
    return null;
  }
  if (tty.startsWith("/")) {
    return tty;
  }
  return `/dev/${tty}`;
}

function parsePid(raw: string): number | null {
  const pid = Number.parseInt(raw, 10);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function parseUid(raw: string): number | null {
  const uid = Number.parseInt(raw, 10);
  return Number.isInteger(uid) && uid >= 0 ? uid : null;
}

/**
 * 解析单行 ps 输出为 ProcessSnapshot；失败返回 null（由上层过滤）。
 *
 * 列集为 pid lstart|etimes comm uid tty。lstart 按 POSIX %c 口径固定 5 个空白分隔 token
 * （weekday month day time year），comm 可能含空格，故从两端定位：首 token 为 pid，末两个
 * token 为 uid、tty，中间除时间列外的部分为 comm。comm 即进程命令名（argv[0] 的口径由 ps
 * 的 comm 列给出，本 adapter 不再另取 argv）。
 */
function parsePsLine(
  line: string,
  timeColumn: "lstart" | "etimes",
  now: () => number,
): ProcessSnapshot | null {
  const tokens = line.trim().split(/\s+/);
  if (timeColumn === "lstart") {
    // 至少 pid + lstart(5) + uid + tty 共 8 个 token（comm 可缺失时为空串）。
    if (tokens.length < 8) {
      return null;
    }
    const pid = parsePid(tokens[0]);
    if (pid === null) {
      return null;
    }
    const lstartRaw = tokens.slice(1, 6).join(" ");
    const startTime = Date.parse(lstartRaw);
    if (!Number.isInteger(startTime) || startTime <= 0) {
      return null;
    }
    const uidRaw = tokens[tokens.length - 2];
    const ttyRaw = tokens[tokens.length - 1];
    const executable = tokens.slice(6, tokens.length - 2).join(" ");
    return normalizeProcessIdentity({
      pid,
      startTime,
      executable,
      uid: parseUid(uidRaw),
      sourceEndpoint: mapTtyToEndpoint(ttyRaw),
      nativeSession: null,
    });
  }

  // etimes 分支：至少 pid + etimes + uid + tty 共 4 个 token。
  if (tokens.length < 4) {
    return null;
  }
  const pid = parsePid(tokens[0]);
  if (pid === null) {
    return null;
  }
  const etimes = Number.parseInt(tokens[1], 10);
  if (!Number.isInteger(etimes) || etimes < 0) {
    return null;
  }
  const startTime = now() - etimes * 1000;
  if (!Number.isInteger(startTime) || startTime <= 0) {
    return null;
  }
  const uidRaw = tokens[tokens.length - 2];
  const ttyRaw = tokens[tokens.length - 1];
  const executable = tokens.slice(2, tokens.length - 2).join(" ");
  return normalizeProcessIdentity({
    pid,
    startTime,
    executable,
    uid: parseUid(uidRaw),
    sourceEndpoint: mapTtyToEndpoint(ttyRaw),
    nativeSession: null,
  });
}

function parsePsOutput(
  output: string,
  timeColumn: "lstart" | "etimes",
  now: () => number,
): ProcessSnapshot[] {
  const snapshots: ProcessSnapshot[] = [];
  for (const rawLine of output.split("\n")) {
    if (rawLine.trim() === "") {
      continue;
    }
    const parsed = parsePsLine(rawLine, timeColumn, now);
    if (parsed !== null) {
      snapshots.push(parsed);
    }
  }
  return snapshots;
}

/** 解析 lsof -t 输出：每行一个 pid。 */
function parsePids(output: string): number[] {
  const pids: number[] = [];
  for (const rawLine of output.split("\n")) {
    const pid = parsePid(rawLine.trim());
    if (pid !== null) {
      pids.push(pid);
    }
  }
  return pids;
}

/**
 * 解析 fuser 输出（形如 "/dev/pts/3: 1234 5678"）：提取其中的整数 token 作为 pid。
 * 端点路径里的数字（如 /dev/pts/3）不是独立整数 token，不会误匹配。
 */
function parseFuserPids(output: string): number[] {
  const pids: number[] = [];
  for (const token of output.split(/\s+/)) {
    const pid = parsePid(token);
    if (pid !== null) {
      pids.push(pid);
    }
  }
  return pids;
}

export function createExternalSessionAdapter(
  options: ExternalSessionAdapterOptions = {},
): ExternalSessionAdapter {
  const execFile: ExternalExecFile =
    options.execFile ?? (nodeExecFile as unknown as ExternalExecFile);
  const platform: NodeJS.Platform = options.platform ?? process.platform;
  const now = options.now ?? (() => Date.now());
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
  const openEndpoint = options.openEndpoint ?? defaultOpenEndpoint;

  /** 运行 ps；失败返回 null（供上层决定回退）。 */
  async function runPs(args: readonly string[]): Promise<string | null> {
    try {
      // 以 LC_ALL=C 归一化 ps 输出：中文 locale 下 lstart 会输出中文星期/月份，Date.parse 无法解析，
      // 统一英文输出后 lstart 主路径即可直接解析，无需触发 etimes 回退。
      return await runExec(execFile, "ps", args, maxBuffer, { ...process.env, LC_ALL: "C" });
    } catch {
      return null;
    }
  }

  /** 运行 lsof/fuser；无持有者时命令以非零退出，按无持有者返回空串。 */
  async function runOwnerCommand(file: string, args: readonly string[]): Promise<string> {
    try {
      return await runExec(execFile, file, args, maxBuffer);
    } catch {
      return "";
    }
  }

  /**
   * OS 进程枚举。优先用 lstart 列集（macOS 与 Linux 通用）；若 lstart 列被 ps 拒绝
   * （非 macOS/Linux 平台）或 lstart 文本无法被 Date.parse 解析（非英文 locale），回退
   * etimes 列集，用 now() - etimes*1000 反推 startTime。回退后仍失败则向调用方抛出。
   */
  async function listProcesses(): Promise<ProcessSnapshot[]> {
    const lstartOutput = await runPs(PS_LSTART_ARGS);
    if (lstartOutput !== null) {
      const snapshots = parsePsOutput(lstartOutput, "lstart", now);
      if (snapshots.length > 0) {
        return snapshots;
      }
    }
    const etimesOutput = await runExec(execFile, "ps", PS_ETIMES_ARGS, maxBuffer);
    return parsePsOutput(etimesOutput, "etimes", now);
  }

  /**
   * 查持有 endpoint 的进程。macOS 用 lsof -t（stdout 每行一个 pid）；Linux 用 fuser
   * （-s 仅返回退出码不输出 pid，故不带 -s，解析其 "endpoint: pid ..." 输出）。其它平台
   * 不做归属检测，返回空（不臆造）。返回的 pid 复用 listProcesses 结果做匹配，避免二次解析。
   */
  async function resolveTtyOwner(endpoint: string): Promise<ProcessSnapshot[]> {
    if (!endpoint.startsWith("/dev/")) {
      return [];
    }
    const processes = await listProcesses();
    let ownerPids: number[];
    if (platform === "darwin") {
      ownerPids = parsePids(await runOwnerCommand("lsof", ["-t", endpoint]));
    } else if (platform === "linux") {
      ownerPids = parseFuserPids(await runOwnerCommand("fuser", [endpoint]));
    } else {
      ownerPids = [];
    }
    const owners = new Set(ownerPids);
    return processes.filter((process) => owners.has(process.pid));
  }

  async function openReadHandle(endpoint: string): Promise<EndpointHandle> {
    try {
      return await openEndpoint(endpoint, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
    } catch (error) {
      throw endpointError("打开终端端点失败（无权限或端点不可读）", endpoint, error);
    }
  }

  async function openWriteHandle(endpoint: string): Promise<EndpointHandle> {
    try {
      return await openEndpoint(endpoint, fsConstants.O_WRONLY);
    } catch (error) {
      throw endpointError("打开终端端点失败（无权限或端点不可写）", endpoint, error);
    }
  }

  /**
   * 有界读：以 O_RDONLY|O_NONBLOCK 打开端点，读至多 maxBytes。非阻塞下无数据（EAGAIN/
   * EWOULDBLOCK）返回空串；无权限/其它 IO 错误抛出带中文信息与 errno 的错误。真实 tty 读
   * 语义（macOS 需 pty master 侧读取等）属「真实 OS 边界另验」，本层只做有界原始读。
   */
  async function readEndpointOutput(endpoint: string, maxBytes: number): Promise<string> {
    if (maxBytes <= 0) {
      return "";
    }
    const handle = await openReadHandle(endpoint);
    try {
      const buffer = Buffer.alloc(maxBytes);
      const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } catch (error) {
      if (isEagain(error)) {
        return "";
      }
      throw endpointError("读取终端端点失败", endpoint, error);
    } finally {
      await handle.close();
    }
  }

  /**
   * 写输入：以 O_WRONLY 打开端点写入 input；空 input 直接返回；无权限/端点断开（ENXIO）
   * 抛出带中文信息的错误。注意：adapter 只做 OS 写，不做 generation/cursor/lease 校验，
   * 那由 external-session-manager.send 负责；调用方需先通过 manager 校验再落到本层写入。
   */
  async function sendInput(endpoint: string, input: string): Promise<void> {
    if (input.length === 0) {
      return;
    }
    const handle = await openWriteHandle(endpoint);
    try {
      const buffer = Buffer.from(input, "utf8");
      await handle.write(buffer, 0, buffer.length, 0);
    } catch (error) {
      throw endpointError("写入终端端点失败（无权限或端点已断开 ENXIO）", endpoint, error);
    } finally {
      await handle.close();
    }
  }

  return {
    listProcesses,
    resolveTtyOwner,
    readEndpointOutput,
    sendInput,
  };
}
