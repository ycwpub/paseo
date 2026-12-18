import { describe, expect, test } from "vitest";
import { TaskLockService } from "./service.js";

function createClock(start = 1_000) {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

describe("TaskLockService", () => {
  test("acquires, renews, releases and exposes public records without tokens", () => {
    const clock = createClock();
    const service = new TaskLockService({ now: clock.now });

    const acquired = service.acquire({ key: " model ", ttlMs: 1000, owner: "task-a" });
    expect(acquired.acquired).toBe(true);
    if (!acquired.acquired) return;
    expect(acquired.lock.key).toBe("model");
    expect(acquired.lock.token).toBeTruthy();

    const busy = service.acquire({ key: "model", ttlMs: 1000, owner: "task-b" });
    expect(busy.acquired).toBe(false);

    clock.advance(500);
    const renewed = service.renew("model", acquired.lock.token, 2000);
    expect(renewed?.expiresAt).toBe(3_500);

    expect(service.list()).toEqual([
      {
        key: "model",
        owner: "task-a",
        ttlMs: 2000,
        acquiredAt: 1_000,
        expiresAt: 3_500,
      },
    ]);

    expect(service.release("model", "wrong-token")).toBe(false);
    expect(service.release("model", acquired.lock.token)).toBe(true);
    expect(service.release("model", acquired.lock.token)).toBe(false);
    expect(service.list()).toEqual([]);
  });

  test("expires locks after their ttl and supports forced cancellation", () => {
    const clock = createClock();
    const service = new TaskLockService({ now: clock.now });

    const first = service.acquire({ key: "shared", ttlMs: 1000 });
    expect(first.acquired).toBe(true);

    clock.advance(1000);
    const second = service.acquire({ key: "shared", ttlMs: 1000 });
    expect(second.acquired).toBe(true);

    expect(service.cancel("shared")).toBe(true);
    expect(service.cancel("shared")).toBe(false);
    expect(service.renew("shared", "any", 1000)).toBeNull();
  });
});
