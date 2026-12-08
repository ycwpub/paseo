import { describe, expect, it } from "vitest";
import { CodexNativeAccounting } from "./codex-native-accounting.js";
import { NativeUsageSampleSchema } from "./native-usage-sample.js";

function usage(value: number, extras = {}) {
  return {
    total: { inputTokens: value, outputTokens: value, cachedInputTokens: value, ...extras },
  };
}
function setup(fresh = true) {
  const accounting = new CodexNativeAccounting();
  accounting.acquire("native-thread", fresh);
  accounting.begin("logical-A");
  accounting.awaitingNativeStart();
  accounting.ownNativeTurn("native-thread", "native-A");
  return accounting;
}
describe("Codex owned sample state", () => {
  it("retired abandoned native IDs cannot claim a successor awaiting its native identity", () => {
    const accounting = setup();
    accounting.observe("native-thread", "native-A", usage(10));
    accounting.abandon();
    accounting.begin("logical-B");
    accounting.awaitingNativeStart();
    accounting.ownNativeTurn("native-thread", "native-A");
    expect(accounting.observe("native-thread", "native-A", usage(999))).toBeUndefined();
    accounting.ownNativeTurn("native-thread", "native-B");
    expect(accounting.observe("native-thread", "native-B", usage(100))?.turnId).toBe("logical-B");
  });

  it("an old response must not claim a newer logical launch", () => {
    const accounting = setup();
    accounting.abandon();
    accounting.begin("logical-B");
    accounting.awaitingNativeStart();
    accounting.ownNativeTurn("native-thread", "late-old-response", "logical-A");
    expect(accounting.observe("native-thread", "late-old-response", usage(999))).toBeUndefined();
  });

  it("only an armed native root launch may acquire accounting ownership", () => {
    const accounting = new CodexNativeAccounting();
    accounting.acquire("native-thread", true);
    accounting.begin("logical");
    accounting.ownNativeTurn("native-thread", "native");
    expect(accounting.observe("native-thread", "native", usage(10))).toBeUndefined();
    accounting.awaitingNativeStart();
    accounting.ownNativeTurn("foreign", "native");
    expect(accounting.observe("foreign", "native", usage(10))).toBeUndefined();
  });

  it("late terminal and usage cannot advance a completed native turn", () => {
    const accounting = setup();
    accounting.observe("native-thread", "native-A", usage(10));
    accounting.finishNative("native-thread", "native-A", false);
    expect(accounting.observe("native-thread", "native-A", usage(999))).toBeUndefined();
    expect(accounting.finishNative("native-thread", "native-A", false)).toBeUndefined();
  });

  it("same root native thread across logical turns shares scope and owned generation", () => {
    const accounting = setup();
    const first = accounting.observe("native-thread", "native-A", usage(10))!;
    accounting.finishNative("native-thread", "native-A", false);
    accounting.begin("logical-B");
    accounting.awaitingNativeStart();
    accounting.ownNativeTurn("native-thread", "native-B");
    const second = accounting.observe("native-thread", "native-B", usage(15))!;
    expect(second.observations[0]).toMatchObject({
      scopeId: first.observations[0]!.scopeId,
      generation: first.observations[0]!.generation,
      baseline: { value: 10, sequence: first.observations[0]!.sequence },
    });
  });

  it("fresh and resumed acquired generations have distinct custody even with identical native IDs", () => {
    const first = setup().observe("native-thread", "native-A", usage(10))!;
    const second = setup(false).observe("native-thread", "native-A", usage(10))!;
    expect(first.observations[0]!.scopeId).not.toBe(second.observations[0]!.scopeId);
    expect(second.observations[0]!.baseline).toBeUndefined();
  });

  it("missing accounting never manufactures a sample from context-only values", () => {
    const accounting = setup();
    expect(
      accounting.observe("native-thread", "native-A", { last: { inputTokens: 999 } }),
    ).toBeUndefined();
    expect(accounting.finishNative("native-thread", "native-A", false)).toBeUndefined();
  });

  it("malformed, omitted, nonfinite and negative native values are not zeros", () => {
    const accounting = setup();
    const sample = accounting.observe("native-thread", "native-A", {
      total: {
        inputTokens: 0,
        outputTokens: NaN,
        cachedInputTokens: Infinity,
        cacheWriteInputTokens: -1,
      },
    })!;
    expect(sample.observations.map((o) => [o.field, o.value])).toEqual([["inputTokens", 0]]);
    expect(sample.unknownCoverage).toBe(true);
  });

  it("bounded observations degrade coverage without accepting invalid oversized samples", () => {
    const accounting = setup(false);
    for (let i = 0; i < 100; i++) {
      accounting.observe(
        "native-thread",
        "native-A",
        usage(i, { totalTokens: i * 2, reasoningOutputTokens: i }),
      );
      accounting.invalidate();
    }
    const sample = accounting.observe("native-thread", "native-A", usage(200))!;
    expect(sample.observations.length).toBeLessThanOrEqual(64);
    expect(sample.auxiliaryObservations!.length).toBeLessThanOrEqual(64);
    expect(sample.unknownCoverage).toBe(true);
    expect(NativeUsageSampleSchema.safeParse(sample).success).toBe(true);
  });

  it("returned snapshots remain unchanged when later observations replace current readings", () => {
    const accounting = setup(false);
    const first = accounting.observe("native-thread", "native-A", usage(100))!;
    accounting.observe("native-thread", "native-A", usage(120));
    expect(first.observations.every((o) => o.value === 100)).toBe(true);
    expect(first.observations).toHaveLength(3);
  });

  it("repeated cumulative snapshots retain observation sequences", () => {
    const accounting = setup(false);
    const first = accounting.observe("native-thread", "native-A", usage(100))!;
    expect(accounting.observe("native-thread", "native-A", usage(100))).toEqual(first);
  });

  it("a bounded terminal cannot establish a stale baseline for readings it could not retain", () => {
    const accounting = setup(false);
    for (let i = 0; i < 21; i++) {
      accounting.observe("native-thread", "native-A", usage(i));
      accounting.invalidate();
    }
    accounting.observe("native-thread", "native-A", usage(100));
    accounting.observe("native-thread", "native-A", usage(105));
    accounting.finishNative("native-thread", "native-A", false);
    accounting.begin("logical-B");
    accounting.awaitingNativeStart();
    accounting.ownNativeTurn("native-thread", "native-B");
    const sample = accounting.observe("native-thread", "native-B", usage(200))!;
    expect(sample.observations[0]!.baseline).toBeUndefined();
  });
});
