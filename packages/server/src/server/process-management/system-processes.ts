import { execFile } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { promises as fs, type Dirent } from "node:fs";
import {
  arch as osArch,
  cpus as osCpus,
  freemem as osFreemem,
  homedir as osHomedir,
  hostname as osHostname,
  loadavg as osLoadavg,
  totalmem as osTotalmem,
  uptime as osUptime,
} from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import type {
  DiskCleanupCategory,
  DiskCleanupRisk,
  DiskCleanupScan,
  DiskCleanupSuggestion,
  SystemCpu,
  SystemDisk,
  SystemDiskVolume,
  SystemInspection,
  SystemProcess,
  SystemPort,
} from "@getpaseo/protocol/system-processes";
import type { ProcessManagementAction } from "@getpaseo/protocol/process-management";
import { redact } from "./store.js";

const exec = promisify(execFile);
const options = {
  timeout: 5000,
  maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, LC_ALL: "C", LANG: "C" },
};
// Linux's -sTCP:LISTEN selection also excludes UDP; filter TCP states in the parser.
const lsofArgs = ["-nP", "-i", "-FpcfPnT"];
const ssArgs = ["-H", "-a", "-n", "-t", "-u", "-p"];
const partialPortError = "部分端口信息无法读取，请确认主机读取权限";

interface CommandFailure {
  code: unknown;
  stdout: string;
  stderr: string;
  killed: boolean;
}

function commandFailure(error: unknown): CommandFailure {
  const failure = typeof error === "object" && error !== null ? error : {};
  return {
    code: "code" in failure ? failure.code : undefined,
    stdout: "stdout" in failure && typeof failure.stdout === "string" ? failure.stdout : "",
    stderr: "stderr" in failure && typeof failure.stderr === "string" ? failure.stderr : "",
    killed: "killed" in failure && failure.killed === true,
  };
}

interface SystemProcessesOptions {
  platform?: NodeJS.Platform;
  runCommand?: (
    file: string,
    args: string[],
    commandOptions: typeof options,
  ) => Promise<{ stdout: string; stderr: string }>;
  home?: string;
  userHome?: string;
  cpuSampleMs?: number;
  diskScanTimeoutMs?: number;
  diskScanCacheMs?: number;
}

interface CpuTimes {
  user: number;
  nice: number;
  sys: number;
  idle: number;
  irq: number;
}

interface DiskCleanupCandidate {
  id: string;
  category: DiskCleanupCategory;
  path: string;
  risk: DiskCleanupRisk;
}

const pseudoFilesystems =
  /^(?:devfs|tmpfs|devtmpfs|autofs|none|proc|sysfs|cgroup2?|mqueue|hugetlbfs|debugfs|tracefs|securityfs|pstore|bpf|configfs|fusectl|binfmt_misc|nsfs|squashfs)$/;

function summarizeCpuTimes(times: CpuTimes): number {
  return times.user + times.nice + times.sys + times.idle + times.irq;
}

function cpuPercentBetween(before: CpuTimes, after: CpuTimes): number {
  const total = summarizeCpuTimes(after) - summarizeCpuTimes(before);
  const idle = after.idle - before.idle;
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((1 - idle / total) * 1000) / 10));
}

export function computeCpuUsage(
  before: readonly CpuTimes[],
  after: readonly CpuTimes[],
): { usagePercent: number; cores: { index: number; usagePercent: number }[] } {
  const coreCount = Math.min(before.length, after.length);
  const cores = Array.from({ length: coreCount }, (_, index) => ({
    index,
    usagePercent: cpuPercentBetween(before[index]!, after[index]!),
  }));
  const totalBefore: CpuTimes = { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 };
  const totalAfter: CpuTimes = { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 };
  for (let index = 0; index < coreCount; index++) {
    for (const key of ["user", "nice", "sys", "idle", "irq"] as const) {
      totalBefore[key] += before[index]![key];
      totalAfter[key] += after[index]![key];
    }
  }
  return {
    usagePercent: coreCount > 0 ? cpuPercentBetween(totalBefore, totalAfter) : 0,
    cores,
  };
}

