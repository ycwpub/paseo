import { execFile } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { basename } from "node:path";
import { promisify } from "node:util";
import type {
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

  constructor(runtime: SystemProcessesOptions = {}) {
    this.platform = runtime.platform ?? process.platform;
    this.runCommand = runtime.runCommand ?? exec;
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
    const applications = new Map(processes.map((row) => [row.pid, row.application]));
    const parsed = command === "ss" ? parseSsPorts(output) : parsePorts(output);
    ports = parsed.map((port) =>
      Object.assign(port, {
        application: applications.get(port.pid) ?? redact(port.application),
      }),
    );
    return { processes, ports, portError, checkedAt: new Date().toISOString() };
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
