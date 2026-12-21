import { describe, expect, it, vi } from "vitest";
import {
  ModelCoordinationClient,
  ModelCoordinationTimeoutError,
  ModelCoordinationUnavailableError,
} from "./client.js";
import type { ModelCoordinationClientSettings } from "./service.js";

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
          JSON.stringify({ status: "granted", token: "tok-1", expiresAt: Date.now() + 600_000 }),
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
    expect(calls[0]!.body).toMatchObject({ key: "model:ark:ep", limit: 2, ttlMs: 600_000 });
    client.close();
  });

  it("falls back to a local lock when the coordinator is unreachable if allowed", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const allowed = new ModelCoordinationClient({
      settingsProvider: async () => settings({ fallbackLocal: true }),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    const lease = await allowed.acquireLock({ key: "model:local", limit: 1, waitTimeoutMs: 1000 });
    expect(lease.token).toBeTruthy();
    await lease.release();
    allowed.close();

    const denied = new ModelCoordinationClient({
      settingsProvider: async () => settings({ fallbackLocal: false }),
      fetch: fetchImpl as unknown as typeof fetch,
    });
    await expect(
      denied.acquireLock({ key: "model:local", limit: 1, waitTimeoutMs: 1000 }),
    ).rejects.toBeInstanceOf(ModelCoordinationUnavailableError);
    denied.close();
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