function skipDiskVolume(filesystem: string, mountPoint: string, platform: NodeJS.Platform) {
  if (pseudoFilesystems.test(filesystem) || /^map(?:\s|$)/.test(filesystem)) return true;
  if (platform === "darwin") {
    if (mountPoint === "/dev") return true;
    if (mountPoint.startsWith("/System/Volumes/") && mountPoint !== "/System/Volumes/Data")
      return true;
  }
  if (platform === "linux" && /^\/(?:proc|sys|dev|run)(?:\/|$)/.test(mountPoint)) return true;
  return false;
}

export function parseDiskVolumes(
  output: string,
  platform: NodeJS.Platform = process.platform,
): SystemDiskVolume[] {
  const volumes = new Map<string, SystemDiskVolume>();
  for (const line of output.split("\n")) {
    const match = line.match(/^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+)$/);
    if (!match) continue;
    const [, filesystem, totalBlocks, usedBlocks, availableBlocks, capacity, rawMountPoint] = match;
    const mountPoint = rawMountPoint!.trim();
    if (skipDiskVolume(filesystem!, mountPoint, platform)) continue;
    const total = Number(totalBlocks);
    if (!Number.isFinite(total) || total <= 0) continue;
    const volume: SystemDiskVolume = {
      filesystem: filesystem!,
      mountPoint,
      totalBytes: total * 1024,
      usedBytes: Number(usedBlocks) * 1024,
      availableBytes: Number(availableBlocks) * 1024,
      usagePercent: Math.min(100, Math.max(0, Number(capacity))),
    };
    volumes.set(mountPoint, volume);
  }
  return [...volumes.values()].sort(
    (a, b) => b.usedBytes - a.usedBytes || a.mountPoint.localeCompare(b.mountPoint),
  );
}

export function parseDuKilobytes(output: string): number | null {
  const match = output.match(/^(\d+)(?:\s|$)/);
  if (!match) return null;
  const kilobytes = Number(match[1]);
  return Number.isFinite(kilobytes) ? kilobytes * 1024 : null;
}

function readCpuTimes(): CpuTimes[] {
  return osCpus().map((cpu) => ({
    user: cpu.times.user,
    nice: cpu.times.nice,
    sys: cpu.times.sys,
    idle: cpu.times.idle,
    irq: cpu.times.irq,
  }));
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]!);
    }
  });
  await Promise.all(runners);
  return results;
}

const systemExecutablePrefixes = [
  "/System/",
  "/Library/Apple/",
  "/usr/libexec/",
  "/usr/sbin/",
  "/usr/lib/systemd/",
  "/lib/systemd/",
];

export function isSystemProcess(row: { pid: number; uid: number; command: string }): boolean {
  if (row.pid === 1 || row.uid === 0) return true;
  const command = row.command.trimStart();
  if (command.startsWith("[")) return true;
  const executable = command.split(/\s+/)[0] ?? "";
  return systemExecutablePrefixes.some((prefix) => executable.startsWith(prefix));
}

export function parseProcesses(
  output: string,
): Omit<SystemProcess, "identityToken" | "canKill" | "protectedReason">[] {
  return output.split("\n").flatMap((line) => {
    const match = line.match(
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.{24})\s+(.+)$/,
    );
    if (!match) return [];
    const [, pid, parentPid, uid, user, cpu, rss, state, started, command] = match;
    const date = new Date(started!);
    if (!Number.isFinite(date.getTime())) return [];
    const application =
      command!.match(/\/([^/]+)\.app\//)?.[1] ?? basename(command!.split(/\s/)[0]!);
    return [
      {
        pid: Number(pid),
        parentPid: Number(parentPid),
        uid: Number(uid),
        user: user!,
        application,
        command: command!,
        startedAt: date.toISOString(),
        cpuPercent: Number(cpu),
        memoryBytes: Number(rss) * 1024,
        state: state!,
        system: isSystemProcess({ pid: Number(pid), uid: Number(uid), command: command! }),
      },
    ];
  });
}

