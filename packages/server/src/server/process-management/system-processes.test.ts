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
