import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createWorkerTerminalManager } from "./worker-terminal-manager.js";

it("native shutdown worker joins admitted native create before ACK and physical worker close", async () => {
  const directory = mkdtempSync(join(tmpdir(), "b14-worker-native-"));
  const marker = join(directory, "native-pid");
  const events: { event: string; code?: number | null; signal?: string | null }[] = [];
  const loaderUrl = new URL("./terminal-ts-loader.mjs", import.meta.url).href;
  const loader = `import { register } from "node:module"; import { pathToFileURL } from "node:url"; register(${JSON.stringify(loaderUrl)}, pathToFileURL("./"));`;
  const child = fork(fileURLToPath(new URL("./terminal-worker-process.ts", import.meta.url)), [], {
    execArgv: [
      "--experimental-strip-types",
      "--import",
      `data:text/javascript,${encodeURIComponent(loader)}`,
    ],
    serialization: "advanced",
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  child.on("exit", (code, signal) => events.push({ event: "exit", code, signal }));
  const closed = new Promise<void>((resolve) =>
    child.once("close", (code, signal) => {
      events.push({ event: "close", code, signal });
      resolve();
    }),
  );
  const owner = createWorkerTerminalManager({ forkWorker: () => child });
  let stopping: Promise<void> | undefined;
  let nativePid: number | undefined;
  const creating = owner
    .createTerminal({
      cwd: directory,
      workspaceId: "native-worker",
      command: process.execPath,
      args: [
        "-e",
        `require("node:fs").writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`,
      ],
    })
    .catch((error: Error) => error);
  try {
    await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 10000, interval: 5 });
    nativePid = Number(readFileSync(marker, "utf8"));
    process.kill(nativePid, 0);
    stopping = owner.shutdown();
    expect(owner.shutdown()).toBe(stopping);
    await expect(owner.createTerminal({ cwd: directory, workspaceId: "late" })).rejects.toThrow(
      /shut/i,
    );
    const created = await creating;
    // Some schedulers complete the 50ms create boundary before observing the marker.
    // Both admitted outcomes must retain native ownership until shutdown joins it.
    expect(created instanceof Error || typeof created.id === "string").toBe(true);
    await stopping;
    expect(events.map((event) => event.event)).toEqual(["exit", "close"]);
    expect(events.every((event) => event.code === 0 && event.signal === null)).toBe(true);
    expect(() => process.kill(nativePid!, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    expect(() => process.kill(child!.pid!, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    console.log(
      JSON.stringify({
        event: "worker-native-product-stop",
        executorPid: process.pid,
        workerPid: child!.pid,
        nativePid,
        events,
        childState: "ESRCH",
        admittedCreate: created instanceof Error ? "rejected" : "completed",
      }),
    );
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
    await creating;
    await stopping?.catch(() => {});
    rmSync(directory, { recursive: true, force: true });
    console.log(
      JSON.stringify({
        event: "worker-native-fixture-teardown",
        executorPid: process.pid,
        workerPid: child?.pid,
        nativePid,
      }),
    );
  }
});