export function parsePorts(output: string): SystemPort[] {
  const ports: SystemPort[] = [];
  let pid = 0,
    application = "",
    protocol = "",
    address = "",
    state = "";
  const flush = () => {
    const match = address.split("->")[0]!.match(/^(.*):(\d+)$/);
    const port = Number(match?.[2]);
    if (
      pid > 0 &&
      match &&
      port > 0 &&
      port <= 65535 &&
      (protocol === "UDP" || (protocol === "TCP" && state === "LISTEN"))
    )
      ports.push({ pid, application, protocol, address: match[1]!.replace(/^\[|\]$/g, ""), port });
    protocol = "";
    address = "";
    state = "";
  };
  for (const line of output.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") {
      flush();
      pid = Number(value);
      application = "";
    } else if (line[0] === "c") application = value;
    else if (line[0] === "f") flush();
    else if (line[0] === "P") protocol = value;
    else if (line[0] === "n") address = value;
    else if (line.startsWith("TST=")) state = line.slice(4);
  }
  flush();
  return [...new Map(ports.map((port) => [JSON.stringify(port), port])).values()];
}

function parseSsPorts(output: string): SystemPort[] {
  const ports: SystemPort[] = [];
  for (const line of output.split("\n")) {
    const row = line.match(/^\s*(tcp|udp)\s+(\S+)\s+\d+\s+\d+\s+(\S+)\s+\S+\s*(.*)$/);
    if (!row) continue;
    const [, transport, state, local, owners] = row;
    if (transport === "tcp" && state !== "LISTEN") continue;
    const endpoint = local!.match(/^(.*):(\d+)$/);
    const port = Number(endpoint?.[2]);
    if (!endpoint || port < 1 || port > 65535) continue;
    const protocol = transport === "tcp" ? "TCP" : "UDP";
    const address = endpoint[1]!.replace(/^\[|\]$/g, "");
    for (const owner of owners!.matchAll(/"((?:\\.|[^"\\])*)",pid=(\d+),fd=\d+/g)) {
      const pid = Number(owner[2]);
      if (pid > 0) ports.push({ pid, application: owner[1]!, protocol, address, port });
    }
  }
  return [...new Map(ports.map((port) => [JSON.stringify(port), port])).values()];
}

export class SystemProcesses {
  private readonly secret = randomBytes(32);
  private readonly platform: NodeJS.Platform;
  private readonly runCommand: NonNullable<SystemProcessesOptions["runCommand"]>;
  private readonly home: string | undefined;
  private readonly userHome: string;
  private readonly cpuSampleMs: number;
  private readonly diskScanTimeoutMs: number;
  private readonly diskScanCacheMs: number;
  private scanCache: { at: number; result: DiskCleanupScan } | null = null;
  private scanInFlight: Promise<DiskCleanupScan> | null = null;

  constructor(runtime: SystemProcessesOptions = {}) {
    this.platform = runtime.platform ?? process.platform;
    this.runCommand = runtime.runCommand ?? exec;
    this.home = runtime.home;
    this.userHome = runtime.userHome ?? osHomedir();
    this.cpuSampleMs = runtime.cpuSampleMs ?? 120;
    this.diskScanTimeoutMs = runtime.diskScanTimeoutMs ?? 15_000;
    this.diskScanCacheMs = runtime.diskScanCacheMs ?? 300_000;
  }

