import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { runDoubaoProcess } from "./process.js";

describe.skipIf(process.platform === "win32")("Doubao process", () => {
  it.each([0, 1])(
    "reclaims its process group when the CLI exits itself with code %s",
    async (code) => {
      let descendant = 0;
      const background = "setInterval(()=>{},1000)";
      const parent = `const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(background)}],{stdio:'ignore'});console.log(c.pid);process.exit(${code})`;
      try {
        const result = await runDoubaoProcess({
          command: process.execPath,
          args: ["-e", parent],
          cwd: process.cwd(),
          env: process.env,
          timeoutMs: 3000,
          onLine: (line) => {
            descendant = Number(line);
          },
        });
        expect(result.exitCode).toBe(code);
        const rows = execFileSync("ps", ["-axo", "pid=,stat="], { encoding: "utf8" });
        const state = rows
          .split("\n")
          .map((line) => line.trim().split(/\s+/))
          .find(([pid]) => Number(pid) === descendant)?.[1];
        expect(state === undefined || state.startsWith("Z")).toBe(true);
      } finally {
        if (descendant) {
          try {
            process.kill(descendant, "SIGKILL");
          } catch {
            /* Already gone. */
          }
        }
      }
    },
  );
  it.skipIf(process.platform === "win32")(
    "kills an owned grandchild after its parent exits",
    async () => {
      const controller = new AbortController();
      let descendant = 0;
      const grandchild =
        "process.on('SIGTERM',()=>{});process.send('ready');setInterval(()=>{},1000)";
      const parent = `const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:['ignore','ignore','ignore','ipc']});c.once('message',()=>console.log(c.pid));setInterval(()=>{},1000)`;
      try {
        await expect(
          runDoubaoProcess({
            command: process.execPath,
            args: ["-e", parent],
            cwd: process.cwd(),
            env: process.env,
            timeoutMs: 3000,
            signal: controller.signal,
            onLine: (line) => {
              descendant = Number(line);
              controller.abort();
            },
          }),
        ).rejects.toThrow(/abort/);
        const rows = execFileSync("ps", ["-axo", "pid=,stat="], { encoding: "utf8" });
        const state = rows
          .split("\n")
          .map((line) => line.trim().split(/\s+/))
          .find(([pid]) => Number(pid) === descendant)?.[1];
        expect(state === undefined || state.startsWith("Z")).toBe(true);
      } finally {
        if (descendant) {
          try {
            process.kill(descendant, "SIGKILL");
          } catch {
            /* Already gone. */
          }
        }
      }
    },
  );
  it("provides regular-file stdin accepted by the native CLI and preserves the prompt", async () => {
    const result = await runDoubaoProcess({
      command: process.execPath,
      args: [
        "-e",
        "const fs=require('node:fs');if(!fs.fstatSync(0).isFile())throw Error('unsupported stdin');process.stdout.write(fs.readFileSync(0,'utf8'))",
      ],
      cwd: process.cwd(),
      env: process.env,
      timeoutMs: 1000,
      input: "你好",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("你好");
  });
  it("preserves split UTF-8 lines and flushes a final line without newline", async () => {
    const lines: string[] = [];
    await runDoubaoProcess({
      command: process.execPath,
      args: [
        "-e",
        "const b=Buffer.from('你好\\n最后'); process.stdout.write(b.subarray(0,1)); setTimeout(()=>process.stdout.write(b.subarray(1)),10)",
      ],
      cwd: process.cwd(),
      env: process.env,
      timeoutMs: 1000,
      onLine: (line) => lines.push(line),
    });
    expect(lines).toEqual(["你好", "最后"]);
  });
  it("waits for the owned process to close after abort and timeout", async () => {
    const controller = new AbortController();
    let pid = 0;
    const operation = runDoubaoProcess({
      command: process.execPath,
      args: ["-e", "process.stdout.write(String(process.pid)+'\\n'); setInterval(()=>{},1000)"],
      cwd: process.cwd(),
      env: process.env,
      timeoutMs: 1000,
      signal: controller.signal,
      onLine: (line) => {
        pid = Number(line);
        controller.abort();
      },
    });
    await expect(operation).rejects.toThrow(/abort/i);
    expect(() => process.kill(pid, 0)).toThrow();
    await expect(
      runDoubaoProcess({
        command: process.execPath,
        args: ["-e", "setInterval(()=>{},1000)"],
        cwd: process.cwd(),
        env: process.env,
        timeoutMs: 20,
      }),
    ).rejects.toThrow(/timed out/);
  });
  it("fails malformed consumers, spawn errors and oversized output with cleanup", async () => {
    await expect(
      runDoubaoProcess({
        command: process.execPath,
        args: ["-e", "console.log('bad');setInterval(()=>{},1000)"],
        cwd: process.cwd(),
        env: process.env,
        timeoutMs: 1000,
        onLine: () => {
          throw new Error("invalid frame");
        },
      }),
    ).rejects.toThrow("invalid frame");
    await expect(
      runDoubaoProcess({
        command: "/nonexistent/doubao",
        args: [],
        cwd: process.cwd(),
        env: process.env,
        timeoutMs: 1000,
      }),
    ).rejects.toThrow();
    await expect(
      runDoubaoProcess({
        command: process.execPath,
        args: ["-e", "process.stdout.write('x'.repeat(100))"],
        cwd: process.cwd(),
        env: process.env,
        timeoutMs: 1000,
        maxOutputBytes: 10,
      }),
    ).rejects.toThrow(/limit/);
  });
});
