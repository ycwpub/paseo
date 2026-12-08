import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InvocationLedger } from "./invocation-ledger.js";

const homes: string[] = [];
async function setup() {
  const home = await mkdtemp(join(tmpdir(), "paseo-native-usage-"));
  homes.push(home);
  const ledger = new InvocationLedger(home, () => 1_800_000_000_000);
  await ledger.begin({ invocationId: "call", agentId: "agent", provider: "custom" });
  await ledger.update("call", { turnId: "turn", sessionId: "session" });
  return { ledger, home };
}
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

function observation(value: number, sequence: number, overrides = {}) {
  return {
    source: "native.stats",
    field: "inputTokens",
    value,
    sequence,
    basis: "invocation-cumulative",
    scopeId: "native-scope",
    generation: { id: "g1", ordinal: 1 },
    coverage: "complete",
    ...overrides,
  };
}
function sample(observations: ReturnType<typeof observation>[], turnId = "turn") {
  return { turnId, nativeSessionId: "session", observations };
}
async function row(ledger: InvocationLedger) {
  return (await ledger.snapshot()).rows[0]!;
}

describe("native usage normalization in the ledger transaction", () => {
  it("replaces invocation cumulative snapshots instead of adding them", async () => {
    const { ledger } = await setup();
    await ledger.recordSample("call", sample([observation(100, 1)]));
    await ledger.recordSample("call", sample([observation(150, 2)]));
    expect((await row(ledger)).usage).toEqual({ inputTokens: 150 });
  });

  it("persists session baseline contributions and deduplicates across stores", async () => {
    const { ledger, home } = await setup();
    const obs = (value: number, sequence: number) =>
      observation(value, sequence, {
        basis: "session-cumulative",
        baseline: { value: 100, sequence: 0 },
      });
    await ledger.recordSample("call", sample([obs(150, 1)]));
    expect((await row(ledger)).usage?.inputTokens).toBe(50);
    await new InvocationLedger(home, () => 1_800_000_000_000).recordSample(
      "call",
      sample([obs(160, 2)]),
    );
    await ledger.recordSample("call", sample([obs(160, 2)]));
    expect((await row(ledger)).usage?.inputTokens).toBe(60);
    expect((await ledger.snapshot()).nativeUsageCursors).toHaveLength(1);
  });

  it("retains an unknown restored prefix and only counts subsequent observed differences", async () => {
    const { ledger, home } = await setup();
    const obs = (value: number, sequence: number) =>
      observation(value, sequence, { basis: "session-cumulative" });
    await ledger.recordSample("call", sample([obs(100, 1)]));
    expect((await row(ledger)).usage?.inputTokens).toBeUndefined();
    await new InvocationLedger(home, () => 1_800_000_000_000).recordSample(
      "call",
      sample([obs(120, 2)]),
    );
    expect((await row(ledger)).usage?.inputTokens).toBe(20);
    expect((await row(ledger)).nativeAccounting?.observations[0]?.prefixUnknown).toBe(true);
  });

  it("uses a reliable previous-turn cursor as the next invocation baseline", async () => {
    const { ledger } = await setup();
    await ledger.recordSample(
      "call",
      sample([
        observation(100, 1, { basis: "session-cumulative", baseline: { value: 90, sequence: 0 } }),
      ]),
    );
    await ledger.finish("call", "completed");
    await ledger.begin({ invocationId: "next", agentId: "agent", provider: "custom" });
    await ledger.update("next", { turnId: "next-turn", sessionId: "session" });
    await ledger.recordSample(
      "next",
      sample([observation(120, 2, { basis: "session-cumulative" })], "next-turn"),
    );
    expect((await ledger.snapshot()).rows[1]?.usage?.inputTokens).toBe(20);
  });

  it("turns rollback into an unknown new segment without refund or recharging the old total", async () => {
    const { ledger } = await setup();
    const obs = (value: number, sequence: number) =>
      observation(value, sequence, {
        basis: "session-cumulative",
        baseline: { value: 100, sequence: 0 },
      });
    for (const [value, sequence] of [
      [150, 1],
      [10, 2],
      [15, 3],
      [150, 1],
    ]) {
      await ledger.recordSample("call", sample([obs(value!, sequence!)]));
    }
    expect((await row(ledger)).usage?.inputTokens).toBe(55);
    expect((await row(ledger)).nativeAccounting?.observations[0]).toMatchObject({
      prefixUnknown: true,
      resets: 1,
    });
  });

  it("ignores old turns, old explicit generations and samples after completion", async () => {
    const { ledger } = await setup();
    await ledger.recordSample("call", sample([observation(100, 1)]));
    await ledger.recordSample("call", sample([observation(1000, 2)], "old-turn"));
    await ledger.recordSample(
      "call",
      sample([observation(5, 1, { generation: { id: "g2", ordinal: 2 } })]),
    );
    await ledger.recordSample("call", sample([observation(200, 3)]));
    const before = await ledger.snapshot();
    await ledger.finish("call", "completed");
    await ledger.recordSample("call", sample([observation(999, 5)]));
    expect((await row(ledger)).usage?.inputTokens).toBe(100);
    expect((await ledger.snapshot()).nativeUsageCursors).toEqual(before.nativeUsageCursors);
  });

  it("handles proven delta IDs and missing fields without filling zeros", async () => {
    const { ledger } = await setup();
    const obs = (value: number, sequence: number) =>
      observation(value, sequence, { basis: "delta" });
    await ledger.recordSample("call", sample([obs(5, 1)]));
    await ledger.recordSample("call", sample([obs(5, 1)]));
    await ledger.recordSample("call", sample([obs(7, 2)]));
    expect((await row(ledger)).usage).toEqual({ inputTokens: 12 });
  });

  it("keeps unknown native scope out of reliable usage totals", async () => {
    const { ledger } = await setup();
    await ledger.recordSample(
      "call",
      sample([observation(100, 1, { basis: "unknown", coverage: "unknown" })]),
    );
    expect((await row(ledger)).usage).toBeUndefined();
    expect((await row(ledger)).nativeAccounting?.unknownCoverage).toBe(true);
  });

  it("subtracts decimal costs before numeric projection and sums multiple sources exactly", async () => {
    const { ledger } = await setup();
    const cost = observation(0.3, 1, {
      field: "totalCostUsd",
      basis: "session-cumulative",
      baseline: { value: 0.2, sequence: 0 },
      pricing: { kind: "provider-estimate", pricingSource: "list", currency: "USD" },
    });
    await ledger.setBudget({ amountUsd: 0.3, thresholds: [100] });
    await ledger.recordSample(
      "call",
      sample([
        cost,
        observation(0.2, 1, {
          ...cost,
          source: "second",
          basis: "invocation-cumulative",
          baseline: undefined,
          value: 0.2,
        }),
      ]),
    );
    expect((await row(ledger)).usage?.totalCostUsd).toBe(0.3);
    expect((await ledger.getBudget()).actualCostUsd).toBe(0.3);
    expect(await ledger.getBudgetAlerts()).toHaveLength(1);
  });

  it("retains native price guesses as estimates without charging the monthly budget", async () => {
    const { ledger } = await setup();
    await ledger.recordSample(
      "call",
      sample([
        observation(9, 1, {
          field: "totalCostUsd",
          pricing: { kind: "provider-estimate", pricingSource: "unknown", currency: "USD" },
        }),
      ]),
    );
    expect((await row(ledger)).usage?.totalCostUsd).toBeUndefined();
    expect((await row(ledger)).nativeAccounting?.estimatedCostUsd).toBe(9);
    expect((await ledger.getBudget()).actualCostUsd).toBe(0);
  });

  it("keeps per-model, main-loop and billing evidence while applying field-specific bases", async () => {
    const { ledger } = await setup();
    await ledger.recordSample(
      "call",
      sample([
        observation(10, 1, { model: "model-a", coverage: "main-loop" }),
        observation(20, 1, { model: "model-b" }),
        observation(0.5, 1, {
          field: "totalCostUsd",
          basis: "session-cumulative",
          baseline: { value: 0.4, sequence: 0 },
          pricing: { kind: "billed", pricingSource: "contract", currency: "USD" },
        }),
      ]),
    );
    expect((await row(ledger)).usage).toEqual({ inputTokens: 30, totalCostUsd: 0.1 });
    expect((await row(ledger)).nativeAccounting?.observations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          model: "model-a",
          coverage: "main-loop",
          source: "native.stats",
        }),
        expect.objectContaining({
          pricing: { kind: "billed", pricingSource: "contract", currency: "USD" },
        }),
      ]),
    );
  });

  it("bounds cursor retention and degrades coverage without blocking admission", async () => {
    const { ledger } = await setup();
    // Exercise the bound with one transaction per batch, not thousands of filesystem writes.
    for (let batch = 0; batch < 34; batch++) {
      await ledger.recordSample(
        "call",
        sample(
          Array.from({ length: 64 }, (_, i) =>
            observation(100, 1, {
              source: `source-${batch * 64 + i}`,
              basis: "session-cumulative",
            }),
          ),
        ),
      );
    }
    expect((await ledger.snapshot()).nativeUsageCursors!.length).toBeLessThanOrEqual(2048);
    expect((await row(ledger)).nativeAccounting?.unknownCoverage).toBe(true);
    await ledger.begin({ invocationId: "next", agentId: "agent", provider: "custom" });
    expect((await ledger.snapshot()).rows[1]?.status).toBe("started");
  });

  it("expires cursors and retains observed cost instead of inventing a restored baseline", async () => {
    const { ledger, home } = await setup();
    await ledger.recordSample(
      "call",
      sample([observation(100, 1, { basis: "session-cumulative" })]),
    );
    const later = new InvocationLedger(home, () => 1_800_000_000_000 + 31 * 86400_000);
    await later.begin({ invocationId: "later", agentId: "agent", provider: "custom" });
    await later.update("later", { turnId: "later-turn", sessionId: "session" });
    await later.recordSample(
      "later",
      sample([observation(120, 2, { basis: "session-cumulative" })], "later-turn"),
    );
    expect((await later.snapshot()).rows[1]?.usage?.inputTokens).toBeUndefined();
  });

  it("degrades malformed samples without damaging quota state", async () => {
    const { ledger } = await setup();
    await ledger.recordSample("call", { turnId: "turn", observations: [{ value: Number.NaN }] });
    expect((await row(ledger)).nativeAccounting?.unknownCoverage).toBe(true);
    await ledger.finish("call", "failed");
    expect((await row(ledger)).status).toBe("failed");
  });

  it("persists the explicit native baseline as evidence", async () => {
    const { ledger } = await setup();
    await ledger.recordSample(
      "call",
      sample([
        observation(150, 1, {
          basis: "session-cumulative",
          baseline: { value: 100, sequence: 0 },
        }),
      ]),
    );
    expect((await row(ledger)).nativeAccounting?.observations[0]).toMatchObject({
      baseline: { value: 100, sequence: 0 },
    });
  });

  it("does not count intervening session work when the next turn supplies a newer baseline", async () => {
    const { ledger } = await setup();
    await ledger.recordSample(
      "call",
      sample([
        observation(100, 1, {
          basis: "session-cumulative",
          baseline: { value: 90, sequence: 0 },
        }),
      ]),
    );
    await ledger.finish("call", "completed");
    await ledger.begin({ invocationId: "next", agentId: "agent", provider: "custom" });
    await ledger.update("next", { turnId: "next-turn", sessionId: "session" });
    await ledger.recordSample(
      "next",
      sample(
        [
          observation(160, 3, {
            basis: "session-cumulative",
            baseline: { value: 150, sequence: 2 },
          }),
        ],
        "next-turn",
      ),
    );
    expect((await ledger.snapshot()).rows[1]?.usage?.inputTokens).toBe(10);
  });

  it("bounds actual global cursor occupancy across invocation rows and refuses extra cursors without rejecting calls", async () => {
    const { ledger } = await setup();
    for (let batch = 0; batch < 33; batch++) {
      const id = `call-${batch}`;
      await ledger.begin({ invocationId: id, agentId: "agent", provider: "custom" });
      await ledger.update(id, { turnId: "turn", sessionId: "session" });
      await ledger.recordSample(
        id,
        sample(
          Array.from({ length: 64 }, (_, i) =>
            observation(100, 1, {
              source: `global-${batch * 64 + i}`,
              basis: "session-cumulative",
            }),
          ),
        ),
      );
      await ledger.finish(id, "completed");
    }
    const state = await ledger.snapshot();
    expect(state.nativeUsageCursors).toHaveLength(2048);
    expect(state.rows[33]?.nativeAccounting?.unknownCoverage).toBe(true);
    await ledger.begin({ invocationId: "admitted", agentId: "agent", provider: "custom" });
    expect((await ledger.snapshot()).rows.at(-1)?.status).toBe("started");
  });

  it("does not mix native sessions or accept same-ordinal conflicting generations", async () => {
    const { ledger } = await setup();
    await ledger.recordSample("call", sample([observation(100, 1)]));
    await ledger.recordSample("call", {
      ...sample([observation(900, 2)]),
      nativeSessionId: "other",
    });
    await ledger.recordSample(
      "call",
      sample([observation(900, 2, { generation: { id: "ambiguous", ordinal: 1 } })]),
    );
    expect((await row(ledger)).usage?.inputTokens).toBe(100);
  });

  it.each([
    ["list", "unknown", 1, 2],
    ["unknown", "list", 2, 1],
  ] as const)(
    "preserves per-increment provenance across %s to %s",
    async (first, second, priced, estimate) => {
      const { ledger } = await setup();
      const cost = (value: number, sequence: number, pricingSource: string) =>
        observation(value, sequence, {
          field: "totalCostUsd",
          pricing: { kind: "provider-estimate", pricingSource, currency: "USD" },
        });
      await ledger.recordSample("call", sample([cost(1, 1, first)]));
      await ledger.recordSample("call", sample([cost(3, 2, second)]));
      const saved = await row(ledger);
      expect(saved.usage?.totalCostUsd).toBe(priced);
      expect(saved.nativeAccounting?.estimatedCostUsd).toBe(estimate);
      expect(
        saved.nativeAccounting?.observations[0]?.costSegments?.map(
          (segment) => segment.pricing?.pricingSource,
        ),
      ).toEqual([first, second]);
      expect((await ledger.getBudget()).actualCostUsd).toBe(priced);
      expect((await ledger.getBudget()).coverage.pricedRows).toBe(1);
      await ledger.recordSample("call", sample([cost(3, 2, second)]));
      expect((await ledger.getBudget()).actualCostUsd).toBe(priced);
    },
  );

  it("supports the verified managed pricing basis without guessing from the provider", async () => {
    const { ledger } = await setup();
    await ledger.recordSample(
      "call",
      sample([
        observation(0.7, 1, {
          field: "totalCostUsd",
          pricing: { kind: "provider-estimate", pricingSource: "managed", currency: "USD" },
        }),
      ]),
    );
    expect((await ledger.getBudget()).actualCostUsd).toBe(0.7);
    expect((await row(ledger)).nativeAccounting?.observations[0]?.pricing?.pricingSource).toBe(
      "managed",
    );
  });

  it("bounds pricing transitions without reclassifying or recharging dropped segments", async () => {
    const { ledger } = await setup();
    for (let sequence = 1; sequence <= 18; sequence++)
      await ledger.recordSample(
        "call",
        sample([
          observation(sequence, sequence, {
            field: "totalCostUsd",
            pricing: {
              kind: "provider-estimate",
              pricingSource: sequence % 2 ? "list" : "unknown",
              currency: "USD",
            },
          }),
        ]),
      );
    expect((await row(ledger)).nativeAccounting?.observations[0]?.costSegments).toHaveLength(16);
    expect((await row(ledger)).nativeAccounting?.unknownCoverage).toBe(true);
    expect((await ledger.getBudget()).actualCostUsd).toBe(8);
    await ledger.finish("call", "completed");
    await ledger.begin({ invocationId: "still-admitted", agentId: "agent", provider: "custom" });
  });

  it("degrades uncloneable invalid sample values without blocking provider accounting", async () => {
    const { ledger } = await setup();
    await ledger.recordSample("call", { turnId: "turn", observations: [() => 1] });
    expect((await row(ledger)).nativeAccounting?.unknownCoverage).toBe(true);
    await ledger.finish("call", "completed");
  });

  it("records the cursor baseline actually used instead of an obsolete supplied baseline", async () => {
    const { ledger } = await setup();
    await ledger.recordSample(
      "call",
      sample([
        observation(150, 1, { basis: "session-cumulative", baseline: { value: 100, sequence: 0 } }),
      ]),
    );
    await ledger.finish("call", "completed");
    await ledger.begin({ invocationId: "next", agentId: "agent", provider: "custom" });
    await ledger.update("next", { turnId: "next-turn", sessionId: "session" });
    await ledger.recordSample(
      "next",
      sample(
        [
          observation(160, 2, {
            basis: "session-cumulative",
            baseline: { value: 100, sequence: 0 },
          }),
        ],
        "next-turn",
      ),
    );
    expect((await ledger.snapshot()).rows[1]?.nativeAccounting?.observations[0]?.baseline).toEqual({
      value: 150,
      sequence: 1,
    });
    expect((await ledger.snapshot()).rows[1]?.usage?.inputTokens).toBe(10);
  });

  it("counts explicitly proven deltas in a new generation while rejecting old generation replay", async () => {
    const { ledger } = await setup();
    await ledger.recordSample("call", sample([observation(5, 1, { basis: "delta" })]));
    await ledger.recordSample(
      "call",
      sample([observation(7, 1, { basis: "delta", generation: { id: "g2", ordinal: 2 } })]),
    );
    await ledger.recordSample("call", sample([observation(100, 2, { basis: "delta" })]));
    expect((await row(ledger)).usage?.inputTokens).toBe(12);
  });

  it("keeps native scope identity stable across late session attribution", async () => {
    const { ledger } = await setup();
    await ledger.begin({ invocationId: "late-call", agentId: "agent", provider: "custom" });
    await ledger.update("late-call", { turnId: "late-turn" });
    await ledger.recordSample("late-call", {
      turnId: "late-turn",
      observations: [observation(100, 1)],
    });
    await ledger.update("late-call", { sessionId: "late-native-session" });
    await ledger.recordSample("late-call", {
      turnId: "late-turn",
      observations: [observation(150, 2)],
    });
    expect((await ledger.snapshot()).rows[1]?.usage?.inputTokens).toBe(150);
    expect((await ledger.snapshot()).nativeUsageCursors).toHaveLength(1);
  });
});
