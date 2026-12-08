import { describe, expect, it } from "vitest";
import {
  discoverExternalSessions,
  isSameProcessIdentity,
  type ProcessIdentity,
  type ProcessSnapshot,
} from "./external-session-discovery.js";
import {
  createExternalSessionManager,
  type ExternalSessionManager,
} from "./external-session-manager.js";

function identity(overrides: Partial<ProcessIdentity> = {}): ProcessIdentity {
  return {
    pid: 1001,
    startTime: 1_000_000,
    executable: "claude",
    uid: 501,
    sourceEndpoint: "/dev/ttys001",
    nativeSession: "sess-a",
    ...overrides,
  };
}

function snapshot(overrides: Partial<ProcessSnapshot> = {}): ProcessSnapshot {
  return identity(overrides);
}

let nowValue = 0;
const clock = () => nowValue;

function createManager(
  overrides: Parameters<typeof createExternalSessionManager>[0] = {},
): ExternalSessionManager {
  return createExternalSessionManager({ now: clock, ...overrides });
}

describe("external session discovery", () => {
  it("proves exclusive lease only for a unique non-null source endpoint", () => {
    const processes = [
      snapshot({ pid: 1, sourceEndpoint: "/dev/ttys001" }),
      snapshot({ pid: 2, sourceEndpoint: "/dev/ttys002" }),
      snapshot({ pid: 3, sourceEndpoint: null }),
      snapshot({ pid: 4, sourceEndpoint: "/dev/ttys002" }),
    ];
    const discovered = discoverExternalSessions(processes);
    const byPid = new Map(discovered.map((d) => [d.identity.pid, d]));
    expect(byPid.get(1)?.exclusiveLease).toBe(true);
    expect(byPid.get(1)?.shared).toBe(false);
    expect(byPid.get(2)?.exclusiveLease).toBe(false);
    expect(byPid.get(4)?.exclusiveLease).toBe(false);
    expect(byPid.get(3)?.exclusiveLease).toBe(false);
    expect(byPid.get(3)?.shared).toBe(true);
  });

  it("treats pid equality without matching start time as a different process", () => {
    expect(isSameProcessIdentity(identity(), identity())).toBe(true);
    expect(isSameProcessIdentity(identity(), identity({ startTime: 2_000_000 }))).toBe(false);
    expect(isSameProcessIdentity(identity(), identity({ pid: 9999 }))).toBe(false);
  });
});

