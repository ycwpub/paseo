import { afterEach, describe, expect, test, vi } from "vitest";
import { TaskLockTimeoutError, TaskLockCoordinator } from "./coordinator.js";
import { TaskLockService } from "./service.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("TaskLockCoordinator", () => {
  test("uses local service for local server and releases lease", async () => {
    const service = new TaskLockService();
    const coordinator = new TaskLockCoordinator({
      localService: service,
      isLocalServer: (server) => server === "local",
    });

    const lease = await coordinator.acquire(
      { enabled: true, server: "local", key: "model", ttlSeconds: 60 },
      { owner: "task-a" },
    );
    expect(lease).not.toBeNull();
    expect(service.acquire({ key: "model" }).acquired).toBe(false);

    await lease!.release();
    expect(service.list()).toEqual([]);
  });

  test("waits while the lock is busy and times out when it is not released", async () => {
    const service = new TaskLockService();
    const busy = service.acquire({ key: "model", ttlMs: 5000 });
    expect(busy.acquired).toBe(true);
    const coordinator = new TaskLockCoordinator({
      localService: service,
      isLocalServer: () => true,
      retryIntervalMs: 5,
      waitTimeoutMs: 100,
    });

    const startedAt = Date.now();
    setTimeout(() => {
      if (busy.acquired) service.release("model", busy.lock.token);
    }, 20);
    const lease = await coordinator.acquire({
      enabled: true,
      server: "local",
      key: "model",
      ttlSeconds: 60,
    });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(15);
    await lease!.release();

    const blocking = service.acquire({ key: "blocked", ttlMs: 5000 });
    expect(blocking.acquired).toBe(true);
    await expect(
      coordinator.acquire({
        enabled: true,
        server: "local",
        key: "blocked",
        ttlSeconds: 60,
      }),
    ).rejects.toBeInstanceOf(TaskLockTimeoutError);
  });

  test("skips disabled configs and talks to remote daemon endpoints", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith("/acquire")) {
        return jsonResponse(
          { acquired: true, token: "remote-token", expiresAt: Date.now() + 60_000 },
          200,
        );
      }
      if (url.endsWith("/renew")) {
        return jsonResponse({ renewed: true, expiresAt: Date.now() + 60_000 }, 200);
      }
      if (url.endsWith("/release")) {
        return jsonResponse({ released: true }, 200);
      }
      return jsonResponse({ cancelled: true }, 200);
    });
    const coordinator = new TaskLockCoordinator({
      localService: new TaskLockService(),
      isLocalServer: () => false,
      fetch: fetchMock as unknown as typeof fetch,
      authorizationToken: () => "secret",
    });

    expect(
      await coordinator.acquire({ enabled: false, server: "local", key: "model", ttlSeconds: 60 }),
    ).toBeNull();

    const lease = await coordinator.acquire({
      enabled: true,
      server: "127.0.0.1:6767",
      key: "model",
      ttlSeconds: 60,
    });
    expect(lease?.token).toBe("remote-token");
    expect(calls[0]?.url).toBe("http://127.0.0.1:6767/api/task-locks/acquire");
    expect(calls[0]?.init?.headers).toMatchObject({ Authorization: "Bearer secret" });
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({
      key: "model",
      ttlMs: 60_000,
    });

    await lease!.release();
    expect(calls.at(-1)?.url).toBe("http://127.0.0.1:6767/api/task-locks/release");
    await coordinator.cancel({ server: "127.0.0.1:6767", key: "model" });
    expect(calls.at(-1)?.url).toBe("http://127.0.0.1:6767/api/task-locks/cancel");
  });

  test("retries remote 409 conflicts and renews while holding a lease", async () => {
    vi.useFakeTimers();
    let acquiredCount = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/acquire")) {
        acquiredCount += 1;
        if (acquiredCount === 1) {
          return jsonResponse({ acquired: false }, 409);
        }
        return jsonResponse({ acquired: true, token: "token", expiresAt: Date.now() + 3000 });
      }
      if (url.endsWith("/renew")) {
        return jsonResponse({ renewed: true, expiresAt: Date.now() + 3000 });
      }
      return jsonResponse({ released: true });
    });
    const coordinator = new TaskLockCoordinator({
      localService: new TaskLockService(),
      isLocalServer: () => false,
      fetch: fetchMock as unknown as typeof fetch,
      retryIntervalMs: 5,
    });

    const pending = coordinator.acquire({
      enabled: true,
      server: "http://lock.example:6767/",
      key: "model",
      ttlSeconds: 3,
    });
    await vi.advanceTimersByTimeAsync(5);
    const lease = await pending;
    expect(acquiredCount).toBe(2);

    await vi.advanceTimersByTimeAsync(1100);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/renew"))).toBe(true);

    await lease!.release();
    expect(acquiredCount).toBe(2);
  });
});
