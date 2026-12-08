import type { Client, SessionNotification } from "@agentclientprotocol/sdk";
import { describe, expect, it } from "vitest";
import { ACPNativeAccounting, transitionACPCost } from "./acp-native-accounting.js";
import { NativeUsageSampleSchema } from "./native-usage-sample.js";

function notification(amount: unknown, currency: unknown = "USD", sessionId = "native") {
  return {
    sessionId,
    update: { sessionUpdate: "usage_update", used: 999, size: 10000, cost: { amount, currency } },
  } as SessionNotification;
}
function setup() {
  const accounting = new ACPNativeAccounting();
  const lease = accounting.acquire();
  accounting.bindSession("native");
  const connection = {};
  const prompt = accounting.start(connection, "logical", "native", "message");
  return { accounting, lease, connection, prompt };
}
describe("ACP owned accounting state", () => {
  it("repeated same-round session cost preserves sample identity and sequence", () => {
    const { accounting, lease } = setup();
    accounting.observe(lease, notification(1));
    const first = accounting.sample("logical", { inputTokens: 10 });
    accounting.observe(lease, notification(1));
    expect(accounting.sample("logical", { inputTokens: 10 })).toEqual(first);
  });

  it("invalid, omitted and auxiliary-only counters do not guess token categories", () => {
    const { accounting } = setup();
    const sample = accounting.sample("logical", {
      inputTokens: NaN,
      outputTokens: Infinity,
      cachedReadTokens: null,
      cachedWriteTokens: -1,
      thoughtTokens: 0,
      totalTokens: 20,
    })!;
    expect(sample.observations).toEqual([]);
    expect(sample.auxiliaryObservations).toEqual([
      expect.objectContaining({ field: "reasoningOutputTokens", value: 0, basis: "unknown" }),
      expect.objectContaining({ field: "totalTokens", value: 20, basis: "unknown" }),
    ]);
    expect(NativeUsageSampleSchema.safeParse(sample).success).toBe(true);
    expect(accounting.sample("logical", {})).toBeUndefined();
    expect(accounting.sample("logical", { used: 999, size: 10000 })).toBeUndefined();
  });

  it("zero cost is real unknown evidence and malformed cost cannot replace it", () => {
    const { accounting, lease } = setup();
    accounting.observe(lease, notification(0, "EUR"));
    const first = accounting.sample("logical");
    for (const amount of [null, NaN, Infinity, -1, "4", undefined])
      accounting.observe(lease, notification(amount));
    for (const currency of [null, "", 5, "x".repeat(513)])
      accounting.observe(lease, notification(999, currency));
    expect(accounting.sample("logical")).toEqual(first);
    expect(first?.observations[0]).toMatchObject({
      value: 0,
      coverage: "unknown",
      pricing: { pricingSource: "unknown", currency: "EUR" },
    });
  });

  it("acquisition displacement invalidates old prompt and late callbacks before same-ID binding", async () => {
    const { accounting, lease, prompt } = setup();
    const delivered: SessionNotification[] = [];
    const client: Client = {
      async requestPermission() {
        return { outcome: { outcome: "cancelled" } };
      },
      async sessionUpdate(value) {
        delivered.push(value);
      },
    };
    const old = accounting.client(client, lease);
    const nextLease = accounting.acquire();
    accounting.bindSession("native");
    const next = accounting.start({}, "next", "native", "next-message");
    expect(accounting.owns(prompt)).toBe(false);
    await old.sessionUpdate(notification(999));
    expect(delivered).toHaveLength(0);
    expect(accounting.sample("next")).toBeUndefined();
    await accounting.client(client, nextLease).sessionUpdate(notification(1));
    expect(delivered).toHaveLength(1);
    expect(accounting.owns(next)).toBe(true);
    accounting.end("logical");
    expect(accounting.owns(next)).toBe(true);
  });

  it("prebind native identity is verified only by the actual session response and pending state is bounded", () => {
    const accounting = new ACPNativeAccounting();
    const lease = accounting.acquire();
    accounting.observe(lease, notification(5, "EUR", "verified"));
    for (let i = 0; i < 5000; i++)
      accounting.observe(lease, notification(999, "USD", `foreign-${i}`));
    accounting.bindSession("verified");
    accounting.start({}, "logical", "verified", "message");
    expect(accounting.sample("logical")?.observations).toEqual([
      expect.objectContaining({ value: 5, coverage: "unknown" }),
    ]);
    expect(NativeUsageSampleSchema.safeParse(accounting.sample("logical")).success).toBe(true);
    const another = new ACPNativeAccounting();
    const anotherLease = another.acquire();
    for (let i = 0; i < 5000; i++)
      another.observe(anotherLease, notification(999, "USD", `foreign-${i}`));
    another.observe(anotherLease, notification(5, "EUR", "verified"));
    another.bindSession("verified");
    another.start({}, "logical", "verified", "message");
    expect(another.sample("logical")).toBeUndefined();
  });

  it("returned snapshots do not mutate with later costs or native counter reset", () => {
    const { accounting, lease } = setup();
    accounting.observe(lease, notification(100));
    const first = accounting.sample("logical")!;
    accounting.observe(lease, notification(5));
    accounting.observe(lease, notification(8));
    const next = accounting.sample("logical")!;
    expect(first.observations[0]?.value).toBe(100);
    expect(next.observations[0]?.value).toBe(8);
    expect(next.observations[0]?.generation.id).not.toBe(first.observations[0]?.generation.id);
    expect(next.observations[0]?.baseline).toBeUndefined();
  });

  it("long actual request identities and all evidence remain bounded", () => {
    const accounting = new ACPNativeAccounting();
    accounting.acquire();
    accounting.bindSession("n".repeat(512));
    const prompt = accounting.start({}, "logical", "n".repeat(512), "m".repeat(5000));
    expect(prompt.messageId.length).toBeLessThanOrEqual(128);
    const sample = accounting.sample("logical", {
      inputTokens: 10,
      outputTokens: 4,
      cachedReadTokens: 3,
      cachedWriteTokens: 2,
      thoughtTokens: 1,
      totalTokens: 20,
    })!;
    expect(sample.observations).toHaveLength(4);
    expect(sample.auxiliaryObservations).toHaveLength(2);
    expect(sample.observations[0]!.scopeId.length).toBeLessThanOrEqual(512);
    expect(NativeUsageSampleSchema.safeParse(sample).success).toBe(true);
  });

  it("oversized native identity cannot create an invalid sample or an unbounded pending owner", () => {
    const accounting = new ACPNativeAccounting();
    accounting.acquire();
    const prompt = accounting.start({}, "logical", "n".repeat(5000), "message");
    expect(prompt.nativeSessionId.length).toBeLessThanOrEqual(512);
    expect(accounting.sample("logical", { inputTokens: 10 })).toBeUndefined();
  });

  it("sequence exhaustion rotates a stable unknown scope without returning to an old cursor", () => {
    const { accounting, lease } = setup();
    accounting.observe(lease, notification(1));
    const sample = accounting.sample("logical")!;
    const original = sample.observations[0]!;
    expect(transitionACPCost).toBeTypeOf("function");
    const rollover = transitionACPCost({
      previous: original,
      sequence: Number.MAX_SAFE_INTEGER,
      amount: 2,
      currency: "USD",
      initialScopeId: original.scopeId,
      rolloverId: "rollover-scope",
      generationId: "rollover-generation",
    });
    const next = transitionACPCost({
      previous: rollover,
      sequence: rollover.sequence,
      amount: 3,
      currency: "USD",
      initialScopeId: original.scopeId,
      rolloverId: "unused-successor-scope",
      generationId: "unused-successor-generation",
    });
    expect(rollover.scopeId).not.toBe(original.scopeId);
    expect(rollover.scopeId).toBe(`${original.scopeId}:rollover-scope`);
    expect(rollover.sequence).toBe(1);
    expect(rollover.generation).toEqual({ id: "rollover-generation", ordinal: 1 });
    expect(next.scopeId).toBe(rollover.scopeId);
    expect(next.sequence).toBe(2);
    expect(next.generation).toEqual(rollover.generation);
    expect(rollover.coverage).toBe("unknown");
    expect(next.coverage).toBe("unknown");
    expect(next).toMatchObject({
      source: "acp.usage_update.cost",
      field: "totalCostUsd",
      basis: "session-cumulative",
      value: 3,
      pricing: { kind: "provider-estimate", pricingSource: "unknown", currency: "USD" },
    });
    expect(original.sequence).toBe(1);
    expect(original.value).toBe(1);
    expect(NativeUsageSampleSchema.safeParse({ ...sample, observations: [rollover] }).success).toBe(
      true,
    );
    expect(NativeUsageSampleSchema.safeParse({ ...sample, observations: [next] }).success).toBe(
      true,
    );
    accounting.observe(lease, notification(2));
    accounting.observe(lease, notification(3));
    expect(accounting.sample("logical")!.observations[0]).toMatchObject({
      scopeId: original.scopeId,
      sequence: 3,
      value: 3,
      coverage: "unknown",
    });
    expect(NativeUsageSampleSchema.safeParse(accounting.sample("logical")).success).toBe(true);
  });

  it("closed acquisition suppresses callbacks and samples, not the newer owner", async () => {
    const { accounting, lease, prompt } = setup();
    accounting.close();
    accounting.observe(lease, notification(999));
    expect(accounting.owns(prompt)).toBe(false);
    expect(accounting.sample("logical", { inputTokens: 999 })).toBeUndefined();
    const next = accounting.acquire();
    accounting.bindSession("native");
    accounting.start({}, "next", "native", "message");
    accounting.observe(lease, notification(999));
    accounting.observe(next, notification(1));
    expect(accounting.sample("next")?.observations[0]?.value).toBe(1);
  });
});
