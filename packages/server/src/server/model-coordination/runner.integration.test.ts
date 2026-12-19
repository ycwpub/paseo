import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), "runner.mjs");
const SECRET = "coordinator-shared-secret";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

async function startCoordinator() {
  const port = await freePort();
  const dir = await mkdtemp(path.join(tmpdir(), "coordinator-"));
  const runtimePath = path.join(dir, "runtime.json");
  await writeFile(runtimePath, JSON.stringify({ host: "127.0.0.1", port, secret: SECRET }), {
    mode: 0o600,
  });
  const child = spawn(process.execPath, [RUNNER], {
    env: { ...process.env, MODEL_COORDINATOR_RUNTIME: runtimePath },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      const response = await fetch(`${baseUrl}/healthz`);
      if (response.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) {
      child.kill("SIGTERM");
      throw new Error(`coordinator did not become healthy: ${stderr}`);
    }
    await sleep(50);
  }
  const post = (pathname: string, payload: Record<string, unknown>, secret = SECRET) =>
    fetch(`${baseUrl}${pathname}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify(payload),
    });
  return {
    baseUrl,
    post,
    close: async () => {
      child.kill("SIGTERM");
      await once(child, "exit").catch(() => {});
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe("standalone model coordination runner", () => {
  it("serves authenticated quota and lock endpoints", async () => {
    const coordinator = await startCoordinator();
    try {
      const health = await fetch(`${coordinator.baseUrl}/healthz`);
      expect(health.status).toBe(200);

      const unauthorized = await coordinator.post(
        "/__paseo/locks/acquire",
        { key: "model:ark:ep", limit: 1, ttlMs: 5000, timeoutMs: 0 },
        "wrong",
      );
      expect(unauthorized.status).toBe(401);

      const firstLock = await coordinator.post("/__paseo/locks/acquire", {
        key: "model:ark:ep",
        limit: 1,
        ttlMs: 5000,
        timeoutMs: 0,
      });
      const first = (await firstLock.json()) as { status: string; token: string };
      expect(first.status).toBe("granted");

      const waitingLock = coordinator.post("/__paseo/locks/acquire", {
        key: "model:ark:ep",
        limit: 1,
        ttlMs: 5000,
        timeoutMs: 2000,
      });
      await sleep(80);
      const renewed = await coordinator.post("/__paseo/locks/renew", {
        key: "model:ark:ep",
        token: first.token,
        ttlMs: 6000,
      });
      expect(await renewed.json()).toMatchObject({ renewed: true });
      const release = await coordinator.post("/__paseo/locks/release", {
        key: "model:ark:ep",
        token: first.token,
      });
      expect(await release.json()).toEqual({ ok: true });
      const second = (await (await waitingLock).json()) as { status: string; token: string };
      expect(second.status).toBe("granted");
      expect(second.token).not.toBe(first.token);

      const quotaFirst = await coordinator.post("/__paseo/quota/acquire", {
        groupId: "model:ark:ep",
        limitTokens: 100,
        tokens: 80,
        timeoutMs: 0,
      });
      const lease = (await quotaFirst.json()) as { status: string; leaseId: string };
      expect(lease.status).toBe("granted");
      const waitingQuota = coordinator.post("/__paseo/quota/acquire", {
        groupId: "model:ark:ep",
        limitTokens: 100,
        tokens: 50,
        timeoutMs: 2000,
      });
      await sleep(80);
      await coordinator.post("/__paseo/quota/settle", { leaseId: lease.leaseId, tokens: 20 });
      const quotaSecond = (await (await waitingQuota).json()) as { status: string };
      expect(quotaSecond.status).toBe("granted");

      const quotaHealth = await fetch(`${coordinator.baseUrl}/__paseo/quota/health`, {
        headers: { authorization: `Bearer ${SECRET}` },
      });
      expect(quotaHealth.status).toBe(200);
    } finally {
      await coordinator.close();
    }
  }, 15000);
});