describe("external session manager", () => {
  it("attaches an exclusive-lease session and advances generation/cursor on send", () => {
    const manager = createManager();
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    expect(attached.ok).toBe(true);
    if (!attached.ok) return;
    const binding = attached.binding;
    expect(binding.shared).toBe(false);
    expect(binding.generation).toBe(1);
    expect(binding.cursor).toBe(0);

    const sent = manager.send({
      bindingId: binding.bindingId,
      input: "status",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity(),
    });
    expect(sent.ok).toBe(true);
    if (!sent.ok) return;
    expect(sent.binding.generation).toBe(2);
    expect(sent.binding.cursor).toBe(1);
  });

  it("clamps the history cursor to the bounded maximum", () => {
    const manager = createManager({ defaultMaxCursor: 2 });
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const id = attached.binding.bindingId;
    for (let generation = 1; generation <= 4; generation++) {
      const sent = manager.send({
        bindingId: id,
        input: "x",
        expectedGeneration: generation,
        expectedCursor: Math.min(generation - 1, 2),
        snapshot: identity(),
      });
      expect(sent.ok).toBe(true);
    }
    expect(manager.get(id)?.cursor).toBe(2);
  });

  it("refuses attach under strict isolation when the lease is shared", () => {
    const manager = createManager();
    const outcome = manager.attach({
      identity: identity(),
      exclusiveLease: false,
      requireIsolation: true,
    });
    expect(outcome).toEqual({ ok: false, reason: "isolation-refused" });
  });

  it("allows non-strict attach of shared input but marks it unmanaged/shared", () => {
    const manager = createManager();
    const outcome = manager.attach({
      identity: identity(),
      exclusiveLease: false,
      requireIsolation: false,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.binding.shared).toBe(true);
    expect(outcome.binding.exclusiveLease).toBe(false);
  });

  it("rejects controlled input to a shared terminal (shared-input-conflict)", () => {
    const manager = createManager();
    const outcome = manager.attach({
      identity: identity(),
      exclusiveLease: false,
      requireIsolation: false,
    });
    if (!outcome.ok) throw new Error("attach failed");
    const sent = manager.send({
      bindingId: outcome.binding.bindingId,
      input: "status",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity(),
    });
    expect(sent).toEqual({ ok: false, reason: "shared-input-conflict" });
  });

  it("rejects a stale generation or cursor", () => {
    const manager = createManager();
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const id = attached.binding.bindingId;
    const base = { bindingId: id, input: "x", snapshot: identity() };
    expect(manager.send({ ...base, expectedGeneration: 2, expectedCursor: 0 })).toEqual({
      ok: false,
      reason: "stale-generation",
    });
    expect(manager.send({ ...base, expectedGeneration: 1, expectedCursor: 5 })).toEqual({
      ok: false,
      reason: "stale-cursor",
    });
  });

  it("rejects stale identity so an old send never enters a reused pid", () => {
    const manager = createManager();
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const sent = manager.send({
      bindingId: attached.binding.bindingId,
      input: "x",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity({ startTime: 9_999_999 }),
    });
    expect(sent).toEqual({ ok: false, reason: "stale-identity" });
  });

  it("expires the lease and rejects send afterwards", () => {
    const manager = createManager({ defaultLeaseTtlMs: 1000 });
    nowValue = 0;
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    nowValue = 1001;
    const sent = manager.send({
      bindingId: attached.binding.bindingId,
      input: "x",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity(),
    });
    expect(sent).toEqual({ ok: false, reason: "lease-expired" });
  });

  it("rejects empty input and unknown bindings", () => {
    const manager = createManager();
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const id = attached.binding.bindingId;
    expect(
      manager.send({
        bindingId: id,
        input: "   ",
        expectedGeneration: 1,
        expectedCursor: 0,
        snapshot: identity(),
      }),
    ).toEqual({
      ok: false,
      reason: "empty-input",
    });
    expect(
      manager.send({
        bindingId: "missing",
        input: "x",
        expectedGeneration: 1,
        expectedCursor: 0,
        snapshot: identity(),
      }),
    ).toEqual({
      ok: false,
      reason: "not-found",
    });
  });

  it("rejects invalid identity and enforces the binding limit", () => {
    const manager = createManager({ maxBindings: 1 });
    expect(
      manager.attach({
        identity: identity({ pid: 0 }),
        exclusiveLease: true,
        requireIsolation: false,
      }),
    ).toEqual({
      ok: false,
      reason: "invalid-identity",
    });
    expect(
      manager.attach({ identity: identity(), exclusiveLease: true, requireIsolation: false }).ok,
    ).toBe(true);
    expect(
      manager.attach({
        identity: identity({ pid: 2002 }),
        exclusiveLease: true,
        requireIsolation: false,
      }),
    ).toEqual({
      ok: false,
      reason: "limit",
    });
  });

  it("detach only unbinds and does not terminate the external process", () => {
    const manager = createManager();
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const id = attached.binding.bindingId;
    expect(manager.detach(id)).toBe(true);
    expect(manager.get(id)).toBeUndefined();
    expect(manager.detach(id)).toBe(false);
    // 外部进程仍是活的：detach 不影响进程表，仅解除 Paseo 绑定。
    expect(manager.reconcile([snapshot()]).get(id)).toBeUndefined();
  });

  it("reconciles alive, reused, exited, and endpoint-replaced states", () => {
    const manager = createManager();
    const a = manager.attach({
      identity: identity({ pid: 1 }),
      exclusiveLease: true,
      requireIsolation: false,
    });
    const b = manager.attach({
      identity: identity({ pid: 2 }),
      exclusiveLease: true,
      requireIsolation: false,
    });
    const c = manager.attach({
      identity: identity({ pid: 3 }),
      exclusiveLease: true,
      requireIsolation: false,
    });
    const d = manager.attach({
      identity: identity({ pid: 4 }),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!a.ok || !b.ok || !c.ok || !d.ok) throw new Error("attach failed");

    const statuses = manager.reconcile([
      snapshot({ pid: 1 }), // alive
      snapshot({ pid: 2, startTime: 7_777_777 }), // pid reused
      // pid 3 absent -> exited
      snapshot({ pid: 4, sourceEndpoint: "/dev/ttys999" }), // endpoint replaced
    ]);
    expect(statuses.get(a.binding.bindingId)).toBe("alive");
    expect(statuses.get(b.binding.bindingId)).toBe("reused");
    expect(statuses.get(c.binding.bindingId)).toBe("exited");
    expect(statuses.get(d.binding.bindingId)).toBe("endpoint-replaced");
  });

  it("rejects send when the frozen source endpoint has changed", () => {
    const manager = createManager();
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const sent = manager.send({
      bindingId: attached.binding.bindingId,
      input: "x",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity({ sourceEndpoint: "/dev/ttys999" }),
    });
    expect(sent).toEqual({ ok: false, reason: "endpoint-replaced" });
  });

  it("rejects send when the executable has been replaced (execve)", () => {
    const manager = createManager();
    const attached = manager.attach({
      identity: identity(),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!attached.ok) throw new Error("attach failed");
    const sent = manager.send({
      bindingId: attached.binding.bindingId,
      input: "x",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity({ executable: "different-bin" }),
    });
    expect(sent).toEqual({ ok: false, reason: "executable-replaced" });
  });

  it("reconciles executable-replaced and normalizes empty-string endpoint", () => {
    const manager = createManager();
    const e = manager.attach({
      identity: identity({ pid: 5 }),
      exclusiveLease: true,
      requireIsolation: false,
    });
    const f = manager.attach({
      identity: identity({ pid: 6, sourceEndpoint: "" }),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!e.ok || !f.ok) throw new Error("attach failed");
    const statuses = manager.reconcile([
      snapshot({ pid: 5, executable: "replaced-bin" }), // executable replaced
      snapshot({ pid: 6, sourceEndpoint: "" }), // empty-string 应归一为 null，不误报 endpoint-replaced
    ]);
    expect(statuses.get(e.binding.bindingId)).toBe("executable-replaced");
    expect(statuses.get(f.binding.bindingId)).toBe("alive");
  });

  it("rejects invalid maxCursor or leaseTtlMs options", () => {
    const manager = createManager();
    expect(
      manager.attach({
        identity: identity(),
        exclusiveLease: true,
        requireIsolation: false,
        maxCursor: 0,
      }),
    ).toEqual({ ok: false, reason: "invalid-options" });
    expect(
      manager.attach({
        identity: identity(),
        exclusiveLease: true,
        requireIsolation: false,
        leaseTtlMs: -1,
      }),
    ).toEqual({ ok: false, reason: "invalid-options" });
  });

  it("stop releases all bindings without terminating external processes", () => {
    const manager = createManager();
    const a = manager.attach({
      identity: identity({ pid: 1 }),
      exclusiveLease: true,
      requireIsolation: false,
    });
    const b = manager.attach({
      identity: identity({ pid: 2 }),
      exclusiveLease: true,
      requireIsolation: false,
    });
    if (!a.ok || !b.ok) throw new Error("attach failed");
    manager.stop();
    expect(manager.list()).toEqual([]);
    expect(manager.get(a.binding.bindingId)).toBeUndefined();
    // 进程仍是活的（stop 不 kill），但绑定已解除，不再有 reconcile 状态。
    expect(manager.reconcile([snapshot({ pid: 1 })]).size).toBe(0);
  });

  it("treats an empty-string source endpoint as no exclusive lease", () => {
    const discovered = discoverExternalSessions([snapshot({ pid: 1, sourceEndpoint: "" })]);
    expect(discovered[0]?.exclusiveLease).toBe(false);
    expect(discovered[0]?.shared).toBe(true);
    expect(discovered[0]?.identity.sourceEndpoint).toBeNull();
  });
});
