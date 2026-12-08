import { expect, it } from "vitest";
import {
  OpenCodeNativeAccounting,
  transitionOpenCodeSequence,
  OPENCODE_ACCOUNTING_LIMITS,
} from "./opencode-native-accounting.js";
import { NativeUsageSampleSchema } from "./native-usage-sample.js";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";

const message = (parentID = "request", id = "assistant", sessionID = "native") => ({
  type: "message.updated",
  properties: { info: { id, sessionID, role: "assistant", parentID } },
});
const part = (
  id = "step",
  tokens: unknown = { input: 10, output: 5, reasoning: 2, total: 42, cache: { read: 3, write: 4 } },
  cost: unknown = 0.1,
  messageID = "assistant",
  sessionID = "native",
) => ({
  type: "message.part.updated",
  properties: { part: { id, sessionID, messageID, type: "step-finish", tokens, cost } },
});
function setup(clock = () => 1) {
  const c = new OpenCodeNativeAccounting("native", clock);
  c.start("turn");
  c.submit("turn", "request");
  const lease = c.lease;
  c.observe(lease, message());
  return { c, lease };
}
const value = (c: OpenCodeNativeAccounting, field: string) =>
  c.sample("turn")?.observations.find((o) => o.field === field);

it("two steps upsert mutable snapshots; duplicates and aggregate never inflate", () => {
  const { c, lease } = setup();
  c.observe(lease, part());
  const first = c.sample("turn")!;
  c.observe(lease, part());
  expect(c.sample("turn")).toEqual(first);
  c.observe(lease, {
    ...message(),
    properties: { info: { ...message().properties.info, tokens: { input: 900 }, cost: 90 } },
  });
  expect(c.sample("turn")).toEqual(first);
  c.observe(lease, part("step", { input: 15, output: 6, cache: { write: 4 } }, 0.2));
  expect(value(c, "inputTokens")?.value).toBe(15);
  expect(value(c, "outputTokens")?.value).toBe(6);
  c.observe(lease, part("second"));
  expect(value(c, "inputTokens")?.value).toBe(25);
  expect(value(c, "totalCostUsd")).toMatchObject({
    value: 0.3,
    pricing: { currency: "USD", pricingSource: "unknown", kind: "provider-estimate" },
  });
  expect(c.sample("turn")?.auxiliaryObservations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: "totalTokens", value: 42 }),
      expect.objectContaining({ field: "reasoningOutputTokens", value: 2 }),
    ]),
  );
  expect(first.observations[0]?.value).toBe(10);
  NativeUsageSampleSchema.parse(c.sample("turn"));
});

it("present finite fields only: missing is not zero and explicit total is never derived", () => {
  const { c, lease } = setup();
  c.observe(
    lease,
    part("step", { input: 0, output: -1, reasoning: null, cache: { read: "3", write: 4 } }, null),
  );
  expect(c.sample("turn")?.observations).toEqual([
    expect.objectContaining({ field: "inputTokens", value: 0 }),
    expect.objectContaining({ field: "cachedWriteTokens", value: 4 }),
  ]);
  expect(c.sample("turn")?.auxiliaryObservations).toBeUndefined();
  c.observe(lease, part("second", { input: Infinity, output: NaN, total: 42 }, null));
  expect(c.sample("turn")?.auxiliaryObservations).toEqual([
    expect.objectContaining({ field: "totalTokens", value: 42 }),
  ]);
});

it("decreasing snapshots retain unknown raw evidence without refunds or silently repricing", () => {
  const { c, lease } = setup();
  c.observe(lease, part());
  c.observe(lease, part("step", { input: 1, output: 6 }, 0.01));
  expect(value(c, "inputTokens")).toMatchObject({
    value: 1,
    basis: "unknown",
    coverage: "unknown",
  });
  expect(value(c, "outputTokens")).toMatchObject({ value: 6, basis: "invocation-cumulative" });
  expect(value(c, "totalCostUsd")).toMatchObject({ value: 0.01, basis: "unknown" });
  c.observe(lease, part("step", { input: 20 }, 0.2));
  expect(value(c, "inputTokens")?.basis).toBe("unknown");
});

