import { expect, it } from "vitest";
import { spawn } from "node:child_process";
import { identity, matches } from "./system.js";
import { initialRuntime } from "./store.js";
import { stopOwned } from "./worker.js";

it("escalates the owned group when the leader exits but a child ignores TERM", async () => {
  const code = `const c=require('child_process').spawn(process.execPath,['-e', "process.on('SIGTERM',()=>{}); console.log(process.pid); setInterval(()=>{},1000)"],{stdio:['ignore','pipe','ignore']});c.stdout.pipe(process.stdout);setInterval(()=>{},1000);`;
  const child = spawn(process.execPath, ["-e", code], {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const pid = await new Promise<number>((resolve, reject) => {
    child.stdout!.once("data", (data) => resolve(Number(String(data).trim())));
    child.once("error", reject);
  });
  const target = await identity(child.pid!);
  const descendant = await identity(pid);
  expect(target).not.toBeNull();
  expect(descendant).not.toBeNull();
  try {
    const runtime = { ...initialRuntime(), identity: target, ownedGroup: true };
    await stopOwned(
      {
        name: "Group",
        command: "unused",
        cwd: process.cwd(),
        port: 65534,
        autoStart: false,
        autoRestart: false,
        kind: "command",
        startupTimeoutMs: 1000,
        stopTimeoutMs: 200,
      },
      runtime,
    );
    expect(await matches(descendant)).toBe(false);
    expect(runtime.identity).toBeNull();
  } finally {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {}
  }
});
it("cleans a retained verified group after the leader already exited", async () => {
  const code = `const c=require('child_process').spawn(process.execPath,['-e', "process.on('SIGTERM',()=>{}); console.log(process.pid); setInterval(()=>{},1000)"],{stdio:['ignore','pipe','ignore']});c.stdout.pipe(process.stdout);setInterval(()=>{},1000);`;
  const child = spawn(process.execPath, ["-e", code], {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const pid = await new Promise<number>((resolve) =>
    child.stdout!.once("data", (data) => resolve(Number(String(data).trim()))),
  );
  const target = await identity(child.pid!);
  const descendant = await identity(pid);
  process.kill(child.pid!, "SIGTERM");
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try {
    const runtime = { ...initialRuntime(), identity: target, ownedGroup: true };
    await stopOwned(
      {
        name: "Group",
        command: "unused",
        cwd: process.cwd(),
        port: 65534,
        autoStart: false,
        autoRestart: false,
        kind: "command",
        startupTimeoutMs: 1000,
        stopTimeoutMs: 200,
      },
      runtime,
      [descendant!],
    );
    expect(await matches(descendant)).toBe(false);
  } finally {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {}
  }
});
