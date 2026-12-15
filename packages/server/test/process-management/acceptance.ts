import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:net";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { manageProcess } from "@getpaseo/client";
import { ProcessManagementService } from "../../src/server/process-management/service.js";
import {
  NativeFerryLaunchd,
  nativeFerryLabel,
} from "../../src/server/process-management/launchd.js";
import { listeners } from "../../src/server/process-management/system.js";
import { inspectFerry } from "../../src/server/process-management/ferry.js";
import { access } from "node:fs/promises";

const built = new URL("../../dist/server/server/test-utils/", import.meta.url);
const { createTestPaseoDaemon } = await import(new URL("paseo-daemon.js", built).href);
const { DaemonClient } = await import(new URL("daemon-client.js", built).href);
let daemon = await createTestPaseoDaemon({
  agentClients: {},
  mcpEnabled: false,
  relayEnabled: false,
});
let client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
const cli = fileURLToPath(new URL("../../../cli/dist/index.js", import.meta.url));
const ferryBin = process.env.FERRY_BIN ?? "/Users/bytedance/.nvm/versions/node/v24.18.0/bin/ferry";
const exec = promisify(execFile);
const probe = createServer();
await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
const port = (probe.address() as { port: number }).port;
await new Promise<void>((resolve) => probe.close(() => resolve()));
await writeFile(
  join(daemon.paseoHome, "http.cjs"),
  `require('http').createServer((q,s)=>s.end('ok')).listen(${port},'127.0.0.1'); console.log('token=privatevalue');`,
);
try {
  await client.connect();
  assert.equal(client.getLastServerInfoMessage()?.features?.processManagement, true);
  await manageProcess(client, {
    type: "save",
    config: {
      id: "acceptance",
      name: "Acceptance",
      command: "ignored shell text",
      executable: process.execPath,
      args: ["http.cjs"],
      cwd: daemon.paseoHome,
      port,
      autoStart: false,
      autoRestart: true,
      kind: "command",
      startupTimeoutMs: 5000,
      stopTimeoutMs: 2000,
    },
  });
  const pushed: unknown[] = [];
  const unsubscribe = client.subscribeRawMessages((message: { type: string }) => {
    if (message.type === "process_management.changed") pushed.push(message);
  });
  assert.equal(
    typeof (await manageProcess(client, { type: "list", subscribe: true })).subscriptionId,
    "string",
  );
  const run = async (action: string) => {
    const result = await exec(
      process.execPath,
      [
        cli,
        "process",
        action,
        ...(action === "ls" ? [] : ["acceptance"]),
        "--host",
        `127.0.0.1:${daemon.port}`,
        "--json",
      ],
      { timeout: 30000, env: { ...process.env, PASEO_HOME: daemon.paseoHome } },
    );
    console.log(`CLI ${action}: ${result.stdout.trim()}`);
    return result;
  };
  assert.match((await run("start")).stdout, /running/);
  const pushDeadline = Date.now() + 6000;
  while (!pushed.length && Date.now() < pushDeadline)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(pushed.length);
  unsubscribe();
  console.log("PASS correlated push subscription");
  await client.close();
  await daemon.daemon.stop();
  assert.equal((await fetch(`http://127.0.0.1:${port}`)).ok, true);
  console.log("Independent worker survived daemon shutdown");
  daemon = await createTestPaseoDaemon({
    agentClients: {},
    mcpEnabled: false,
    relayEnabled: false,
    paseoHomeRoot: join(daemon.paseoHome, ".."),
    staticDir: daemon.staticDir,
  });
  client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  await client.connect();
  assert.equal((await manageProcess(client, { type: "list" })).processes[0].status, "running");
  assert.match((await run("logs")).stdout, /\[REDACTED\]/);
  assert.match((await run("restart")).stdout, /running/);
  assert.match((await run("stop")).stdout, /stopped/);
  assert.match((await run("ls")).stdout, /acceptance/);
  if (process.platform === "darwin") {
    const shared = await listeners(8790);
    const reserve = createServer();
    await new Promise<void>((resolve) => reserve.listen(0, "127.0.0.1", resolve));
    const ferryPort = (reserve.address() as { port: number }).port;
    await new Promise<void>((resolve) => reserve.close(() => resolve()));
    const config = {
      id: "native-ferry",
      name: "Native Ferry",
      command: `${JSON.stringify(ferryBin)} start`,
      cwd: daemon.paseoHome,
      port: ferryPort,
      autoStart: true,
      autoRestart: false,
      kind: "ferry" as const,
      startupTimeoutMs: 30000,
      stopTimeoutMs: 10000,
    };
    await manageProcess(client, { type: "save", config });
    const first = (await manageProcess(client, { type: "start", id: config.id })).processes.find(
      (snapshot) => snapshot.id === config.id,
    )!;
    assert.equal(first.status, "running");
    assert.ok(
      await inspectFerry(daemon.paseoHome, {
        ...config,
        executable: ferryBin,
      }),
    );
    const target = `gui/${process.getuid?.()}/${nativeFerryLabel(daemon.paseoHome, config.id)}`;
    assert.match(
      (await exec("launchctl", ["print", target])).stdout,
      new RegExp(`pid = ${first.pid}`),
    );
    console.log(`PASS native loaded scoped job ${target} pid=${first.pid} port=${ferryPort}`);
    const second = (await manageProcess(client, { type: "restart", id: config.id })).processes.find(
      (snapshot) => snapshot.id === config.id,
    )!;
    assert.equal(second.status, "running");
    assert.notEqual(second.pid, first.pid);
    await manageProcess(client, { type: "stop", id: config.id });
    assert.deepEqual(await listeners(ferryPort), []);
    await assert.rejects(exec("launchctl", ["print", target]));
    await manageProcess(client, { type: "remove", id: config.id });
    await assert.rejects(access(new NativeFerryLaunchd(daemon.paseoHome).path(config.id)));
    assert.deepEqual(await listeners(8790), shared);
    console.log(
      "PASS managed native Ferry start/restart/stop, bootout and plist removal; shared 8790 unchanged",
    );
  }
  console.log(`PASS isolated daemon port=${daemon.port} service port=${port}`);
} finally {
  await new ProcessManagementService(daemon.paseoHome)
    .manage({ type: "remove", id: "native-ferry" })
    .catch(() => {});
  await new ProcessManagementService(daemon.paseoHome)
    .manage({ type: "stop", id: "acceptance" })
    .catch(() => {});
  await client.close();
  await daemon.close();
}