it("part-before-parent repairs by a native message, but old and foreign owners cannot charge", () => {
  const c = new OpenCodeNativeAccounting("native");
  c.start("turn");
  c.submit("turn", "request");
  c.observe(c.lease, part());
  expect(c.pendingMessageIds()).toEqual(["assistant"]);
  expect(c.sample("turn")?.observations).toEqual([]);
  c.observe(c.lease, message("request", "assistant", "child"));
  expect(c.sample("turn")?.observations).toEqual([]);
  c.observe(c.lease, message("old"));
  expect(c.sample("turn")?.observations).toEqual([]);
  c.observe(c.lease, message());
  expect(value(c, "inputTokens")?.value).toBe(10);
  c.observe(c.lease, part("child-step", undefined, 999, "assistant", "child"));
  expect(value(c, "totalCostUsd")?.value).toBe(0.1);
});

it("request rejection, pending steer and successor races use exact captured owners", () => {
  const { c, lease } = setup();
  c.submit("turn", "steer");
  c.observe(lease, message("steer", "steered"));
  c.observe(lease, part("steered-step", undefined, 0.1, "steered"));
  expect(value(c, "inputTokens")?.value).toBe(10);
  c.reject("turn", "steer");
  expect(c.sample("turn")?.observations).toEqual([]);
  c.end("old");
  expect(c.sample("turn")).toBeDefined();
  c.start("next");
  c.submit("next", "next-request");
  c.reject("turn", "request");
  c.observe(lease, message());
  c.observe(lease, part());
  expect(c.sample("next")?.observations).toEqual([]);
  expect(c.sample("turn")).toBeUndefined();
});

it("reconnect and failed/truncated/busy history cannot rebill old steps; reliable current evidence survives", () => {
  const { c, lease } = setup();
  c.observe(lease, part());
  c.reconnect();
  c.observe(lease, part("stale", undefined, 900));
  c.observe(c.lease, part());
  expect(value(c, "inputTokens")?.value).toBe(10);
  c.end("turn");
  c.start("next");
  c.submit("next", "next-request");
  c.observe(c.lease, message());
  c.observe(c.lease, part());
  expect(c.sample("next")?.observations).toEqual([]);
  c.observe(c.lease, message("next-request", "next-assistant"));
  c.observe(c.lease, part("next-step", undefined, 0.1, "next-assistant"));
  expect(c.sample("next")?.observations.find((o) => o.field === "inputTokens")?.value).toBe(10);
  expect(c.sample("next")?.unknownCoverage).toBe(true);
});

it("autonomous/compaction without dispatch remain unknown and session cost is not accounting", () => {
  const c = new OpenCodeNativeAccounting("native");
  c.start("turn");
  c.observe(c.lease, message());
  c.observe(c.lease, part());
  c.observe(c.lease, {
    type: "session.updated",
    properties: { info: { id: "native", cost: 999 } },
  });
  expect(c.sample("turn")).toMatchObject({ observations: [], unknownCoverage: true });
  c.close();
  expect(c.sample("turn")).toBeUndefined();
});

it("production sequence transition fails closed at the safe numeric boundary without private state injection", () => {
  expect(transitionOpenCodeSequence(0)).toBe(1);
  expect(transitionOpenCodeSequence(Number.MAX_SAFE_INTEGER - 1)).toBe(Number.MAX_SAFE_INTEGER);
  expect(transitionOpenCodeSequence(Number.MAX_SAFE_INTEGER)).toBeUndefined();
  expect(transitionOpenCodeSequence(NaN)).toBeUndefined();
  const { c, lease } = setup();
  c.observe(lease, part());
  expect(value(c, "inputTokens")?.sequence).toBe(1);
});

