import { afterEach, beforeEach, expect, test } from "vitest";
import http from "node:http";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";

let daemon: TestPaseoDaemon;
let client: DaemonClient;

beforeEach(async () => {
  daemon = await createTestPaseoDaemon();
  client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  await client.connect();
});

afterEach(async () => {
  await client.close();
  await daemon.close();
});

test("owned browser RPC returns a missing-workspace error without waiting for the RPC deadline", async () => {
  await expect(
    promptly(client.openBrowserProxyLease("wks_missing").catch((error: Error) => error.message)),
  ).resolves.toBe("The workspace browser proxy is unavailable.");
});

test("owned browser RPC opens and releases a real proxy lease", async () => {
  const created = await client.createWorkspace({
    source: { kind: "directory", path: daemon.staticDir },
    title: "Browser lease regression",
  });
  expect(created.error).toBeNull();
  const workspace = created.workspace!;
  const lease = await promptly(client.openBrowserProxyLease(workspace.id));
  expect(lease.projectId).toBe(workspace.projectId);
  expect(lease.port).toBeGreaterThan(0);
  expect(lease.token).toEqual(expect.any(String));
  expect(await proxyHealth(lease)).toBe(200);
  await expect(promptly(client.releaseBrowserProxyLease(lease.token))).resolves.toBeUndefined();
  expect(await proxyHealth(lease)).toBe(407);
});

function proxyHealth(lease: { port: number; token: string }): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = http.get(
      {
        host: "127.0.0.1",
        port: lease.port,
        path: `http://127.0.0.1:${daemon.port}/api/health`,
        headers: { "Proxy-Authorization": `Bearer ${lease.token}` },
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      },
    );
    request.on("error", reject);
  });
}

async function promptly<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Browser RPC response was not delivered")), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}