  async manage(
    action: Extract<ProcessManagementAction, { type: "system-list" | "system-kill" }>,
  ): Promise<SystemInspection> {
    if (action.type === "system-list") return this.list();
    const killResult = await this.kill(action.pid, action.identityToken, action.signal);
    try {
      return { ...(await this.list()), killResult };
    } catch {
      return {
        processes: [],
        ports: [],
        checkedAt: new Date().toISOString(),
        portError: null,
        processError: "信号已发送，但进程刷新失败，请手动刷新",
        killResult,
      };
    }
  }
  private token(row: { pid: number; startedAt: string; command: string }) {
    return createHmac("sha256", this.secret)
      .update(JSON.stringify([row.pid, row.startedAt, row.command]))
      .digest("hex");
  }
  private async processes(): Promise<SystemProcess[]> {
    if (this.platform !== "darwin" && this.platform !== "linux")
      throw new Error("当前平台不支持系统进程检查");
    const { stdout } = await this.runCommand(
      "ps",
      ["-ww", "-axo", "pid=,ppid=,uid=,user=,pcpu=,rss=,stat=,lstart=,args="],
      options,
    );
    const rows = parseProcesses(stdout);
    if (!rows.length) throw new Error("无法解析系统进程信息");
    const protectedPids = new Set([1, process.pid]);
    let parent = rows.find((row) => row.pid === process.pid)?.parentPid;
    while (parent && !protectedPids.has(parent)) {
      protectedPids.add(parent);
      parent = rows.find((row) => row.pid === parent)?.parentPid;
    }
    return rows.map((row) => {
      let protectedReason: string | null = null;
      if (protectedPids.has(row.pid)) protectedReason = "受保护的系统或 Paseo 进程";
      else if (row.uid !== process.getuid?.()) protectedReason = "仅允许终止当前用户的进程";
      else if (row.state.startsWith("Z")) protectedReason = "进程已退出，等待父进程回收";
      return Object.assign(row, {
        identityToken: this.token(row),
        command: redact(row.command),
        application: redact(row.application),
        canKill: protectedReason === null,
        protectedReason,
      });
    });
  }
  async list(): Promise<SystemInspection> {
    const cpuPromise = this.cpuSnapshot();
    const processes = await this.processes();
    let ports: SystemPort[] = [],
      portError: string | null = null;
    let output = "";
    let command: "ss" | "lsof" = this.platform === "linux" ? "ss" : "lsof";
    // Include connected UDP bindings; -l would omit them. TCP is filtered after parsing.
    const args = command === "ss" ? ssArgs : lsofArgs;
    try {
      const { stdout, stderr } = await this.runCommand(command, args, options).catch((error) => {
        if (command !== "ss" || commandFailure(error).code !== "ENOENT") throw error;
        command = "lsof";
        return this.runCommand(command, lsofArgs, options);
      });
      output = stdout;
      if (stderr.trim()) portError = partialPortError;
    } catch (error) {
      const failure = commandFailure(error);
      // lsof exits 1 when any selection has no match, even if others returned sockets.
      if (command === "lsof" && failure.code === 1 && !failure.killed) {
        output = failure.stdout;
        if (failure.stderr.trim()) portError = partialPortError;
      } else portError = this.portFailureMessage(failure, command);
    }
    const processesByPid = new Map(processes.map((row) => [row.pid, row]));
    const parsed = command === "ss" ? parseSsPorts(output) : parsePorts(output);
    ports = parsed.map((port) => {
      const owner = processesByPid.get(port.pid);
      return Object.assign(port, {
        application: owner?.application ?? redact(port.application),
        system: owner?.system === true,
      });
    });
    const [cpu, disk] = await Promise.all([cpuPromise, this.diskSnapshot()]);
    return {
      processes,
      ports,
      portError,
      checkedAt: new Date().toISOString(),
      host: {
        hostname: osHostname(),
        platform: this.platform,
        arch: osArch(),
      },
      cpu,
      disk: disk.disk,
      diskError: disk.diskError,
    };
  }
  private async cpuSnapshot(): Promise<SystemCpu> {
    const before = readCpuTimes();
    if (this.cpuSampleMs > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, this.cpuSampleMs);
      });
    }
    const after = readCpuTimes();
    const usage = computeCpuUsage(before, after);
    const [load1 = 0, load5 = 0, load15 = 0] = osLoadavg();
    return {
      usagePercent: usage.usagePercent,
      coreCount: after.length,
      cores: usage.cores,
      loadAverage: [load1, load5, load15],
      memoryTotalBytes: osTotalmem(),
      memoryAvailableBytes: osFreemem(),
      uptimeSeconds: Math.floor(osUptime()),
    };
  }
  private async diskSnapshot(): Promise<{ disk: SystemDisk; diskError: string | null }> {
    try {
      const { stdout, stderr } = await this.runCommand("df", ["-Pk"], options);
      return {
        disk: { volumes: parseDiskVolumes(stdout, this.platform) },
        diskError: stderr.trim() ? "部分磁盘信息无法读取，请确认主机读取权限" : null,
      };
    } catch (error) {
      return { disk: { volumes: [] }, diskError: this.diskFailureMessage(commandFailure(error)) };
    }
  }
  private diskFailureMessage(failure: CommandFailure): string {
    if (failure.code === "ENOENT") return "磁盘检查失败：主机未安装 df，请安装后重试";
    if (failure.code === "EACCES" || failure.code === "EPERM")
      return "磁盘检查失败：没有读取权限，请检查主机用户权限";
    if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      return "磁盘检查输出超过读取上限，请稍后重试";
    if (failure.killed || failure.code === "ETIMEDOUT") return "磁盘检查超时（5 秒），请重试";
    if (typeof failure.code === "number")
      return `磁盘检查失败：df 返回退出码 ${failure.code}，请检查主机读取权限后重试`;
    return "磁盘检查失败：df 执行失败，请重试";
  }
  private cleanupDirectoryCandidates(): DiskCleanupCandidate[] {
    const candidates: DiskCleanupCandidate[] = [];
    if (this.home) {
      candidates.push(
        {
          id: "paseo-cache",
          category: "paseo-cache",
          path: join(this.home, "cache"),
          risk: "safe",
        },
        {
          id: "paseo-recovery",
          category: "paseo-recovery",
          path: join(this.home, "recovery"),
          risk: "caution",
        },
        {
          id: "paseo-deployments",
          category: "paseo-deployment",
          path: join(this.home, "deployments"),
          risk: "caution",
        },
        {
          id: "paseo-backups",
          category: "paseo-backup",
          path: join(this.home, "backups"),
          risk: "caution",
        },
      );
    }
    candidates.push(
      {
        id: "npm-cache",
        category: "package-cache",
        path: join(this.userHome, ".npm", "_cacache"),
        risk: "safe",
      },
      {
        id: "yarn-cache",
        category: "package-cache",
        path: join(this.userHome, ".yarn", "cache"),
        risk: "safe",
      },
    );
    if (this.platform === "darwin") {
      candidates.push(
        {
          id: "pnpm-store",
          category: "package-cache",
          path: join(this.userHome, "Library", "pnpm", "store"),
          risk: "safe",
        },
        {
          id: "system-caches",
          category: "system-cache",
          path: join(this.userHome, "Library", "Caches"),
          risk: "caution",
        },
        {
          id: "system-logs",
          category: "system-cache",
          path: join(this.userHome, "Library", "Logs"),
          risk: "safe",
        },
        {
          id: "xcode-derived-data",
          category: "developer-cache",
          path: join(this.userHome, "Library", "Developer", "Xcode", "DerivedData"),
          risk: "safe",
        },
        {
          id: "xcode-device-support",
          category: "developer-cache",
          path: join(this.userHome, "Library", "Developer", "Xcode", "iOS DeviceSupport"),
          risk: "caution",
        },
        {
          id: "dot-cache",
          category: "developer-cache",
          path: join(this.userHome, ".cache"),
          risk: "caution",
        },
      );
    } else if (this.platform === "linux") {
      candidates.push(
        {
          id: "pnpm-store",
          category: "package-cache",
          path: join(this.userHome, ".local", "share", "pnpm", "store"),
          risk: "safe",
        },
        {
          id: "dot-cache",
          category: "developer-cache",
          path: join(this.userHome, ".cache"),
          risk: "caution",
        },
      );
    }
    return candidates;
  }
  private async paseoLogSuggestions(): Promise<DiskCleanupSuggestion[]> {
    if (!this.home) return [];
    let entries: Dirent[];
    try {
      entries = await fs.readdir(this.home, { withFileTypes: true });
    } catch {
      return [];
    }
    const suggestions: DiskCleanupSuggestion[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith("-daemon.log")) continue;
      const path = join(this.home, entry.name);
      try {
        const stat = await fs.stat(path);
        suggestions.push({
          id: `paseo-log:${entry.name}`,
          category: "paseo-log",
          path,
          sizeBytes: stat.size,
          risk: "safe",
        });
      } catch {
        /* A log removed during the scan is no longer a cleanup suggestion. */
      }
    }
    return suggestions;
  }
  private async directorySuggestion(
    candidate: DiskCleanupCandidate,
  ): Promise<DiskCleanupSuggestion | null> {
    try {
      const stat = await fs.stat(candidate.path);
      if (!stat.isDirectory()) return null;
    } catch {
      return null;
    }
    let sizeBytes: number | null = null;
    try {
      const { stdout } = await this.runCommand("du", ["-sk", candidate.path], {
        ...options,
        timeout: this.diskScanTimeoutMs,
      });
      sizeBytes = parseDuKilobytes(stdout);
    } catch {
      sizeBytes = null;
    }
    return {
      id: candidate.id,
      category: candidate.category,
      path: candidate.path,
      sizeBytes,
      risk: candidate.risk,
    };
  }
  async scanDiskCleanup(refresh = false): Promise<DiskCleanupScan> {
    const now = Date.now();
    if (!refresh && this.scanCache && now - this.scanCache.at < this.diskScanCacheMs) {
      return this.scanCache.result;
    }
    if (this.scanInFlight) return this.scanInFlight;
    const scan = this.runDiskCleanupScan()
      .then((result) => {
        this.scanCache = { at: Date.now(), result };
        return result;
      })
      .finally(() => {
        this.scanInFlight = null;
      });
    this.scanInFlight = scan;
    return scan;
  }
  private async runDiskCleanupScan(): Promise<DiskCleanupScan> {
    try {
      const logs = await this.paseoLogSuggestions();
      const directories = await mapWithConcurrency(
        this.cleanupDirectoryCandidates(),
        3,
        (candidate) => this.directorySuggestion(candidate),
      );
      const suggestions = [
        ...logs,
        ...directories.filter((item): item is DiskCleanupSuggestion => item !== null),
      ].sort((a, b) => (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1) || a.path.localeCompare(b.path));
      return { scannedAt: new Date().toISOString(), suggestions, scanError: null };
    } catch (error) {
      return {
        scannedAt: new Date().toISOString(),
        suggestions: [],
        scanError: `磁盘清理分析失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  private portFailureMessage(failure: CommandFailure, command: "ss" | "lsof"): string {
    if (failure.code === "ENOENT") {
      const tools = this.platform === "linux" ? "ss 或 lsof" : "lsof";
      return `端口检查失败：主机未安装 ${tools}，请安装后重试`;
    }
    if (failure.code === "EACCES" || failure.code === "EPERM")
      return "端口检查失败：没有读取权限，请检查主机用户权限";
    if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      return "端口检查输出超过读取上限，请稍后重试";
    if (failure.killed || failure.code === "ETIMEDOUT") return "端口检查超时（5 秒），请重试";
    if (typeof failure.code === "number")
      return `端口检查失败：${command} 返回退出码 ${failure.code}，请检查主机读取权限后重试`;
    return `端口检查失败：${command} 执行失败，请重试`;
  }
  async kill(pid: number, identityToken: string, signal: "SIGTERM" | "SIGKILL") {
    if (!Number.isInteger(pid) || pid <= 1 || !["SIGTERM", "SIGKILL"].includes(signal))
      throw new Error("无效的终止请求");
    const row = (await this.processes()).find((item) => item.pid === pid);
    if (!row) throw new Error("进程已退出，请刷新列表");
    if (!row.canKill) throw new Error(row.protectedReason ?? "受保护的进程");
    if (row.identityToken !== identityToken) throw new Error("进程身份已变化，请刷新后重新确认");
    try {
      process.kill(pid, signal);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      let message = "终止进程失败";
      if (code === "EPERM") message = "没有权限终止此进程";
      else if (code === "ESRCH") message = "进程已退出，请刷新列表";
      throw new Error(message, { cause: error });
    }
    return { pid, signal };
  }
}