it("bounded pending, steps, parents and submissions fail closed without blocking invocation", () => {
  const { c, lease } = setup();
  for (let i = 0; i <= OPENCODE_ACCOUNTING_LIMITS.steps; i++) c.observe(lease, part(`step-${i}`));
  expect(value(c, "inputTokens")?.value).toBe(OPENCODE_ACCOUNTING_LIMITS.steps * 10);
  expect(c.sample("turn")?.unknownCoverage).toBe(true);
  c.start("next");
  for (let i = 0; i <= OPENCODE_ACCOUNTING_LIMITS.pending; i++)
    c.observe(c.lease, part(`p-${i}`, undefined, 0.1, `a-${i}`));
  expect(c.pendingMessageIds().length).toBeLessThanOrEqual(OPENCODE_ACCOUNTING_LIMITS.fetches);
  for (let i = 0; i <= OPENCODE_ACCOUNTING_LIMITS.requests; i++) c.submit("next", `r-${i}`);
  for (let i = 0; i <= OPENCODE_ACCOUNTING_LIMITS.parents; i++)
    c.observe(c.lease, message(`r-${i}`, `a-${i}`));
  NativeUsageSampleSchema.parse(c.sample("next"));
});

it("TTL expiry and excessive identities/numeric sums preserve unknown, not complete zeros", () => {
  let now = 1;
  const { c, lease } = setup(() => now);
  c.observe(lease, part());
  now += OPENCODE_ACCOUNTING_LIMITS.ttlMs + 1;
  expect(c.sample("turn")).toMatchObject({ observations: [], unknownCoverage: true });
  c.start("turn");
  c.submit("turn", "request");
  c.observe(c.lease, message());
  c.observe(c.lease, part("a", { input: Number.MAX_VALUE }, null));
  c.observe(c.lease, part("b", { input: Number.MAX_VALUE }, null));
  expect(value(c, "inputTokens")).toBeUndefined();
  c.observe(c.lease, part("x".repeat(513)));
  NativeUsageSampleSchema.parse(c.sample("turn"));
});

it("delayed parent fetch is fenced by the actual turn allocation, even with reused logical IDs", async () => {
  const c = new OpenCodeNativeAccounting("native");
  c.start("turn");
  c.submit("turn", "request");
  let resolve!: (value: unknown) => void;
  const pending = c.collect(
    c.lease,
    part(),
    () =>
      new Promise((yes) => {
        resolve = yes;
      }),
  );
  c.start("turn");
  c.submit("turn", "request");
  resolve({ info: message().properties.info, parts: [part().properties.part] });
  await pending;
  expect(c.sample("turn")?.observations).toEqual([]);
});

it("collect rechecks acquisition after await and bounds hanging reads without blocking native dispatch", async () => {
  const { c } = setup();
  let resolve!: (value: unknown) => void;
  const pending = c.collect(
    c.lease,
    part("pending", undefined, 0.1, "missing"),
    () =>
      new Promise((yes) => {
        resolve = yes;
      }),
  );
  c.reconnect();
  resolve({
    info: message("request", "missing").properties.info,
    parts: [part("pending", undefined, 0.1, "missing").properties.part],
  });
  await pending;
  expect(c.sample("turn")?.observations).toEqual([]);
  let signal!: AbortSignal;
  await c.collect(c.lease, part("hang", undefined, 0.1, "hanging"), (_id, nativeSignal) => {
    signal = nativeSignal;
    return new Promise(() => {});
  });
  expect(signal.aborted).toBe(true);
  c.observe(c.lease, message("request", "hanging"));
  expect(value(c, "inputTokens")?.value).toBe(10);
});

it("only actual context-only notifications skip accounting; incomplete native steps stay unknown", () => {
  const { c } = setup();
  const context: AgentStreamEvent = {
    type: "usage_updated",
    provider: "opencode",
    usage: { contextWindowMaxTokens: 10000 },
  };
  c.annotate(context, "turn", message());
  expect(context.accountingUsageKind).toBe("context-only");
  expect(context.accountingSample).toBeUndefined();
  const incomplete: AgentStreamEvent = {
    type: "usage_updated",
    provider: "opencode",
    usage: { contextWindowMaxTokens: 10000 },
  };
  c.annotate(incomplete, "turn", part("incomplete", null, null));
  expect(incomplete.accountingUsageKind).toBeUndefined();
  expect(incomplete.accountingSample).toMatchObject({ observations: [], unknownCoverage: true });
});
