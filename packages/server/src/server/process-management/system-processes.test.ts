import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { SystemProcesses, parseProcesses, parsePorts } from "./system-processes.js";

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
    { pid: 42, application: "node", protocol: "TCP", address: "127.0.0.1", port: 8790 },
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
    { pid: 42, application: "node", protocol: "TCP", address: "::1", port: 8790 },
    { pid: 43, application: "worker", protocol: "TCP", address: "::1", port: 8790 },
    { pid: 42, application: "node", protocol: "UDP", address: "*", port: 5353 },
    { pid: 42, application: "node", protocol: "UDP", address: "127.0.0.1", port: 8888 },
    { pid: 42, application: "node", protocol: "TCP", address: "fe80::1%eth0", port: 8080 },
  ]);
  expect(commands).toEqual(["ps", "ss"]);
});

const inspectionProcesses = "42 1 501 tester 0.0 1024 S Thu Dec 17 00:00:00 2026 /usr/bin/node\n";
const inspectionPorts = "p42\ncnode\nf3\nPTCP\nn127.0.0.1:8790\nTST=LISTEN\n";
const inspectionPort = {
  pid: 42,
  application: "node",
  protocol: "TCP",
  address: "127.0.0.1",
  port: 8790,
};

it("falls back to lsof on Linux only when ss is not installed", async () => {
  const commands: string[] = [];
  const service = new SystemProcesses({
    platform: "linux",
    runCommand: async (file, args) => {
      commands.push(file);
      if (file === "ps") return { stdout: inspectionProcesses, stderr: "" };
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
  expect(commands).toEqual(["ps", "ss", "lsof"]);
});

it.each([
  {
    platform: "darwin",
    code: "ENOENT",
    killed: false,
    message: "端口检查失败：主机未安装 lsof，请安装后重试",
    commands: ["ps", "lsof"],
  },
  {
    platform: "linux",
    code: "ENOENT",
    killed: false,
    message: "端口检查失败：主机未安装 ss 或 lsof，请安装后重试",
    commands: ["ps", "ss", "lsof"],
  },
  {
    platform: "linux",
    code: "EACCES",
    killed: false,
    message: "端口检查失败：没有读取权限，请检查主机用户权限",
    commands: ["ps", "ss"],
  },
  {
    platform: "darwin",
    code: "EPERM",
    killed: false,
    message: "端口检查失败：没有读取权限，请检查主机用户权限",
    commands: ["ps", "lsof"],
  },
  {
    platform: "linux",
    code: "ETIMEDOUT",
    killed: false,
    message: "端口检查超时（5 秒），请重试",
    commands: ["ps", "ss"],
  },
  {
    platform: "darwin",
    code: null,
    killed: true,
    message: "端口检查超时（5 秒），请重试",
    commands: ["ps", "lsof"],
  },
  {
    platform: "linux",
    code: 1,
    killed: false,
    message: "端口检查失败：ss 返回退出码 1，请检查主机读取权限后重试",
    commands: ["ps", "ss"],
  },
  {
    platform: "darwin",
    code: 1,
    killed: true,
    message: "端口检查超时（5 秒），请重试",
    commands: ["ps", "lsof"],
  },
  {
    platform: "darwin",
    code: 2,
    killed: false,
    message: "端口检查失败：lsof 返回退出码 2，请检查主机读取权限后重试",
    commands: ["ps", "lsof"],
  },
  {
    platform: "linux",
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    killed: true,
    message: "端口检查输出超过读取上限，请稍后重试",
    commands: ["ps", "ss"],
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
