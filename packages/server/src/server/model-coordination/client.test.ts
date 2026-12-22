import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ModelCoordinationClient,
  ModelCoordinationTimeoutError,
  ModelCoordinationUnavailableError,
} from "./client.js";
import type { ModelCoordinationClientSettings } from "./service.js";

afterEach(() => vi.useRealTimers());

function settings(overrides: Partial<ModelCoordinationClientSettings> = {}) {
  return {
    url: "http://127.0.0.1:8792",
    secret: "shared-secret",
    fallbackLocal: true,
    tpmWaitMs: 24 * 60 * 60 * 1000,
    lockWaitMs: 1000,
    ...overrides,
  } satisfies ModelCoordinationClientSettings;
}

describe("ModelCoordinationClient", () => {
  it("acquires and releases a remote model lock", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push({ url, body });
      if (url.endsWith("/locks/acquire")) {
        return new Response(
          JSON.stringify({ status: "granted", token: "tok-1", expiresAt: Date.now() + 70_000 }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const client = new ModelCoordinationClient({
      settingsProvider: async () => settings(),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    const lease = await client.acquireLock({ key: "model:ark:ep", limit: 2, waitTimeoutMs: 1000 });
    expect(lease.token).toBe("tok-1");
    await lease.release();
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
      "/model/control/locks/acquire",
      "/model/control/locks/release",
    ]);
    expect(calls[0]!.body).toMatchObject({ key: "model:ark:ep", limit: 2, ttlMs: 70_000 });
    client.close();
  });

  it("never falls back to a local lock when the remote coordinator is unreachable", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    for (const fallbackLocal of [true, false]) {
      const client = new ModelCoordinationClient({
        settingsProvider: async () => settings({ fallbackLocal }),
        fetch: fetchImpl as unknown as typeof fetch,
      });
      await expect(
        client.acquireLock({ key: "model:local", limit: 1, waitTimeoutMs: 1000 }),
      ).rejects.toBeInstanceOf(ModelCoordinationUnavailableError);
      client.close();
    }
  });

  it("forwards lock priority to the remote coordinator and reads model concurrency grants", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/locks/acquire")) {
        return new Response(
          JSON.stringify({ status: "granted", token: "tok-2", expiresAt: Date.now() + 70_000 }),
          { status: 200 },
        );
      }
      if (url.endsWith("/model/control/concurrency")) {
        return new Response(
          JSON.stringify({
            models: [{ key: "turn:model:ep-1", limit: 1, models: ["ep-1", "ledger-ep-1"] }],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const client = new ModelCoordinationClient({
      settingsProvider: async () => settings(),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    const lease = await client.acquireLock({
      key: "turn:model:ep-1",
      limit: 1,
      priority: 100,
      waitTimeoutMs: 1000,
    });
    expect(lease.token).toBe("tok-2");
    await lease.release();
    expect(JSON.parse(String(calls[0]!.init?.body))).toMatchObject({ priority: 100 });

    const grants = await client.listModelConcurrency();
    expect(grants).toEqual([{ key: "turn:model:ep-1", limit: 1, models: ["ep-1", "ledger-ep-1"] }]);
    // Cached within TTL.
    await client.listModelConcurrency();
    expect(calls.filter((call) => call.url.endsWith("/model/control/concurrency"))).toHaveLength(1);
    client.close();
  });

  it("treats a legacy aggregator 404 on concurrency grants as no client-owned grants", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(JSON.stringify({ error: { message: "not found" } }), { status: 404 });
    });
    const client = new ModelCoordinationClient({
      settingsProvider: async () => settings(),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.listModelConcurrency()).resolves.toEqual([]);
    client.close();
  });

  it("reports concurrency grant failures instead of falling back on non-404 errors", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response("boom", { status: 500 });
    });
    const client = new ModelCoordinationClient({
      settingsProvider: async () => settings(),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.listModelConcurrency()).rejects.toBeInstanceOf(
      ModelCoordinationUnavailableError,
    );
    client.close();
  });

  it("waits for a local lock until timeout and honors abort", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const client = new ModelCoordinationClient({
      settingsProvider: async () =>
        settings({ fallbackLocal: true, url: undefined, secret: undefined }),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    const first = await client.acquireLock({ key: "model:busy", limit: 1, waitTimeoutMs: 1000 });
    await expect(
      client.acquireLock({ key: "model:busy", limit: 1, waitTimeoutMs: 30 }),
    ).rejects.toBeInstanceOf(ModelCoordinationTimeoutError);

    const controller = new AbortController();
    const waiting = client.acquireLock({
      key: "model:busy",
      limit: 1,
      waitTimeoutMs: 1000,
      signal: controller.signal,
    });
    controller.abort();
    await expect(waiting).rejects.toThrow(/aborted/i);
    await first.release();
    client.close();
  });

  it("caps an explicit lock wait with the configured lock wait timeout", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const client = new ModelCoordinationClient({
      settingsProvider: async () =>
        settings({
          fallbackLocal: true,
          url: undefined,
          secret: undefined,
          lockWaitMs: 30,
        }),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    const first = await client.acquireLock({ key: "model:capped", limit: 1, waitTimeoutMs: 1000 });
    const started = Date.now();
    await expect(
      client.acquireLock({ key: "model:capped", limit: 1, waitTimeoutMs: 5000 }),
    ).rejects.toBeInstanceOf(ModelCoordinationTimeoutError);
    expect(Date.now() - started).toBeLessThan(1000);
    await first.release();
    client.close();
  });

  it("uses a 70s lock TTL and renews every 20s while held", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const client = new ModelCoordinationClient({
      settingsProvider: async () =>
        settings({ fallbackLocal: true, url: undefined, secret: undefined }),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    const startedAt = Date.now();
    const lease = await client.acquireLock({ key: "model:ttl", limit: 1 });
    expect(lease.expiresAt - startedAt).toBe(70_000);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(lease.expiresAt).toBe(startedAt + 70_000);
    await vi.advanceTimersByTimeAsync(1);
    expect(lease.expiresAt).toBe(startedAt + 20_000 + 70_000);
    await lease.release();
    client.close();
  });

  it("retries lock acquisition every interval until max wait and then stops", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const client = new ModelCoordinationClient({
      settingsProvider: async () =>
        settings({ fallbackLocal: true, url: undefined, secret: undefined }),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    const first = await client.acquireLock({ key: "model:retry", limit: 1 });
    const pending = client.acquireLockWithRetry({
      key: "model:retry",
      limit: 1,
      attemptTimeoutMs: 60_000,
      retryIntervalMs: 60_000,
      maxWaitMs: 150_000,
    });
    const assertion = expect(pending).rejects.toBeInstanceOf(ModelCoordinationTimeoutError);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    await first.release();
    client.close();
  });

  it("acquires the lock on a later retry after the holder releases it", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const client = new ModelCoordinationClient({
      settingsProvider: async () =>
        settings({ fallbackLocal: true, url: undefined, secret: undefined }),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    const first = await client.acquireLock({ key: "model:retry-ok", limit: 1 });
    const pending = client.acquireLockWithRetry({
      key: "model:retry-ok",
      limit: 1,
      attemptTimeoutMs: 60_000,
      retryIntervalMs: 60_000,
      maxWaitMs: 300_000,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await first.release();
    await vi.advanceTimersByTimeAsync(60_000);
    const lease = await pending;
    expect(lease.key).toBe("model:retry-ok");
    await lease.release();
    client.close();
  });

  it("aborts a lock retry wait promptly", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const client = new ModelCoordinationClient({
      settingsProvider: async () =>
        settings({ fallbackLocal: true, url: undefined, secret: undefined }),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    const first = await client.acquireLock({ key: "model:retry-abort", limit: 1 });
    const controller = new AbortController();
    const pending = client.acquireLockWithRetry({
      key: "model:retry-abort",
      limit: 1,
      attemptTimeoutMs: 60_000,
      retryIntervalMs: 60_000,
      maxWaitMs: 300_000,
      signal: controller.signal,
    });
    const assertion = expect(pending).rejects.toThrow(/aborted/i);
    await vi.advanceTimersByTimeAsync(60_000);
    controller.abort();
    await assertion;
    await first.release();
    client.close();
  });

  it("keeps single-model lock retries until the max wait deadline instead of stopping after five rounds", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const client = new ModelCoordinationClient({
      settingsProvider: async () =>
        settings({
          fallbackLocal: true,
          url: undefined,
          secret: undefined,
          lockWaitMs: 60_000,
        }),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    const first = await client.acquireLock({ key: "model:rounds", limit: 1 });
    let settled = false;
    const pending = client
      .acquireLockWithRetry({
        key: "model:rounds",
        limit: 1,
        attemptTimeoutMs: 60_000,
        retryIntervalMs: 60_000,
        maxWaitMs: 600_000,
      })
      .catch((error) => {
        settled = true;
        throw error;
      });
    const assertion = expect(pending).rejects.toBeInstanceOf(ModelCoordinationTimeoutError);
    await vi.advanceTimersByTimeAsync(0);
    for (let elapsed = 0; elapsed < 9; elapsed += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;
    await first.release();
    client.close();
  });

  it("polls remote quota in slices and settles the granted lease", async () => {
    let acquireCalls = 0;
    const paths: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      const pathname = new URL(url).pathname;
      paths.push(pathname);
      if (pathname.endsWith("/quota/acquire")) {
        acquireCalls += 1;
        return new Response(
          JSON.stringify(
            acquireCalls === 1 ? { status: "timeout" } : { status: "granted", leaseId: "q-1" },
          ),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const client = new ModelCoordinationClient({
      settingsProvider: async () => settings({ tpmWaitMs: 24 * 60 * 60 * 1000 }),
      fetch: fetchImpl as unknown as typeof fetch,
      sliceMs: 50,
    });
    const lease = await client.acquireQuota({
      groupId: "model:ark:ep",
      limitTokens: 100,
      tokens: 20,
      timeoutMs: 5000,
    });
    if ("status" in lease) throw new Error("expected quota lease");
    expect(lease).toMatchObject({ groupId: "model:ark:ep", leaseId: "q-1", remote: true });
    expect(acquireCalls).toBe(2);
    await lease.settle(12);
    await lease.release();
    expect(paths).toEqual([
      "/model/control/quota/acquire",
      "/model/control/quota/acquire",
      "/model/control/quota/settle",
      "/model/control/quota/release",
    ]);
    client.close();
  });
});
