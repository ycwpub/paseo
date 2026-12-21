import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  SystemProcesses,
  computeCpuUsage,
  isSystemProcess,
  parseDiskVolumes,
  parseDuKilobytes,
  parseProcesses,
  parsePorts,
} from "./system-processes.js";

const children: ReturnType<typeof spawn>[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
});

async function fixture() {
  const child = spawn(
    process.execPath,
    [
      "-e",
      "require('net').createServer().listen(0,'127.0.0.1',function(){ console.log(this.address().port) });",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  children.push(child);
  const [chunk] = await once(child.stdout!, "data");
  return { child, port: Number(String(chunk).trim()) };
}

it("lists live processes and maps a real listening port to its application", async () => {
  const { child, port } = await fixture();
  const result = await new SystemProcesses().list();
  const row = result.processes.find((item) => item.pid === child.pid);
  expect(row).toMatchObject({ pid: child.pid, parentPid: process.pid, canKill: true });
  expect(row?.identityToken).toMatch(/^[a-f0-9]{64}$/);
  expect(result.ports).toContainEqual(
    expect.objectContaining({ pid: child.pid, port, protocol: "TCP", address: "127.0.0.1" }),
  );
});

it("rejects a stale identity without signalling the process", async () => {
  const { child } = await fixture();
  const service = new SystemProcesses();
  await expect(service.kill(child.pid!, "0".repeat(64), "SIGKILL")).rejects.toThrow(/身份/);
  expect(child.exitCode).toBeNull();
});

it("protects the Paseo process even with a valid token", async () => {
  const service = new SystemProcesses();
  const row = (await service.list()).processes.find((item) => item.pid === process.pid)!;
  expect(row.canKill).toBe(false);
  await expect(service.kill(process.pid, row.identityToken, "SIGKILL")).rejects.toThrow(/保护/);
});

it.each(["SIGTERM", "SIGKILL"] as const)(
  "sends %s only to the selected disposable process",
  async (signal) => {
    const { child } = await fixture();
    const service = new SystemProcesses();
    const row = (await service.list()).processes.find((item) => item.pid === child.pid)!;
    const exited = once(child, "exit");
    expect(await service.kill(child.pid!, row.identityToken, signal)).toMatchObject({
      pid: child.pid,
      signal,
    });
    await exited;
    expect((await service.list()).processes.some((item) => item.pid === child.pid)).toBe(false);
  },
);

it("parses IPv6 TCP listeners and UDP bindings while excluding established sockets", () => {
  const ports = parsePorts(
    "p42\ncnode\nf3\nPTCP\nn[::1]:8791\nTST=LISTEN\nf4\nPTCP\nn127.0.0.1:55->127.0.0.1:66\nTST=ESTABLISHED\nf5\nPUDP\nn*:5353\nf6\nPUDP\nn*:*\nf7\nPUDP\nn127.0.0.1:8888->127.0.0.1:9999\n",
  );
  expect(ports).toEqual([
    { pid: 42, application: "node", protocol: "TCP", address: "::1", port: 8791 },
    { pid: 42, application: "node", protocol: "UDP", address: "*", port: 5353 },
    { pid: 42, application: "node", protocol: "UDP", address: "127.0.0.1", port: 8888 },
  ]);
});

it("preserves full commands and app names containing spaces", () => {
  const rows = parseProcesses(
    " 42 1 501 tester 1.2 1024 S Tue Dec 15 00:00:00 2026 /Applications/Example App.app/Contents/MacOS/Example App --token=private\ninvalid\n",
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    application: "Example App",
    memoryBytes: 1048576,
    command: expect.stringContaining("--token=private"),
  });
});

it("classifies built-in OS processes and inherits classification onto ports", async () => {
  expect(isSystemProcess({ pid: 1, uid: 501, command: "/sbin/launchd" })).toBe(true);
  expect(isSystemProcess({ pid: 42, uid: 0, command: "/opt/homebrew/bin/foo" })).toBe(true);
  expect(isSystemProcess({ pid: 7, uid: 501, command: "[kernel_task]" })).toBe(true);
  expect(
    isSystemProcess({
      pid: 50,
      uid: 501,
      command: "/System/Library/CoreServices/Dock.app/Contents/MacOS/Dock",
    }),
  ).toBe(true);
  expect(isSystemProcess({ pid: 60, uid: 501, command: "/usr/libexec/trustd" })).toBe(true);
  expect(isSystemProcess({ pid: 70, uid: 501, command: "/usr/sbin/sshd -i" })).toBe(true);
  expect(isSystemProcess({ pid: 42, uid: 501, command: "/usr/bin/node server.js" })).toBe(false);
  expect(
    isSystemProcess({
      pid: 43,
      uid: 501,
      command: "/Applications/Example.app/Contents/MacOS/Example",
    }),
  ).toBe(false);
  const service = new SystemProcesses({
    platform: "darwin",
    cpuSampleMs: 0,
    runCommand: async (file) => {
      if (file === "ps")
        return {
          stdout: [
            " 1 0 0 root 0.0 1024 S Thu Dec 17 00:00:00 2026 /sbin/launchd",
            "42 1 501 tester 0.0 1024 S Thu Dec 17 00:00:00 2026 /Applications/Example.app/Contents/MacOS/Example",
          ].join("\n"),
          stderr: "",
        };
      if (file === "lsof")
        return {
          stdout:
            "p1\nclaunchd\nf3\nPTCP\nn0.0.0.0:22\nTST=LISTEN\np42\ncExample\nf4\nPTCP\nn127.0.0.1:8790\nTST=LISTEN\n",
          stderr: "",
        };
      return { stdout: "", stderr: "" };
    },
  });
  const result = await service.list();
  expect(result.processes.find((item) => item.pid === 1)?.system).toBe(true);
  expect(result.processes.find((item) => item.pid === 42)?.system).toBe(false);
  expect(result.ports).toEqual([
    expect.objectContaining({ pid: 1, application: "launchd", system: true }),
    expect.objectContaining({ pid: 42, application: "Example", system: false }),
  ]);
});

it("rejects invalid targets and missing processes", async () => {
  const service = new SystemProcesses();
  await expect(service.kill(1, "0".repeat(64), "SIGKILL")).rejects.toThrow(/无效/);
  await expect(service.kill(2147483647, "0".repeat(64), "SIGKILL")).rejects.toThrow(/退出/);
});
it("retains a successfully sent signal when the subsequent refresh fails", async () => {
  const service = new SystemProcesses();
  vi.spyOn(service, "kill").mockResolvedValue({ pid: 42, signal: "SIGTERM" });
  vi.spyOn(service, "list").mockRejectedValue(new Error("ps timeout"));
  const result = await service.manage({
    type: "system-kill",
    pid: 42,
    identityToken: "a".repeat(64),
    signal: "SIGTERM",
  });
  expect(result.killResult).toEqual({ pid: 42, signal: "SIGTERM" });
  expect(result.processError).toMatch(/已发送.*刷新失败/);
});
it("still reports a failed initial inspection as an error", async () => {
  const service = new SystemProcesses();
  vi.spyOn(service, "list").mockRejectedValue(new Error("ps timeout"));
  await expect(service.manage({ type: "system-list" })).rejects.toThrow("ps timeout");
});

it("keeps TCP listeners when lsof exits 1 because no UDP sockets matched", async () => {
  const service = new SystemProcesses({
    platform: "darwin",
    runCommand: async (file: string) => {
      if (file === "ps")
        return {
          stdout: "42 1 501 tester 0.0 1024 S Thu Dec 17 00:00:00 2026 /usr/bin/node\n",
          stderr: "",
        };
      if (file === "df") return { stdout: "", stderr: "" };
      throw Object.assign(new Error("lsof exited 1"), {
        code: 1,
        stdout: "p42\ncnode\nf3\nPTCP\nn127.0.0.1:8790\nTST=LISTEN\n",
        stderr: "",
      });
    },
  });
  const result = await service.list();
  expect(result.portError).toBeNull();
  expect(result.ports).toEqual([
    {
      pid: 42,
      application: "node",
      protocol: "TCP",
      address: "127.0.0.1",
      port: 8790,
      system: false,
    },
  ]);
});

it("uses ss on Linux and maps all visible owners of TCP listeners and UDP bindings", async () => {
  const commands: string[] = [];
  const service = new SystemProcesses({
    platform: "linux",
    runCommand: async (file, args) => {
      commands.push(file);
      if (file === "ps")
        return {
          stdout: "42 1 501 tester 0.0 1024 S Thu Dec 17 00:00:00 2026 /usr/bin/node\n",
          stderr: "",
        };
      if (file === "df") return { stdout: "", stderr: "" };
      if (file !== "ss") throw Object.assign(new Error("not installed"), { code: "ENOENT" });
      expect(args).toEqual(["-H", "-a", "-n", "-t", "-u", "-p"]);
      return {
        stdout: [
          'tcp LISTEN 0 511 [::1]:8790 [::]:* users:(("truncated node",pid=42,fd=3),("truncated node",pid=42,fd=4),("worker",pid=43,fd=3))',
          'udp UNCONN 0 0 *:5353 *:* users:(("node",pid=42,fd=5))',
          'udp ESTAB 0 0 127.0.0.1:8888 127.0.0.1:9999 users:(("node",pid=42,fd=6))',
          'tcp ESTAB 0 0 127.0.0.1:7777 127.0.0.1:9999 users:(("node",pid=42,fd=7))',
          "tcp LISTEN 0 511 0.0.0.0:80 0.0.0.0:*",
          'udp UNCONN 0 0 *:0 *:* users:(("node",pid=42,fd=8))',
          'tcp LISTEN 0 511 [fe80::1%eth0]:8080 [::]:* users:(("node",pid=42,fd=9))',
          "invalid row",
        ].join("\n"),
        stderr: "",
      };
    },
  });
  const result = await service.list();
  expect(result.portError).toBeNull();
  expect(result.ports).toEqual([
    { pid: 42, application: "node", protocol: "TCP", address: "::1", port: 8790, system: false },
    { pid: 43, application: "worker", protocol: "TCP", address: "::1", port: 8790, system: false },
    { pid: 42, application: "node", protocol: "UDP", address: "*", port: 5353, system: false },
    {
      pid: 42,
      application: "node",
      protocol: "UDP",
      address: "127.0.0.1",
      port: 8888,
      system: false,
    },
    {
      pid: 42,
      application: "node",
      protocol: "TCP",
      address: "fe80::1%eth0",
      port: 8080,
      system: false,
    },
  ]);
  expect(commands).toEqual(["ps", "ss", "df"]);
});

const inspectionProcesses = "42 1 501 tester 0.0 1024 S Thu Dec 17 00:00:00 2026 /usr/bin/node\n";
const inspectionPorts = "p42\ncnode\nf3\nPTCP\nn127.0.0.1:8790\nTST=LISTEN\n";
const inspectionPort = {
  pid: 42,
  application: "node",
  protocol: "TCP",
  address: "127.0.0.1",
  port: 8790,
  system: false,
};

it("falls back to lsof on Linux only when ss is not installed", async () => {
  const commands: string[] = [];
  const service = new SystemProcesses({
    platform: "linux",
    runCommand: async (file, args) => {
      commands.push(file);
      if (file === "ps") return { stdout: inspectionProcesses, stderr: "" };
      if (file === "df") return { stdout: "", stderr: "" };
      if (file === "ss") throw Object.assign(new Error("not installed"), { code: "ENOENT" });
      expect(args).toEqual(["-nP", "-i", "-FpcfPnT"]);
      throw Object.assign(new Error("no UDP match"), {
        code: 1,
        stdout: inspectionPorts,
        stderr: "",
      });
    },
  });
  const result = await service.list();
  expect(result.portError).toBeNull();
  expect(result.ports).toEqual([inspectionPort]);
  expect(commands).toEqual(["ps", "ss", "lsof", "df"]);
});

it.each([
  {
    platform: "darwin",
    code: "ENOENT",
    killed: false,
    message: "端口检查失败：主机未安装 lsof，请安装后重试",
    commands: ["ps", "lsof", "df"],
  },
  {
    platform: "linux",
    code: "ENOENT",
    killed: false,
    message: "端口检查失败：主机未安装 ss 或 lsof，请安装后重试",
    commands: ["ps", "ss", "lsof", "df"],
  },
  {
    platform: "linux",
    code: "EACCES",
    killed: false,
    message: "端口检查失败：没有读取权限，请检查主机用户权限",
    commands: ["ps", "ss", "df"],
  },
  {
    platform: "darwin",
    code: "EPERM",
    killed: false,
    message: "端口检查失败：没有读取权限，请检查主机用户权限",
    commands: ["ps", "lsof", "df"],
  },
  {
    platform: "linux",
    code: "ETIMEDOUT",
    killed: false,
    message: "端口检查超时（5 秒），请重试",
    commands: ["ps", "ss", "df"],
  },
  {
    platform: "darwin",
    code: null,
    killed: true,
    message: "端口检查超时（5 秒），请重试",
    commands: ["ps", "lsof", "df"],
  },
  {
    platform: "linux",
    code: 1,
    killed: false,
    message: "端口检查失败：ss 返回退出码 1，请检查主机读取权限后重试",
    commands: ["ps", "ss", "df"],
  },
  {
    platform: "darwin",
    code: 1,
    killed: true,
    message: "端口检查超时（5 秒），请重试",
    commands: ["ps", "lsof", "df"],
  },
  {
    platform: "darwin",
    code: 2,
    killed: false,
    message: "端口检查失败：lsof 返回退出码 2，请检查主机读取权限后重试",
    commands: ["ps", "lsof", "df"],
  },
  {
    platform: "linux",
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    killed: true,
    message: "端口检查输出超过读取上限，请稍后重试",
    commands: ["ps", "ss", "df"],
  },
] as const)(
  "keeps processes visible and explains a $platform port error ($code, killed=$killed)",
  async ({ platform, code, killed, message, commands: expectedCommands }) => {
    const commands: string[] = [];
    const service = new SystemProcesses({
      platform,
      runCommand: async (file) => {
        commands.push(file);
        if (file === "ps") return { stdout: inspectionProcesses, stderr: "" };
        if (file === "df") return { stdout: "", stderr: "" };
        throw Object.assign(new Error("command failed"), {
          code,
          killed,
          stdout: inspectionPorts,
          stderr: "",
        });
      },
    });
    const result = await service.list();
    expect(result.portError).toBe(message);
    expect(result.ports).toEqual([]);
    expect(result.processes).toEqual([expect.objectContaining({ pid: 42, application: "node" })]);
    expect(commands).toEqual(expectedCommands);
  },
);

it.each([0, 1])(
  "preserves partial lsof results and reports a warning with exit %s",
  async (code) => {
    const service = new SystemProcesses({
      platform: "darwin",
      runCommand: async (file) => {
        if (file === "ps") return { stdout: inspectionProcesses, stderr: "" };
        if (file === "df") return { stdout: "", stderr: "" };
        const result = {
          stdout: inspectionPorts,
          stderr: "lsof: WARNING: cannot stat file system",
        };
        if (code === 1) throw Object.assign(new Error("partial inspection"), { code, ...result });
        return result;
      },
    });
    const result = await service.list();
    expect(result.ports).toEqual([inspectionPort]);
    expect(result.portError).toBe("部分端口信息无法读取，请确认主机读取权限");
  },
);

it("treats lsof exit 1 with no output as an empty port list", async () => {
  const service = new SystemProcesses({
    platform: "darwin",
    runCommand: async (file) => {
      if (file === "ps") return { stdout: inspectionProcesses, stderr: "" };
      if (file === "df") return { stdout: "", stderr: "" };
      throw Object.assign(new Error("no sockets"), { code: 1, stdout: "", stderr: "" });
    },
  });
  expect(await service.list()).toMatchObject({ ports: [], portError: null });
});

it("treats successful empty ss output as an empty port list", async () => {
  const service = new SystemProcesses({
    platform: "linux",
    runCommand: async (file) => ({ stdout: file === "ps" ? inspectionProcesses : "", stderr: "" }),
  });
  expect(await service.list()).toMatchObject({ ports: [], portError: null });
});

it("computes total and per-core CPU usage from counter deltas", () => {
  const result = computeCpuUsage(
    [
      { user: 100, nice: 0, sys: 100, idle: 800, irq: 0 },
      { user: 50, nice: 0, sys: 50, idle: 900, irq: 0 },
    ],
    [
      { user: 150, nice: 0, sys: 125, idle: 925, irq: 0 },
      { user: 100, nice: 0, sys: 100, idle: 1000, irq: 0 },
    ],
  );
  expect(result.cores).toEqual([
    { index: 0, usagePercent: 37.5 },
    { index: 1, usagePercent: 50 },
  ]);
  expect(result.usagePercent).toBe(43.8);
  expect(
    computeCpuUsage(
      [{ user: 1, nice: 0, sys: 1, idle: 1, irq: 0 }],
      [{ user: 1, nice: 0, sys: 1, idle: 1, irq: 0 }],
    ).usagePercent,
  ).toBe(0);
});

it("parses local disk volumes and filters pseudo and macOS system mounts", () => {
  const output = [
    "Filesystem     1024-blocks      Used Available Capacity  Mounted on",
    "/dev/disk3s3s1   1000   100   900     6%    /",
    "devfs                  270       270         0   100%    /dev",
    "/dev/disk3s6     1000       300       700    15%    /System/Volumes/VM",
    "map auto_home            0         0         0   100%    /System/Volumes/Data/home",
    "/dev/disk3s1     1000       800       200    79%    /System/Volumes/Data",
    "/dev/disk4s1      500       250       250    50%    /Volumes/My Disk",
  ].join("\n");
  expect(parseDiskVolumes(output, "darwin")).toEqual([
    {
      filesystem: "/dev/disk3s1",
      mountPoint: "/System/Volumes/Data",
      totalBytes: 1000 * 1024,
      usedBytes: 800 * 1024,
      availableBytes: 200 * 1024,
      usagePercent: 79,
    },
    {
      filesystem: "/dev/disk4s1",
      mountPoint: "/Volumes/My Disk",
      totalBytes: 500 * 1024,
      usedBytes: 250 * 1024,
      availableBytes: 250 * 1024,
      usagePercent: 50,
    },
    {
      filesystem: "/dev/disk3s3s1",
      mountPoint: "/",
      totalBytes: 1000 * 1024,
      usedBytes: 100 * 1024,
      availableBytes: 900 * 1024,
      usagePercent: 6,
    },
  ]);
  expect(
    parseDiskVolumes(
      [
        "Filesystem 1024-blocks Used Available Capacity Mounted on",
        "tmpfs 100 100 0 100% /run",
        "overlay 100 40 60 40% /",
        "shm 50 10 40 20% /dev/shm",
      ].join("\n"),
      "linux",
    ),
  ).toEqual([
    {
      filesystem: "overlay",
      mountPoint: "/",
      totalBytes: 100 * 1024,
      usedBytes: 40 * 1024,
      availableBytes: 60 * 1024,
      usagePercent: 40,
    },
  ]);
  expect(parseDuKilobytes("123\t/tmp/path with spaces\n")).toBe(123 * 1024);
  expect(parseDuKilobytes("unexpected")).toBeNull();
});

it("returns host CPU and disk information with the system inspection", async () => {
  const commands: string[] = [];
  const service = new SystemProcesses({
    platform: "darwin",
    cpuSampleMs: 0,
    runCommand: async (file) => {
      commands.push(file);
      if (file === "ps") return { stdout: inspectionProcesses, stderr: "" };
      if (file === "lsof") return { stdout: inspectionPorts, stderr: "" };
      if (file === "df")
        return {
          stdout:
            "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1 1000 800 200 79% /System/Volumes/Data\n",
          stderr: "",
        };
      throw new Error(`unexpected command ${file}`);
    },
  });
  const result = await service.list();
  expect(commands).toEqual(["ps", "lsof", "df"]);
  expect(result.host).toEqual(
    expect.objectContaining({
      platform: "darwin",
      arch: process.arch,
      hostname: expect.any(String),
    }),
  );
  expect(result.cpu).toMatchObject({
    usagePercent: expect.any(Number),
    coreCount: result.cpu!.cores.length,
    memoryTotalBytes: expect.any(Number),
    memoryAvailableBytes: expect.any(Number),
    uptimeSeconds: expect.any(Number),
  });
  expect(result.cpu!.loadAverage).toHaveLength(3);
  expect(result.disk?.volumes).toEqual([
    {
      filesystem: "/dev/disk3s1",
      mountPoint: "/System/Volumes/Data",
      totalBytes: 1000 * 1024,
      usedBytes: 800 * 1024,
      availableBytes: 200 * 1024,
      usagePercent: 79,
    },
  ]);
  expect(result.diskError).toBeNull();
});

it("keeps processes visible and explains a disk read failure", async () => {
  const service = new SystemProcesses({
    platform: "darwin",
    cpuSampleMs: 0,
    runCommand: async (file) => {
      if (file === "ps") return { stdout: inspectionProcesses, stderr: "" };
      if (file === "lsof") return { stdout: inspectionPorts, stderr: "" };
      throw Object.assign(new Error("no df"), { code: "ENOENT", stdout: "", stderr: "" });
    },
  });
  const result = await service.list();
  expect(result.diskError).toBe("磁盘检查失败：主机未安装 df，请安装后重试");
  expect(result.disk?.volumes).toEqual([]);
  expect(result.processes).toHaveLength(1);
});

it("suggests Paseo logs and cache directories with bounded scans and caches results", async () => {
  const root = mkdtempSync(join(tmpdir(), "paseo-disk-scan-"));
  try {
    const home = join(root, "paseo");
    const userHome = join(root, "user");
    mkdirSync(join(home, "cache"), { recursive: true });
    mkdirSync(join(home, "recovery"), { recursive: true });
    mkdirSync(join(home, "deployments"), { recursive: true });
    mkdirSync(join(home, "projects"), { recursive: true });
    mkdirSync(join(userHome, ".npm", "_cacache"), { recursive: true });
    const rotatedLog = join(home, "20261220-1324-01-daemon.log");
    writeFileSync(rotatedLog, "x".repeat(2048));
    writeFileSync(join(home, "daemon.log"), "y".repeat(4096));
    const calls: string[] = [];
    let recoveryFailed = false;
    const service = new SystemProcesses({
      platform: "darwin",
      home,
      userHome,
      runCommand: async (file, args) => {
        expect(file).toBe("du");
        calls.push(args[1]!);
        if (args[1] === join(home, "recovery") && !recoveryFailed) {
          recoveryFailed = true;
          throw Object.assign(new Error("du timeout"), {
            code: "ETIMEDOUT",
            killed: true,
            stdout: "",
            stderr: "",
          });
        }
        const kilobytes = args[1] === join(home, "cache") ? 3 : 2;
        return { stdout: `${kilobytes}\t${args[1]}\n`, stderr: "" };
      },
    });
    const scan = await service.scanDiskCleanup();
    expect(scan.scanError).toBeNull();
    expect(scan.suggestions).toContainEqual({
      id: "paseo-log:20261220-1324-01-daemon.log",
      category: "paseo-log",
      path: rotatedLog,
      sizeBytes: 2048,
      risk: "safe",
    });
    expect(scan.suggestions).toContainEqual({
      id: "paseo-cache",
      category: "paseo-cache",
      path: join(home, "cache"),
      sizeBytes: 3 * 1024,
      risk: "safe",
    });
    expect(scan.suggestions).toContainEqual({
      id: "paseo-recovery",
      category: "paseo-recovery",
      path: join(home, "recovery"),
      sizeBytes: null,
      risk: "caution",
    });
    expect(scan.suggestions).toContainEqual({
      id: "npm-cache",
      category: "package-cache",
      path: join(userHome, ".npm", "_cacache"),
      sizeBytes: 2 * 1024,
      risk: "safe",
    });
    expect(scan.suggestions.some((item) => item.path.endsWith("/daemon.log"))).toBe(false);
    expect(scan.suggestions.some((item) => item.path.endsWith("/projects"))).toBe(false);
    expect(calls.sort()).toEqual(
      [
        join(home, "cache"),
        join(home, "deployments"),
        join(home, "recovery"),
        join(userHome, ".npm", "_cacache"),
      ].sort(),
    );
    const callsAfterScan = calls.length;
    await expect(service.scanDiskCleanup()).resolves.toEqual(scan);
    expect(calls.length).toBe(callsAfterScan);
    await service.scanDiskCleanup(true);
    expect(calls.length).toBeGreaterThan(callsAfterScan);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
