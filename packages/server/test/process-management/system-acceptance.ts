import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { manageProcess } from "@getpaseo/client";

const built = new URL("../../dist/server/server/test-utils/", import.meta.url);
const { createTestPaseoDaemon } = await import(new URL("paseo-daemon.js", built).href);
const { DaemonClient } = await import(new URL("daemon-client.js", built).href);
const daemon = await createTestPaseoDaemon({
  agentClients: {},
  mcpEnabled: false,
  relayEnabled: false,
});
const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
const children: ReturnType<typeof spawn>[] = [];
try {
  await client.connect();
  assert.equal(client.getLastServerInfoMessage()?.features?.systemProcesses, true);
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    const child = spawn(
      process.execPath,
      [
        "-e",
        "const tcp=require('net').createServer();tcp.listen(0,'127.0.0.1',()=>{const udp=require('dgram').createSocket('udp4');udp.bind(0,'127.0.0.1',()=>udp.connect(9,'127.0.0.1',()=>console.log([tcp.address().port,udp.address().port].join(','))))})",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    children.push(child);
    const [chunk] = await once(child.stdout!, "data");
    const [port, udpPort] = String(chunk).trim().split(",").map(Number);
    const result = await manageProcess(client, { type: "system-list" });
    assert.equal(result.capabilities.systemProcesses, true);
    assert.equal(result.system?.portError, null);
    const row = result.system?.processes.find((item) => item.pid === child.pid);
    assert.ok(row?.canKill);
    assert.ok(
      result.system?.ports.some(
        (item) => item.pid === child.pid && item.port === port && item.protocol === "TCP",
      ),
    );
    assert.ok(
      result.system?.ports.some(
        (item) => item.pid === child.pid && item.port === udpPort && item.protocol === "UDP",
      ),
    );
    console.log(`PASS system RPC TCP and connected UDP pid=${child.pid}`);
    await assert.rejects(
      manageProcess(client, {
        type: "system-kill",
        pid: row.pid,
        identityToken: "0".repeat(64),
        signal,
      }),
      /身份/,
    );
    const self = result.system?.processes.find((item) => item.pid === process.pid);
    assert.ok(self && !self.canKill);
    await assert.rejects(
      manageProcess(client, {
        type: "system-kill",
        pid: self.pid,
        identityToken: self.identityToken,
        signal,
      }),
      /保护/,
    );
    const exited = once(child, "exit");
    const killed = await manageProcess(client, {
      type: "system-kill",
      pid: row.pid,
      identityToken: row.identityToken,
      signal,
    });
    assert.deepEqual(killed.system?.killResult, { pid: child.pid, signal });
    await exited;
    const refreshed = await manageProcess(client, { type: "system-list" });
    assert.ok(!refreshed.system?.processes.some((item) => item.pid === child.pid));
    assert.ok(!refreshed.system?.ports.some((item) => item.pid === child.pid));
    console.log(`PASS system RPC ${signal} temporary pid=${child.pid} port=${port}`);
  }
  console.log(`PASS isolated system daemon port=${daemon.port}`);
} finally {
  for (const child of children)
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await client.close();
  await daemon.close();
}
