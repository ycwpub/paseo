import { describe, expect, it } from "vitest";
import { createExecutionAuthority } from "./authority.js";
import type { FrozenExecutionPrincipal } from "./broker.js";

const principal: FrozenExecutionPrincipal = { principal: "union:u1", unionId: "u1", openId: null };

function makeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const grantInput = (
  overrides: Partial<Parameters<ReturnType<typeof createExecutionAuthority>["grant"]>[0]> = {},
) => ({
  principal,
  agentId: "agent-1",
  sessionId: "session-1",
  turnId: "turn-1",
  policyRevision: 3,
  ...overrides,
});

describe("execution authority", () => {
  it("grants in pending state without verification and freezes identity fields", () => {
    const authority = createExecutionAuthority();
    const result = authority.grant(grantInput());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.grant.status).toBe("pending");
    expect(result.grant.verified).toBe(false);
    expect(result.grant.principal).toEqual(principal);
    expect(result.grant.policyRevision).toBe(3);
    expect(result.grant.expiresAt).toBeGreaterThan(result.grant.grantedAt);
  });

  it("activates after a successful verify", () => {
    const authority = createExecutionAuthority();
    const g = authority.grant(grantInput());
    if (!g.ok) throw new Error("grant failed");
    const result = authority.verify(g.grant.grantId, { principal, policyRevision: 3 });
    expect(result).toMatchObject({ ok: true, grant: { status: "active", verified: true } });
  });

  it("rejects verify on identity mismatch", () => {
    const authority = createExecutionAuthority();
    const g = authority.grant(grantInput());
    if (!g.ok) throw new Error("grant failed");
    const other: FrozenExecutionPrincipal = { principal: "union:u2", unionId: "u2", openId: null };
    expect(
      authority.verify(g.grant.grantId, { principal: other, policyRevision: 3 }),
    ).toMatchObject({ ok: false, reason: "identity-mismatch" });
  });

  it("rejects verify on unionId mismatch when both sides are present", () => {
    const authority = createExecutionAuthority();
    const g = authority.grant(grantInput());
    if (!g.ok) throw new Error("grant failed");
    const other: FrozenExecutionPrincipal = { principal: "union:u1", unionId: "u9", openId: null };
    expect(
      authority.verify(g.grant.grantId, { principal: other, policyRevision: 3 }),
    ).toMatchObject({ ok: false, reason: "identity-mismatch" });
  });

  it("rejects verify on policy revision mismatch", () => {
    const authority = createExecutionAuthority();
    const g = authority.grant(grantInput());
    if (!g.ok) throw new Error("grant failed");
    expect(authority.verify(g.grant.grantId, { principal, policyRevision: 2 })).toMatchObject({
      ok: false,
      reason: "policy-revision-mismatch",
    });
  });

  it("reconciles a pending grant to expired and verify rejects it", () => {
    const clock = makeClock();
    const authority = createExecutionAuthority({ now: clock.now });
    const g = authority.grant(grantInput({ ttlMs: 1000 }));
    if (!g.ok) throw new Error("grant failed");
    clock.advance(2000);
    expect(authority.reconcile()).toBe(1);
    expect(authority.get(g.grant.grantId)?.status).toBe("expired");
    expect(authority.verify(g.grant.grantId, { principal, policyRevision: 3 })).toMatchObject({
      ok: false,
      reason: "expired",
    });
  });

  it("reconciles an active grant to expired after its ttl elapses", () => {
    const clock = makeClock();
    const authority = createExecutionAuthority({ now: clock.now });
    const g = authority.grant(grantInput({ ttlMs: 1000 }));
    if (!g.ok) throw new Error("grant failed");
    expect(authority.verify(g.grant.grantId, { principal, policyRevision: 3 }).ok).toBe(true);
    clock.advance(2000);
    expect(authority.reconcile()).toBe(1);
    expect(authority.get(g.grant.grantId)?.status).toBe("expired");
  });

  it("startRecovery resets pending and expired grants back to pending", () => {
    const clock = makeClock();
    const authority = createExecutionAuthority({ now: clock.now });
    const g = authority.grant(grantInput({ ttlMs: 1000 }));
    if (!g.ok) throw new Error("grant failed");

    const pendingReset = authority.startRecovery(g.grant.grantId);
    expect(pendingReset).toMatchObject({ ok: true, grant: { status: "pending", verified: false } });

    clock.advance(2000);
    expect(authority.reconcile()).toBe(1);
    const expiredReset = authority.startRecovery(g.grant.grantId);
    expect(expiredReset).toMatchObject({ ok: true, grant: { status: "pending", verified: false } });
  });

  it("startRecovery rejects an active grant with already-active", () => {
    const authority = createExecutionAuthority();
    const g = authority.grant(grantInput());
    if (!g.ok) throw new Error("grant failed");
    authority.verify(g.grant.grantId, { principal, policyRevision: 3 });
    expect(authority.startRecovery(g.grant.grantId)).toMatchObject({
      ok: false,
      reason: "already-active",
    });
  });

  it("revoke makes verify and startRecovery always reject", () => {
    const authority = createExecutionAuthority();
    const g = authority.grant(grantInput());
    if (!g.ok) throw new Error("grant failed");
    expect(authority.revoke(g.grant.grantId)).toBe(true);
    expect(authority.verify(g.grant.grantId, { principal, policyRevision: 3 })).toMatchObject({
      ok: false,
      reason: "revoked",
    });
    expect(authority.startRecovery(g.grant.grantId)).toMatchObject({
      ok: false,
      reason: "revoked",
    });
    expect(authority.revoke("missing")).toBe(false);
  });

  it("rejects a grant with a missing principal", () => {
    const authority = createExecutionAuthority();
    const result = authority.grant(
      grantInput({ principal: { principal: "", unionId: null, openId: null } }),
    );
    expect(result).toMatchObject({ ok: false, reason: "missing-principal" });
  });

  it("enforces the grant count limit", () => {
    const authority = createExecutionAuthority({ maxGrants: 2 });
    expect(authority.grant(grantInput({ agentId: "a1" })).ok).toBe(true);
    expect(authority.grant(grantInput({ agentId: "a2" })).ok).toBe(true);
    expect(authority.grant(grantInput({ agentId: "a3" }))).toMatchObject({
      ok: false,
      reason: "limit",
    });
  });

  it("returns not-found for unknown grant ids in verify and startRecovery", () => {
    const authority = createExecutionAuthority();
    expect(authority.verify("nope", { principal, policyRevision: 3 })).toMatchObject({
      ok: false,
      reason: "not-found",
    });
    expect(authority.startRecovery("nope")).toMatchObject({ ok: false, reason: "not-found" });
    expect(authority.get("nope")).toBeUndefined();
  });
});
