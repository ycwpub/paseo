import { describe, expect, it } from "vitest";
import { createCredentialLeaseManager } from "./credential-lease.js";

const SECRET = "predictable-secret-42";

function makeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

function makeManager(overrides: Partial<Parameters<typeof createCredentialLeaseManager>[0]> = {}) {
  const clock = makeClock();
  return {
    clock,
    manager: createCredentialLeaseManager({
      now: clock.now,
      randomSecret: () => SECRET,
      ...overrides,
    }),
  };
}

describe("credential lease manager", () => {
  it("acquire returns redacted metadata with no secret field", () => {
    const { manager } = makeManager();
    const result = manager.acquire("grant-1", 1000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lease).toMatchObject({
      grantId: "grant-1",
      status: "issued",
      expiresAt: result.lease.issuedAt + 1000,
    });
    expect("secret" in result.lease).toBe(false);
  });

  it("materializeSecret returns the injected secret exactly once for an issued lease", () => {
    const { manager } = makeManager();
    const result = manager.acquire("grant-1", 1000);
    if (!result.ok) throw new Error("acquire failed");
    expect(manager.materializeSecret(result.lease.leaseId)).toEqual({ ok: true, secret: SECRET });
  });

  it("rejects materializeSecret after release and clears the secret", () => {
    const { manager } = makeManager();
    const result = manager.acquire("grant-1", 1000);
    if (!result.ok) throw new Error("acquire failed");
    const leaseId = result.lease.leaseId;
    expect(manager.release(leaseId)).toBe(true);
    expect(manager.materializeSecret(leaseId)).toEqual({ ok: false, reason: "released" });
    expect(manager.get(leaseId)?.status).toBe("released");
    expect(manager.release(leaseId)).toBe(false);
  });

  it("reconcile transitions expired issued leases to expired and clears the secret", () => {
    const { manager, clock } = makeManager();
    const result = manager.acquire("grant-1", 1000);
    if (!result.ok) throw new Error("acquire failed");
    const leaseId = result.lease.leaseId;
    clock.advance(2000);
    expect(manager.reconcile()).toBe(1);
    expect(manager.get(leaseId)?.status).toBe("expired");
    expect(manager.materializeSecret(leaseId)).toEqual({ ok: false, reason: "expired" });
    // 已过期后再 reconcile 不再重复计数。
    expect(manager.reconcile()).toBe(0);
  });

  it("materializeSecret lazily expires an issued lease past its ttl", () => {
    const { manager, clock } = makeManager();
    const result = manager.acquire("grant-1", 1000);
    if (!result.ok) throw new Error("acquire failed");
    const leaseId = result.lease.leaseId;
    clock.advance(2000);
    expect(manager.materializeSecret(leaseId)).toEqual({ ok: false, reason: "expired" });
    expect(manager.get(leaseId)?.status).toBe("expired");
  });

  it("rejects acquire with empty grant id, invalid ttl, and over the limit", () => {
    const { manager } = makeManager({ maxLeases: 1 });
    expect(manager.acquire("", 1000)).toEqual({ ok: false, reason: "empty-grant-id" });
    expect(manager.acquire("   ", 1000)).toEqual({ ok: false, reason: "empty-grant-id" });
    expect(manager.acquire("grant-1", 0)).toEqual({ ok: false, reason: "invalid-ttl" });
    expect(manager.acquire("grant-1", -1)).toEqual({ ok: false, reason: "invalid-ttl" });
    expect(manager.acquire("grant-1", 1000).ok).toBe(true);
    expect(manager.acquire("grant-2", 1000)).toEqual({ ok: false, reason: "limit" });
  });

  it("get and list never leak the secret", () => {
    const { manager } = makeManager();
    const result = manager.acquire("grant-1", 1000);
    if (!result.ok) throw new Error("acquire failed");
    const listed = manager.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.leaseId).toBe(result.lease.leaseId);
    expect(JSON.stringify(listed)).not.toContain(SECRET);
    expect(JSON.stringify(manager.get(result.lease.leaseId))).not.toContain(SECRET);
    expect(manager.get("missing")).toBeUndefined();
  });
});
