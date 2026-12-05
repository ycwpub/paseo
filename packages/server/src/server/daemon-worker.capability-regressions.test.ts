import { fork } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("a real worker publishes its server identity only after listening", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "paseo-worker-ready-"));
  await writeFile(
    path.join(home, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: {
        listen: "127.0.0.1:0",
        relay: { enabled: false },
        mcp: { enabled: false, injectIntoAgents: false },
      },
    }),
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("PASEO_")),
  );
  const worker = fork(fileURLToPath(new URL("./daemon-worker.ts", import.meta.url)), [], {
    execArgv: ["--import", "tsx"],
    env: {
      ...env,
      HOME: home,
      PASEO_HOME: home,
      PASEO_LOCAL_SPEECH_AUTO_DOWNLOAD: "0",
      PASEO_DICTATION_ENABLED: "0",
      PASEO_VOICE_MODE_ENABLED: "0",
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let output = "";
  const record = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-12_000);
  };
  worker.stdout?.on("data", record);
  worker.stderr?.on("data", record);
  const exited = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
  try {
    const ready = await new Promise<{ type: string; listen: string; serverId?: string }>(
      (resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(output)), 20_000);
        worker.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        worker.once("exit", () => {
          clearTimeout(timer);
          reject(new Error(output));
        });
        worker.on("message", (message) => {
          if (typeof message === "object" && message !== null && "type" in message) {
            if (message.type === "paseo:ready") {
              clearTimeout(timer);
              resolve(message as { type: string; listen: string; serverId?: string });
            }
          }
        });
      },
    );
    expect(ready.serverId).toEqual(expect.any(String));
    expect(ready.serverId?.trim().length).toBeGreaterThan(0);
    const response = await fetch(`http://${ready.listen}/api/health`);
    expect(response.status).toBe(200);
  } finally {
    if (worker.connected) worker.disconnect();
    worker.kill("SIGKILL");
    await exited;
    worker.stdout?.destroy();
    worker.stderr?.destroy();
    await rm(home, { recursive: true, force: true });
  }
}, 30_000);
