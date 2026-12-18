import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { TaskLockService } from "./service.js";
import { mountTaskLockRoutes } from "./routes.js";

describe("task lock routes", () => {
  let server: Server;
  let baseUrl: string;
  let service: TaskLockService;

  beforeEach(async () => {
    service = new TaskLockService();
    const app = express();
    app.use(express.json());
    mountTaskLockRoutes(app, service);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function post(path: string, body: unknown): Promise<Response> {
    return await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  test("acquires, renews, releases and cancels locks", async () => {
    const acquired = await post("/api/task-locks/acquire", {
      key: "model",
      ttlMs: 5000,
      owner: "task-a",
    });
    expect(acquired.status).toBe(200);
    const acquiredBody = (await acquired.json()) as {
      acquired: boolean;
      token: string;
      expiresAt: number;
    };
    expect(acquiredBody.acquired).toBe(true);

    const conflict = await post("/api/task-locks/acquire", { key: "model", ttlMs: 5000 });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()) as unknown).toMatchObject({
      acquired: false,
      lock: { key: "model", owner: "task-a" },
    });

    const list = await fetch(`${baseUrl}/api/task-locks`);
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { locks: Array<Record<string, unknown>> };
    expect(listBody.locks).toHaveLength(1);
    expect(listBody.locks[0]).not.toHaveProperty("token");

    const renew = await post("/api/task-locks/renew", {
      key: "model",
      token: acquiredBody.token,
      ttlMs: 10_000,
    });
    expect(renew.status).toBe(200);
    expect((await renew.json()) as unknown).toMatchObject({ renewed: true, key: "model" });

    const release = await post("/api/task-locks/release", {
      key: "model",
      token: acquiredBody.token,
    });
    expect(release.status).toBe(200);
    expect((await release.json()) as unknown).toEqual({ released: true });

    await post("/api/task-locks/acquire", { key: "model" });
    const cancel = await post("/api/task-locks/cancel", { key: "model" });
    expect((await cancel.json()) as unknown).toEqual({ cancelled: true });
  });

  test("rejects invalid requests and failed renewals", async () => {
    const invalid = await post("/api/task-locks/acquire", { key: "   " });
    expect(invalid.status).toBe(400);

    const renew = await post("/api/task-locks/renew", { key: "model", token: "missing" });
    expect(renew.status).toBe(409);
    expect((await renew.json()) as unknown).toMatchObject({ renewed: false });
  });
});
