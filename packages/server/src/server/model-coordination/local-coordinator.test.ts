import { afterEach, describe, expect, it } from "vitest";
import { LocalModelCoordinator } from "./local-coordinator.js";

const coordinators: LocalModelCoordinator[] = [];
function create(): LocalModelCoordinator {
  const coordinator = new LocalModelCoordinator();
  coordinators.push(coordinator);
  return coordinator;
}

afterEach(() => {
  for (const coordinator of coordinators.splice(0)) coordinator.close();
});

describe("LocalModelCoordinator", () => {
  it("waits for quota capacity and settles actual token usage", async () => {
    const coordinator = create();
    const first = await coordinator.acquireQuota({
      groupId: "model:ark:ep",
      limitTokens: 100,
      tokens: 80,
      timeoutMs: 0,
    });
    expect(first.status).toBe("granted");
    if (first.status !== "granted" || !first.leaseId) throw new Error("expected lease");

    const secondPending = coordinator.acquireQuota({
      groupId: "model:ark:ep",
      limitTokens: 100,
      tokens: 50,
      timeoutMs: 1000,
    });
    const timedOut = await coordinator.acquireQuota({
      groupId: "model:ark:ep",
      limitTokens: 100,
      tokens: 50,
      timeoutMs: 20,
    });
    expect(timedOut).toMatchObject({ status: "timeout" });

    coordinator.settleQuota(first.leaseId, 20);
    const second = await secondPending;
    expect(second.status).toBe("granted");
    if (second.status !== "granted" || !second.leaseId) throw new Error("expected second lease");
    coordinator.releaseQuota(second.leaseId);
  });

  it("cancels quota waiters on abort", async () => {
    const coordinator = create();
    await coordinator.acquireQuota({
      groupId: "model:abort",
      limitTokens: 10,
      tokens: 10,
      timeoutMs: 0,
    });
    const controller = new AbortController();
    const pending = coordinator.acquireQuota({
      groupId: "model:abort",
      limitTokens: 10,
      tokens: 10,
      timeoutMs: 1000,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).resolves.toMatchObject({ status: "cancelled" });
  });

  it("enforces counted concurrency limits and FIFO release", async () => {
    const coordinator = create();
    const first = await coordinator.acquireLock({
      key: "model:lock",
      limit: 1,
      ttlMs: 5000,
      timeoutMs: 1000,
    });
    expect(first.status).toBe("granted");
    if (first.status !== "granted" || !first.token) throw new Error("expected lock");

    const secondPending = coordinator.acquireLock({
      key: "model:lock",
      limit: 1,
      ttlMs: 5000,
      timeoutMs: 1000,
    });
    expect(coordinator.renewLock("model:lock", first.token, 6000)).toBeTypeOf("number");
    expect(coordinator.releaseLock("model:lock", "wrong-token")).toBe(false);
    coordinator.releaseLock("model:lock", first.token);
    const second = await secondPending;
    expect(second.status).toBe("granted");
    if (second.status !== "granted" || !second.token) throw new Error("expected second lock");
    coordinator.releaseLock("model:lock", second.token);
  });

  it("lets higher-priority waiters jump the queue while keeping FIFO within a priority", async () => {
    const coordinator = create();
    const first = await coordinator.acquireLock({
      key: "model:priority",
      limit: 1,
      ttlMs: 5000,
      timeoutMs: 1000,
    });
    if (first.status !== "granted" || !first.token) throw new Error("expected lock");

    const normalA = coordinator.acquireLock({
      key: "model:priority",
      limit: 1,
      ttlMs: 5000,
      timeoutMs: 1000,
    });
    const normalB = coordinator.acquireLock({
      key: "model:priority",
      limit: 1,
      ttlMs: 5000,
      timeoutMs: 1000,
    });
    const resumed = coordinator.acquireLock({
      key: "model:priority",
      limit: 1,
      ttlMs: 5000,
      timeoutMs: 1000,
      priority: 100,
    });

    coordinator.releaseLock("model:priority", first.token);
    const resumedGrant = await resumed;
    expect(resumedGrant.status).toBe("granted");
    if (resumedGrant.status !== "granted" || !resumedGrant.token) {
      throw new Error("expected resumed lock");
    }
    coordinator.releaseLock("model:priority", resumedGrant.token);

    const normalAGrant = await normalA;
    expect(normalAGrant.status).toBe("granted");
    if (normalAGrant.status !== "granted" || !normalAGrant.token) {
      throw new Error("expected normal A lock");
    }
    let normalBGranted = false;
    void normalB.then((grant) => {
      normalBGranted = grant.status === "granted";
      if (grant.status === "granted" && grant.token) {
        coordinator.releaseLock("model:priority", grant.token);
      }
    });
    await Promise.resolve();
    expect(normalBGranted).toBe(false);
    coordinator.releaseLock("model:priority", normalAGrant.token);
    await normalB;
    expect(normalBGranted).toBe(true);
  });

  it("allows parallel locks for distinct keys and different limit slots", async () => {
    const coordinator = create();
    const a = await coordinator.acquireLock({
      key: "model:a",
      limit: 2,
      ttlMs: 5000,
      timeoutMs: 0,
    });
    const b = await coordinator.acquireLock({
      key: "model:a",
      limit: 2,
      ttlMs: 5000,
      timeoutMs: 0,
    });
    const other = await coordinator.acquireLock({
      key: "model:b",
      limit: 1,
      ttlMs: 5000,
      timeoutMs: 0,
    });
    expect([a.status, b.status, other.status]).toEqual(["granted", "granted", "granted"]);
  });

  it("times out lock waiters and cancels them on abort", async () => {
    const coordinator = create();
    await coordinator.acquireLock({ key: "model:timeout", limit: 1, ttlMs: 5000, timeoutMs: 0 });
    await expect(
      coordinator.acquireLock({ key: "model:timeout", limit: 1, ttlMs: 5000, timeoutMs: 20 }),
    ).resolves.toEqual({ status: "timeout" });

    const controller = new AbortController();
    const pending = coordinator.acquireLock({
      key: "model:timeout",
      limit: 1,
      ttlMs: 5000,
      timeoutMs: 1000,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).resolves.toEqual({ status: "cancelled" });
  });
});
