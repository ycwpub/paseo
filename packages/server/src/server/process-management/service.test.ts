import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile, access, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProcessManagementService } from "./service.js";
import { LaunchdAdapter, NativeFerryLaunchd } from "./launchd.js";
import { initialRuntime } from "./store.js";
import * as system from "./system.js";
import * as ferry from "./ferry.js";
import { SystemProcesses } from "./system-processes.js";

const homes: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
const candidate = {
  pid: 12345,
  startedAt: "2026-12-15T00:00:00.000Z",
  commandLine: "node server.js",
};
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "paseo-service-extraction-"));
  homes.push(home);
  const service = new ProcessManagementService(home);
  const config = {
    id: "fixture",
    name: "Fixture",
    command: candidate.commandLine,
    cwd: home,
    port: 19891,
    autoStart: false,
    autoRestart: false,
    kind: "command" as const,
    startupTimeoutMs: 1000,
    stopTimeoutMs: 1000,
  };
  await service.store.saveConfig(config);
  return { service, config };
}
it.each([
  [true, [12345], true, "healthy", "stopped", "running", "listening"],
  [true, [12345], true, "disabled", "failed", "running", "listening"],
  [true, [12345], true, "unhealthy", "running", "failed", "listening"],
  [true, [12345], true, "unhealthy", "paused", "paused", "listening"],
  [false, [12345], false, "healthy", "running", "external", "occupied"],
  [false, [12345, 12346], false, "healthy", "paused", "external", "occupied"],
  [true, [12345], false, "healthy", "running", "failed", "occupied"],
  [false, [], false, "healthy", "running", "failed", "free"],
  [false, [], false, "healthy", "stopped", "stopped", "free"],
] as const)(
  "preserves snapshot precedence: alive=%s ports=%j owned=%s health=%s runtime=%s",
  async (alive, ports, owned, healthStatus, runtimeStatus, status, portStatus) => {
    const { service, config } = await fixture();
    vi.spyOn(service.store, "runtime").mockResolvedValue({
      ...initialRuntime(),
      identity: candidate,
      status: runtimeStatus,
      restartCount: 3,
    });
    vi.spyOn(system, "matches").mockResolvedValue(alive);
    vi.spyOn(system, "listeners").mockResolvedValue([...ports]);
    vi.spyOn(system, "belongsTo").mockResolvedValue(owned);
    const health = vi.spyOn(system, "health").mockResolvedValue(healthStatus);
    const observed = vi.spyOn(system, "identity").mockResolvedValue(candidate);
    const snapshot = await service.snapshot(config.id);
    expect(snapshot).toMatchObject({ status, portStatus, restartCount: 3 });
    expect(snapshot.healthStatus).toBe(alive && owned ? healthStatus : "unchecked");
    expect(health).toHaveBeenCalledTimes(alive && owned ? 1 : 0);
    expect(observed).toHaveBeenCalledTimes(!alive && ports.length === 1 ? 1 : 0);
    expect(snapshot.pid).toBe(alive || ports.length === 1 ? candidate.pid : null);
    expect(snapshot.startedAt).toBe(alive || ports.length === 1 ? candidate.startedAt : null);
  },
);
it.each([false, true])(
  "redacts public config and snapshot errors (inspection failure=%s)",
  async (failure) => {
    const { service, config } = await fixture();
    vi.stubEnv("PASEO_EXTRACTION_SECRET", "opaque-value-123");
    await service.store.saveConfig({
      ...config,
      command: "node --token opaque-value-123",
      env: { TOKEN: "PASEO_EXTRACTION_SECRET" },
    });
    vi.spyOn(service.store, "runtime").mockResolvedValue({
      ...initialRuntime(),
      error: "opaque-value-123",
    });
    vi.spyOn(system, "matches").mockResolvedValue(false);
    const listeners = vi.spyOn(system, "listeners");
    if (failure) listeners.mockRejectedValue(new Error("opaque-value-123"));
    else listeners.mockResolvedValue([]);
    const snapshot = await service.snapshot(config.id);
    expect(snapshot.config.env).toEqual({ TOKEN: "PASEO_EXTRACTION_SECRET" });
    expect(snapshot.config.command).toContain("[REDACTED]");
    expect(snapshot.error).toBe("[REDACTED]");
    expect(snapshot.status).toBe(failure ? "unknown" : "stopped");
    expect(JSON.stringify(snapshot)).not.toContain("opaque-value-123");
  },
);
it("refuses configuration changes while native Ferry is running", async () => {
  const { service, config } = await fixture();
  await service.store.saveConfig({ ...config, kind: "ferry" });
  vi.spyOn(system, "matches").mockResolvedValue(false);
  const inspect = vi.spyOn(ferry, "inspectFerry").mockResolvedValue(candidate);
  const configure = vi.spyOn(LaunchdAdapter.prototype, "configure");
  await expect(service.manage({ type: "save", config })).rejects.toThrow("Stop the native Ferry");
  expect(inspect).toHaveBeenCalledWith(service.home, { ...config, kind: "ferry" });
  expect(configure).not.toHaveBeenCalled();
});
it("observes native Ferry identity without persisting snapshot observations", async () => {
  const { service, config } = await fixture();
  await service.store.saveConfig({ ...config, kind: "ferry" });
  vi.spyOn(system, "matches").mockImplementation(async (expected) => expected === candidate);
  vi.spyOn(ferry, "inspectFerry").mockResolvedValue(candidate);
  vi.spyOn(system, "listeners").mockResolvedValue([candidate.pid]);
  vi.spyOn(system, "belongsTo").mockResolvedValue(true);
  vi.spyOn(system, "health").mockResolvedValue("healthy");
  expect(await service.snapshot(config.id)).toMatchObject({
    status: "running",
    pid: candidate.pid,
  });
  expect((await service.store.runtime(config.id)).identity).toBeNull();
});
it("waits for worker-applied takeover and preserves the adoption revision", async () => {
  const { service, config } = await fixture();
  vi.spyOn(SystemProcesses.prototype, "list").mockResolvedValue({
    processes: [{ pid: candidate.pid, canKill: true }],
  } as never);
  vi.spyOn(system, "listeners").mockResolvedValue([candidate.pid]);
  vi.spyOn(system, "identity").mockResolvedValue(candidate);
  vi.spyOn(system, "matches").mockResolvedValue(true);
  vi.spyOn(system, "belongsTo").mockResolvedValue(true);
  vi.spyOn(system, "health").mockResolvedValue("disabled");
  let reads = 0;
  vi.spyOn(service.store, "runtime").mockImplementation(async () => ({
    ...initialRuntime(),
    worker: candidate,
    identity: candidate,
    status: "running",
    appliedRevision: ++reads < 3 ? "stale" : (await service.store.control(config.id)).revision,
  }));
  const saveRuntime = vi.spyOn(service.store, "saveRuntime");
  expect((await service.manage({ type: "takeover", id: config.id })).processes[0].status).toBe(
    "running",
  );
  expect(reads).toBeGreaterThanOrEqual(4);
  expect(saveRuntime).not.toHaveBeenCalled();
  const control = await service.store.control(config.id);
  expect(
    JSON.parse(await readFile(join(service.store.directory(config.id), "takeover.json"), "utf8")),
  ).toEqual({ revision: control.revision, identity: candidate });
  expect(control).toMatchObject({ desired: "running", resetBudget: true });
});
it("returns paginated events alongside logs", async () => {
  const { service, config } = await fixture();
  vi.spyOn(system, "matches").mockResolvedValue(false);
  vi.spyOn(system, "listeners").mockResolvedValue([]);
  await service.store.event(config.id, "saved", "first");
  await service.store.event(config.id, "saved", "second");
  await service.store.appendLog(config.id, "stdout", "token=secret\n");
  const first = await service.manage({
    type: "logs",
    id: config.id,
    eventLimit: 1,
    eventType: "saved",
  });
  expect(first.events?.map((event) => event.message)).toEqual(["first"]);
  expect(first.logs).toContain("token=[REDACTED]");
  expect(first.eventCursor).toEqual(expect.any(String));
  const next = await service.manage({
    type: "logs",
    id: config.id,
    eventLimit: 1,
    eventType: "saved",
    eventCursor: first.eventCursor!,
  });
  expect(next.events?.map((event) => event.message)).toEqual(["second"]);
});
it.each(["start", "stop", "restart"] as const)(
  "refuses %s when multiple external listeners are ambiguous",
  async (type) => {
    const { service, config } = await fixture();
    vi.spyOn(system, "matches").mockResolvedValue(false);
    vi.spyOn(system, "listeners").mockResolvedValue([candidate.pid, 12346]);
    await expect(service.manage({ type, id: config.id })).rejects.toThrow("多个监听");
    expect((await service.store.runtime(config.id)).worker).toBeNull();
  },
);
it("protects Paseo and other users during external manual control", async () => {
  const { service, config } = await fixture();
  vi.spyOn(system, "matches").mockResolvedValue(false);
  vi.spyOn(system, "listeners").mockResolvedValue([candidate.pid]);
  vi.spyOn(system, "identity").mockResolvedValue(candidate);
  vi.spyOn(SystemProcesses.prototype, "list").mockResolvedValue({
    processes: [
      { pid: candidate.pid, canKill: false, protectedReason: "受保护的系统或 Paseo 进程" },
    ],
  } as never);
  await expect(service.manage({ type: "stop", id: config.id })).rejects.toThrow("保护");
  expect((await service.store.runtime(config.id)).worker).toBeNull();
});
it("preserves raw credentials when saving a name-only edit of public configuration", async () => {
  const { service, config } = await fixture();
  vi.stubEnv("PASEO_EXTRACTION_SECRET", "opaque-value-123");
  vi.spyOn(system, "matches").mockResolvedValue(false);
  vi.spyOn(system, "listeners").mockResolvedValue([]);
  const raw = {
    ...config,
    name: "opaque-value-123 service",
    cwd: join(config.cwd, "opaque-value-123"),
    command: "node --token opaque-value-123",
    executable: "/bin/opaque-value-123",
    args: ["--token", "opaque-value-123", "--port", "19891"],
    healthUrl: "http://user:opaque-value-123@localhost:19891/health",
    stopCommand: "stop --token opaque-value-123",
    statusCommand: "status --token opaque-value-123",
    env: { TOKEN: "PASEO_EXTRACTION_SECRET" },
  };
  await service.manage({ type: "save", config: raw });
  const projected = await service.store.publicConfig(config.id);
  expect(projected.command).toContain("[REDACTED]");
  expect(projected.args).toContain("[REDACTED]");
  await service.manage({ type: "save", config: projected });
  expect(await service.store.config(config.id)).toEqual(raw);
  await service.manage({ type: "save", config: { ...projected, name: "Renamed" } });
  expect(await service.store.config(config.id)).toEqual({ ...raw, name: "Renamed" });
  await expect(
    service.manage({
      type: "save",
      config: { ...projected, name: "Renamed", args: [...projected.args!, "changed"] },
    }),
  ).rejects.toThrow("redacted field 'args'");
  expect(await service.store.config(config.id)).toEqual({ ...raw, name: "Renamed" });
});
it.each([
  "name",
  "cwd",
  "command",
  "executable",
  "args",
  "healthUrl",
  "stopCommand",
  "statusCommand",
] as const)(
  "rejects changed redacted %s without overwriting existing configuration",
  async (field) => {
    const { service, config } = await fixture();
    vi.spyOn(system, "matches").mockResolvedValue(false);
    const value =
      field === "args" ? ["[REDACTED]", "changed"] : "http://localhost/[REDACTED]-changed";
    await expect(
      service.manage({ type: "save", config: { ...config, [field]: value } }),
    ).rejects.toThrow("redacted");
    expect(await service.store.config(config.id)).toEqual(config);
  },
);
it("accepts explicit credential replacements and rejects redacted new configurations", async () => {
  const { service, config } = await fixture();
  vi.spyOn(system, "matches").mockResolvedValue(false);
  vi.spyOn(system, "listeners").mockResolvedValue([]);
  const changed = {
    ...config,
    command: "node --token replacement-secret",
    args: ["--token", "replacement-secret"],
  };
  await service.manage({ type: "save", config: changed });
  expect(await service.store.config(config.id)).toEqual(changed);
  await expect(
    service.manage({
      type: "save",
      config: { ...config, id: "new", command: "node --token [REDACTED]" },
    }),
  ).rejects.toThrow("redacted");
});
it("refuses configuration changes while only the worker is alive", async () => {
  const { service, config } = await fixture();
  vi.spyOn(service.store, "runtime").mockResolvedValue({ ...initialRuntime(), worker: candidate });
  vi.spyOn(system, "matches").mockImplementation(async (expected) => expected === candidate);
  await expect(
    service.manage({ type: "save", config: { ...config, name: "Changed" } }),
  ).rejects.toThrow("Stop the service");
  expect(await service.store.config(config.id)).toEqual(config);
});
it("times out takeover unless the worker applies the requested revision", async () => {
  const { service, config } = await fixture();
  vi.spyOn(SystemProcesses.prototype, "list").mockResolvedValue({
    processes: [{ pid: candidate.pid, canKill: true }],
  } as never);
  vi.spyOn(system, "listeners").mockResolvedValue([candidate.pid]);
  vi.spyOn(system, "identity").mockResolvedValue(candidate);
  vi.spyOn(system, "matches").mockResolvedValue(true);
  vi.spyOn(service.store, "runtime").mockResolvedValue({
    ...initialRuntime(),
    worker: candidate,
    identity: candidate,
    status: "running",
  });
  vi.spyOn(service.store, "event").mockImplementation(async () => {
    vi.spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValue(31000);
  });
  await expect(service.manage({ type: "takeover", id: config.id })).rejects.toThrow(
    "Process operation timed out",
  );
});
it("persists configuration without starting a service and survives service recreation", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-service-test-"));
  homes.push(home);
  const config = {
    name: "HTTP",
    command: "node server.js",
    cwd: home,
    port: 19891,
    autoStart: false,
    autoRestart: false,
    kind: "command" as const,
    startupTimeoutMs: 1000,
    stopTimeoutMs: 1000,
  };
  const result = await new ProcessManagementService(home).manage({ type: "save", config });
  expect(result.processes).toHaveLength(1);
  expect(result.processes[0]).toMatchObject({ config, status: "stopped", pid: null });
  expect((await new ProcessManagementService(home).manage({ type: "list" })).processes[0].id).toBe(
    result.processes[0].id,
  );
  await expect(
    new ProcessManagementService(home).manage({ type: "stop", id: "../escape" }),
  ).rejects.toThrow();
});
it("rejects shared Ferry login policy before creating any native plist", async () => {
  vi.spyOn(system, "listeners").mockResolvedValue([]);
  vi.spyOn(ferry, "inspectFerry").mockResolvedValue(null);
  const home = await mkdtemp(join(tmpdir(), "paseo-shared-ferry-"));
  homes.push(home);
  const service = new ProcessManagementService(home);
  const config = {
    id: "shared-observer",
    name: "Shared Ferry",
    command: "ferry start",
    cwd: home,
    port: 8790,
    autoStart: true,
    autoRestart: false,
    kind: "ferry" as const,
    startupTimeoutMs: 1000,
    stopTimeoutMs: 1000,
  };
  await expect(service.manage({ type: "save", config })).rejects.toThrow("手动启停");
  await expect(access(new NativeFerryLaunchd(home).path(config.id))).rejects.toThrow();
  await expect(
    access(join(service.store.directory(config.id), "ferry-native.plist")),
  ).rejects.toThrow();
  await service.manage({ type: "save", config: { ...config, autoStart: false } });
  await expect(
    access(join(service.store.directory(config.id), "ferry-native.plist")),
  ).rejects.toThrow();
  expect(() =>
    ferry.assertFerryControl({ ...config, autoStart: false, executable: "ferry" }),
  ).not.toThrow();
  await service.manage({ type: "remove", id: config.id });
});
it("runs a real isolated HTTP service, refuses live edits, and stops without automatic resurrection", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-service-real-"));
  homes.push(home);
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  await writeFile(
    join(home, "server.cjs"),
    `const http=require('http');console.log('token=supersecret');http.createServer((q,s)=>s.end('ok')).listen(${port},'127.0.0.1');`,
  );
  const service = new ProcessManagementService(home);
  const config = {
    id: "real",
    name: "Real HTTP",
    command: `${process.execPath} server.cjs`,
    cwd: home,
    port,
    healthUrl: `http://127.0.0.1:${port}`,
    autoStart: false,
    autoRestart: true,
    kind: "command" as const,
    startupTimeoutMs: 5000,
    stopTimeoutMs: 2000,
  };
  await service.manage({ type: "save", config });
  try {
    const result = await service.manage({ type: "start", id: "real" });
    expect(result.processes[0]).toMatchObject({
      status: "running",
      portStatus: "listening",
      healthStatus: "healthy",
    });
    await expect(
      service.manage({ type: "save", config: { ...config, command: "false" } }),
    ).rejects.toThrow("Stop");
    expect((await service.manage({ type: "logs", id: "real" })).logs).toContain("token=[REDACTED]");
    await new ProcessManagementService(home).manage({ type: "stop", id: "real" });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect((await service.manage({ type: "list" })).processes[0].status).toBe("stopped");
  } finally {
    await service.manage({ type: "stop", id: "real" }).catch(() => {});
    await service.manage({ type: "remove", id: "real" });
  }
});
