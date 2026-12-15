import { expect, it, vi } from "vitest";
import { mkdtemp, writeFile, rm, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { ProcessManagementService } from "./service.js";
import { workerArguments } from "./launchd.js";
import { initialRuntime } from "./store.js";
import { listeners } from "./system.js";
import * as system from "./system.js";

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "paseo-lifecycle-"));
  const reserve = createServer();
  await new Promise<void>((resolve) => reserve.listen(0, "127.0.0.1", resolve));
  const port = (reserve.address() as { port: number }).port;
  await new Promise<void>((resolve) => reserve.close(() => resolve()));
  await writeFile(
    join(home, "http.cjs"),
    `const fs=require('fs');try{fs.unlinkSync('unhealthy')}catch{};require('http').createServer((q,s)=>{s.statusCode=fs.existsSync('unhealthy')?503:200;s.end('ok')}).listen(${port},'127.0.0.1');let n=0;setInterval(()=>console.log('heartbeat '+process.pid+' '+(++n)),100);`,
  );
  const config = {
    id: "lifecycle",
    name: "Lifecycle",
    command: `${process.execPath} http.cjs`,
    executable: process.execPath,
    args: ["http.cjs"],
    cwd: home,
    port,
    healthUrl: `http://127.0.0.1:${port}`,
    autoStart: false,
    autoRestart: true,
    kind: "command" as const,
    startupTimeoutMs: 5000,
    stopTimeoutMs: 2000,
  };
  const service = new ProcessManagementService(home);
  await service.manage({ type: "save", config });
  return { home, config, service };
}
it("recovers a crashed service, three health failures, and continued logs after worker replacement", async () => {
  const { home, service } = await fixture();
  try {
    const first = (await service.manage({ type: "start", id: "lifecycle" })).processes[0];
    expect(Number.isFinite(Date.parse(first.startedAt!))).toBe(true);
    process.kill(first.pid!, "SIGKILL");
    await expect
      .poll(async () => (await service.snapshot("lifecycle")).restartCount, { timeout: 12000 })
      .toBe(1);
    await expect
      .poll(async () => (await service.snapshot("lifecycle")).status, { timeout: 12000 })
      .toBe("running");
    await writeFile(join(home, "unhealthy"), "yes");
    await expect
      .poll(async () => (await service.snapshot("lifecycle")).restartCount, { timeout: 15000 })
      .toBe(2);
    await expect
      .poll(async () => (await service.snapshot("lifecycle")).healthStatus, { timeout: 12000 })
      .toBe("healthy");
    expect(
      (await service.store.events("lifecycle")).some((event) => event.type === "health-failed"),
    ).toBe(true);
    const live = await service.store.runtime("lifecycle");
    const firstLogs = await service.manage({ type: "logs", id: "lifecycle" });
    process.kill(live.worker!.pid, "SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 600));
    await service.manage({ type: "start", id: "lifecycle" });
    await new Promise((resolve) => setTimeout(resolve, 700));
    const next = await service.manage({ type: "logs", id: "lifecycle", cursor: firstLogs.cursor! });
    expect(next.logs).toContain(`heartbeat ${live.identity!.pid}`);
    expect((await service.snapshot("lifecycle")).pid).toBe(live.identity!.pid);
  } finally {
    await service.manage({ type: "stop", id: "lifecycle" });
    await rm(home, { recursive: true, force: true });
  }
}, 45000);
it("starts at login with stale persisted identity and automatic restart disabled", async () => {
  const { home, config, service } = await fixture();
  await service.store.saveConfig({ ...config, autoStart: true, autoRestart: false });
  await service.store.saveRuntime(config.id, {
    ...initialRuntime(),
    status: "running",
    identity: { pid: 99999999, startedAt: "stale", commandLine: "stale" },
  });
  const worker = spawn(process.execPath, [...workerArguments(home, config.id), "--login"], {
    detached: true,
    stdio: "ignore",
    cwd: process.cwd(),
  });
  worker.unref();
  try {
    await expect
      .poll(async () => (await service.snapshot(config.id)).status, { timeout: 12000 })
      .toBe("running");
    expect((await service.snapshot(config.id)).restartCount).toBe(0);
  } finally {
    await service.manage({ type: "stop", id: config.id });
    await rm(home, { recursive: true, force: true });
  }
}, 15000);
it("restarts an external Ferry through its existing environment without private control credentials", async () => {
  const { home, config, service } = await fixture();
  const executable = join(home, "ferry-fixture.cjs");
  await writeFile(
    executable,
    `#!${process.execPath}
const fs=require('fs');const args=process.argv.slice(2);
if(args[0]==='start') {const child=require('child_process').spawn(process.execPath,[__filename,'__daemon','--port',args[2]],{detached:true,stdio:'ignore'});child.unref();}
else {fs.writeFileSync('launch-home.json',JSON.stringify({home:process.env.HOME,ferryHome:process.env.FERRY_HOME}));require('http').createServer((q,s)=>s.end('ok')).listen(Number(args[2]),'127.0.0.1');}
`,
    { mode: 0o700 },
  );
  await service.manage({
    type: "save",
    config: { ...config, kind: "ferry", command: executable, executable, autoRestart: false },
  });
  const external = spawn(
    process.execPath,
    [executable, "__daemon", "--port", String(config.port)],
    { cwd: home, detached: true, stdio: "ignore" },
  );
  external.unref();
  try {
    await expect.poll(() => listeners(config.port)).toEqual([external.pid]);
    const adopted = (await service.manage({ type: "start", id: config.id })).processes[0]!;
    expect(adopted.pid).toBe(external.pid);
    expect(adopted.status).toBe("running");
    await service.manage({ type: "stop", id: config.id });
    expect(await listeners(config.port)).toEqual([]);
    const started = (await service.manage({ type: "start", id: config.id })).processes[0]!;
    expect(started.status).toBe("running");
    const restarted = (await service.manage({ type: "restart", id: config.id })).processes[0]!;
    expect(restarted.status).toBe("running");
    expect(restarted.pid).not.toBe(started.pid);
    expect((await service.manage({ type: "start", id: config.id })).processes[0]!.pid).toBe(
      restarted.pid,
    );
    const environment = JSON.parse(await readFile(join(home, "launch-home.json"), "utf8"));
    expect(environment.home).toBe(process.env.HOME);
    expect(environment.ferryHome).toBe(process.env.FERRY_HOME);
    await expect(
      access(join(service.store.directory(config.id), "ferry-home", "runtime.json")),
    ).rejects.toThrow();
  } finally {
    await service.manage({ type: "stop", id: config.id }).catch(() => {});
    try {
      process.kill(external.pid!, "SIGKILL");
    } catch {}
    await rm(home, { recursive: true, force: true });
  }
}, 20000);
it("starts an existing external listener without duplication and stops it directly", async () => {
  const { home, config, service } = await fixture();
  const external = spawn(process.execPath, ["http.cjs"], {
    cwd: home,
    detached: true,
    stdio: "ignore",
  });
  external.unref();
  try {
    await expect.poll(() => listeners(config.port)).toEqual([external.pid]);
    const adopted = (await service.manage({ type: "start", id: config.id })).processes[0];
    expect((await service.manage({ type: "start", id: config.id })).processes[0].pid).toBe(
      external.pid,
    );
    expect(adopted.pid).toBe(external.pid);
    expect(adopted.status).toBe("running");
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect((await service.store.runtime(config.id)).identity?.pid).toBe(external.pid);
    await service.manage({ type: "stop", id: config.id });
    expect(await listeners(config.port)).toEqual([]);
  } finally {
    await service.manage({ type: "stop", id: config.id }).catch(() => {});
    try {
      process.kill(external.pid!, "SIGKILL");
    } catch {}
    await rm(home, { recursive: true, force: true });
  }
}, 15000);
it("uses a status command to verify and control a backgrounded generic daemon", async () => {
  const { home, config, service } = await fixture();
  await writeFile(
    join(home, "launcher.cjs"),
    `const child=require('child_process').spawn(process.execPath,['http.cjs'],{detached:true,stdio:'ignore'});require('fs').writeFileSync('daemon.pid',String(child.pid));child.unref();`,
  );
  await service.manage({
    type: "save",
    config: {
      ...config,
      args: ["launcher.cjs"],
      statusCommand: "cat daemon.pid",
      autoRestart: false,
    },
  });
  try {
    const result = await service.manage({ type: "start", id: config.id });
    expect(result.processes[0].status).toBe("running");
    expect((await service.store.runtime(config.id)).ownedGroup).toBe(false);
    await service.manage({ type: "stop", id: config.id });
    expect(await listeners(config.port)).toEqual([]);
  } finally {
    await service.manage({ type: "stop", id: config.id }).catch(() => {});
    await rm(home, { recursive: true, force: true });
  }
}, 15000);

it("stops a verified external listener without a prior start or takeover", async () => {
  const { home, config, service } = await fixture();
  const external = spawn(process.execPath, ["http.cjs"], {
    cwd: home,
    detached: true,
    stdio: "ignore",
  });
  external.unref();
  try {
    await expect.poll(() => listeners(config.port)).toEqual([external.pid]);
    await service.manage({ type: "stop", id: config.id });
    expect(await listeners(config.port)).toEqual([]);
  } finally {
    try {
      process.kill(external.pid!, "SIGKILL");
    } catch {}
    await rm(home, { recursive: true, force: true });
  }
}, 15000);
it("refuses a listener whose identity changes before the worker applies stop", async () => {
  const { home, config, service } = await fixture();
  const external = spawn(process.execPath, ["http.cjs"], {
    cwd: home,
    detached: true,
    stdio: "ignore",
  });
  external.unref();
  try {
    await expect.poll(() => listeners(config.port)).toEqual([external.pid]);
    const inspect = system.identity,
      matches = system.matches;
    const target = await inspect(external.pid!);
    expect(target).not.toBeNull();
    const stale = { ...target!, startedAt: "2000-01-01T00:00:00.000Z" };
    vi.spyOn(system, "identity").mockImplementation(async (pid) =>
      pid === external.pid ? stale : inspect(pid),
    );
    vi.spyOn(system, "matches").mockImplementation(async (value) =>
      value?.startedAt === stale.startedAt ? true : matches(value),
    );
    await expect(service.manage({ type: "stop", id: config.id })).rejects.toThrow(
      "identity or port changed",
    );
    expect(await listeners(config.port)).toEqual([external.pid]);
  } finally {
    vi.restoreAllMocks();
    await service.manage({ type: "stop", id: config.id }).catch(() => {});
    try {
      process.kill(external.pid!, "SIGKILL");
    } catch {}
    await rm(home, { recursive: true, force: true });
  }
}, 15000);
it("refuses manual control of an unrelated listener", async () => {
  const { home, config, service } = await fixture();
  const external = spawn(process.execPath, ["http.cjs"], {
    cwd: home,
    detached: true,
    stdio: "ignore",
  });
  external.unref();
  try {
    await expect.poll(() => listeners(config.port)).toEqual([external.pid]);
    await service.store.saveConfig({
      ...config,
      command: "unrelated command",
      executable: process.execPath,
      args: ["unrelated.cjs"],
    });
    for (const type of ["start", "stop", "restart"] as const)
      await expect(service.manage({ type, id: config.id })).rejects.toThrow(/match/);
    expect(await listeners(config.port)).toEqual([external.pid]);
  } finally {
    try {
      process.kill(external.pid!, "SIGKILL");
    } catch {}
    await rm(home, { recursive: true, force: true });
  }
}, 15000);
