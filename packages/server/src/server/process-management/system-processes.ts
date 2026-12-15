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

export class SystemProcesses {
  private readonly secret = randomBytes(32);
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
    if (process.platform !== "darwin" && process.platform !== "linux")
      throw new Error("当前平台不支持系统进程检查");
    const { stdout } = await exec(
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
    try {
      const { stdout } = await exec(
        "lsof",
        ["-nP", "-iTCP", "-sTCP:LISTEN", "-iUDP", "-FpcfPnT"],
        options,
      );
      const applications = new Map(processes.map((row) => [row.pid, row.application]));
      ports = parsePorts(stdout).map((port) =>
        Object.assign(port, {
          application: applications.get(port.pid) ?? redact(port.application),
        }),
      );
    } catch (error) {
      const failure = error as { code?: number; stdout?: string; stderr?: string };
      if (!(failure.code === 1 && !failure.stdout?.trim() && !failure.stderr?.trim()))
        portError = "端口检查失败，请确认主机安装 lsof 且具有读取权限";
    }
    return { processes, ports, portError, checkedAt: new Date().toISOString() };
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
