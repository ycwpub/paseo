import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as flush } from "node:timers/promises";
import pino from "pino";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import type { AgentSession, AgentStreamEvent } from "../agent/agent-sdk-types.js";
import type { ManagedAgent, AgentManagerEvent } from "../agent/agent-manager.js";
import { PiRpcAgentClient } from "../agent/providers/pi/agent.js";
import { FakePi } from "../agent/providers/pi/test-utils/fake-pi.js";
import { OmpAgentClient } from "../agent/providers/omp/agent.js";
import { FakeOmp } from "../agent/providers/omp/test-utils/fake-omp.js";
import { ClaudeAgentClient } from "../agent/providers/claude/agent.js";
import { serializeAgentStreamEvent } from "../messages.js";
import { InvocationLedger } from "./invocation-ledger.js";
import { createAgentInvocationAccounting } from "./agent-invocation-accounting.js";
import type { NativeUsageSample } from "./native-usage-sample.js";

const logger = pino({ level: "silent" });
type Terminal = Extract<
  AgentStreamEvent,
  { type: "turn_completed" | "turn_failed" | "turn_canceled" }
>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function observe(session: AgentSession) {
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  onTestFinished(() => session.close());
  return {
    events,
    async terminal(turnId: string): Promise<Terminal> {
      await vi.waitFor(() =>
        expect(
          events.some(
            (event) =>
              event.type.startsWith("turn_") &&
              event.type !== "turn_started" &&
              event.turnId === turnId,
          ),
        ).toBe(true),
      );
      return events.find(
        (event) =>
          event.type !== "turn_started" &&
          event.type.startsWith("turn_") &&
          event.turnId === turnId,
      ) as Terminal;
    },
  };
}

async function ledger() {
  const home = await mkdtemp(join(tmpdir(), "paseo-u2a2-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  return new InvocationLedger(home);
}

async function record(usage: InvocationLedger, id: string, sample: NativeUsageSample) {
  await usage.begin({ invocationId: id, agentId: "agent", provider: "custom" });
  await usage.update(id, { turnId: sample.turnId, sessionId: sample.nativeSessionId });
  await usage.recordSample(id, sample);
  return (await usage.snapshot()).rows.find((row) => row.invocationId === id)!;
}

function stats(input: number, cost = input / 100) {
  return {
    tokens: { input, output: input / 2, cacheRead: input / 5, cacheWrite: input / 10 },
    cost,
    contextUsage: { tokens: 9000, contextWindow: 200000 },
  };
}

for (const provider of ["pi", "omp"] as const) {
  describe(`${provider} native accounting boundary`, () => {
    async function setup(onPollScheduled?: () => void) {
      let poll: (() => void) | undefined;
      const scheduler = {
        schedulePoll(callback: () => void) {
          poll = callback;
          onPollScheduled?.();
          return () => {
            if (poll === callback) poll = undefined;
          };
        },
      };
      const runtime = provider === "pi" ? new FakePi() : new FakeOmp();
      const client =
        provider === "pi"
          ? new PiRpcAgentClient({
              logger,
              runtime: runtime as FakePi,
              usagePollScheduler: scheduler,
            })
          : new OmpAgentClient({
              logger,
              runtime: runtime as FakeOmp,
              usagePollScheduler: scheduler,
            });
      const session = await client.createSession({ provider, cwd: "/tmp/paseo-u2a2" });
      const native = runtime.latestSession();
      const seen = observe(session);
      async function finish() {
        native.emit({ type: "turn_start" });
        native.finishTurn();
        await flush();
      }
      return {
        session,
        native,
        seen,
        finish,
        poll() {
          const callback = poll;
          poll = undefined;
          callback?.();
        },
      };
    }

    async function canceledGap() {
      const fixture = await setup();
      const { session, native, seen, finish } = fixture;
      const usage = await ledger();
      native.stats = stats(100);
      const a = await session.startTurn("A");
      await flush();
      native.stats = stats(150);
      await finish();
      const finalA = await seen.terminal(a.turnId);
      expect((await record(usage, "a", finalA.accountingSample!)).usage?.inputTokens).toBe(50);
      const c = await session.startTurn("C");
      await flush();
      native.stats = stats(180);
      const beforeCancel = seen.events.length;
      await session.interrupt();
      expect((await seen.terminal(c.turnId)).accountingSample).toBeUndefined();
      expect(seen.events.slice(beforeCancel).some((event) => event.type === "usage_updated")).toBe(
        false,
      );
      return { ...fixture, usage, finalA };
    }

    test.each(["throws", "malformed", "empty", "invalid fields"] as const)(
      "unbaselined canceled gap %s baseline delivers prompt but first final cannot reuse A's cursor",
      async (failure) => {
        const { session, native, seen, finish, usage, finalA } = await canceledGap();
        native.getSessionStats = async () => {
          if (failure === "throws") throw new Error("B baseline unavailable");
          if (failure === "malformed") return null as unknown as ReturnType<typeof stats>;
          if (failure === "empty") return {};
          return {
            tokens: { input: NaN, output: -1, cacheRead: Infinity, cacheWrite: NaN },
            cost: -1,
          };
        };
        const b = await session.startTurn("B");
        await flush();
        expect(native.prompts.map((prompt) => prompt.message)).toEqual(["A", "C", "B"]);
        native.getSessionStats = async () => stats(200);
        await finish();
        const final = await seen.terminal(b.turnId);
        const row = await record(usage, "b", final.accountingSample!);
        expect(row.usage).toBeUndefined();
        expect(row.nativeAccounting?.estimatedCostUsd).toBeUndefined();
        expect(row.nativeAccounting?.unknownCoverage).toBe(true);
        expect(row.nativeAccounting?.observations).toHaveLength(5);
        for (const entry of row.nativeAccounting!.observations) {
          expect(entry.prefixUnknown).toBe(true);
          expect(entry.observed).toBe(false);
        }
        expect(final.accountingSample?.observations[0]).toMatchObject({
          source: `${provider}.getSessionStats`,
          scopeId: finalA.accountingSample!.observations[0]!.scopeId,
          generation: finalA.accountingSample!.observations[0]!.generation,
          value: 200,
          coverage: "unknown",
        });
      },
    );

    test.each([
      ["first and final", 180],
      ["final only", 180],
      ["read failure between samples", 180],
      ["terminal only physical scenario", 190],
    ] as const)(
      "unbaselined canceled gap %s consumption counts only recovery %i to 200 and retains unknown prefix",
      async (consumption, firstInput) => {
        const { session, native, seen, finish, poll, usage } = await canceledGap();
        native.getSessionStats = async () => {
          throw new Error("B baseline unavailable");
        };
        const b = await session.startTurn("B");
        await flush();
        native.getSessionStats = async () => stats(firstInput);
        poll();
        await flush();
        const first = seen.events.find(
          (event) => event.type === "usage_updated" && event.accountingSample?.turnId === b.turnId,
        ) as Extract<AgentStreamEvent, { type: "usage_updated" }>;
        expect(
          first.accountingSample?.observations.every((entry) => entry.coverage === "unknown"),
        ).toBe(true);
        if (consumption === "first and final") {
          const row = await record(usage, "b", first.accountingSample!);
          expect(row.usage).toBeUndefined();
          expect(row.nativeAccounting?.estimatedCostUsd).toBeUndefined();
        }
        if (consumption === "read failure between samples") {
          native.getSessionStats = async () => {
            throw new Error("poll unavailable");
          };
          poll();
          await flush();
        }
        native.getSessionStats = async () => stats(200);
        await finish();
        const final = await seen.terminal(b.turnId);
        if (consumption === "first and final")
          await usage.recordSample("b", final.accountingSample!);
        else await record(usage, "b", final.accountingSample!);
        await usage.recordSample("b", final.accountingSample!);
        const row = (await usage.snapshot()).rows.find((entry) => entry.invocationId === "b")!;
        const increment = 200 - firstInput;
        expect(row.usage).toEqual({
          inputTokens: increment,
          outputTokens: increment / 2,
          cachedInputTokens: increment / 5,
          cachedWriteTokens: increment / 10,
        });
        expect(row.nativeAccounting?.estimatedCostUsd).toBe(increment / 100);
        expect(row.nativeAccounting?.totalCostUsdExact).toBeUndefined();
        expect(row.nativeAccounting?.unknownCoverage).toBe(true);
        expect(row.nativeAccounting?.observations.every((entry) => entry.prefixUnknown)).toBe(true);
      },
    );

    test.each(["input", "output", "cacheRead", "cacheWrite", "cost"] as const)(
      "unbaselined canceled gap partial baseline preserves other fields and recovers missing %s independently",
      async (missing) => {
        const { session, native, seen, finish, poll, usage } = await canceledGap();
        const baseline: {
          tokens: Partial<ReturnType<typeof stats>["tokens"]>;
          cost?: number;
        } = stats(180);
        if (missing === "cost") delete baseline.cost;
        else delete baseline.tokens[missing];
        native.getSessionStats = async () => baseline;
        const b = await session.startTurn("B");
        await flush();
        native.getSessionStats = async () => stats(200);
        poll();
        await flush();
        const first = seen.events.find(
          (event) => event.type === "usage_updated" && event.accountingSample?.turnId === b.turnId,
        ) as Extract<AgentStreamEvent, { type: "usage_updated" }>;
        const field = {
          input: "inputTokens",
          output: "outputTokens",
          cacheRead: "cachedInputTokens",
          cacheWrite: "cachedWriteTokens",
          cost: "totalCostUsd",
        }[missing];
        expect(
          first.accountingSample?.observations.find((entry) => entry.field === field),
        ).toMatchObject({ coverage: "unknown" });
        native.getSessionStats = async () => stats(220);
        await finish();
        const final = await seen.terminal(b.turnId);
        const row = await record(usage, "b", final.accountingSample!);
        expect(row.usage).toEqual({
          inputTokens: missing === "input" ? 20 : 40,
          outputTokens: missing === "output" ? 10 : 20,
          cachedInputTokens: missing === "cacheRead" ? 4 : 8,
          cachedWriteTokens: missing === "cacheWrite" ? 2 : 4,
        });
        expect(row.nativeAccounting?.estimatedCostUsd).toBe(missing === "cost" ? 0.2 : 0.4);
        expect(row.nativeAccounting?.unknownCoverage).toBe(true);
        for (const entry of row.nativeAccounting!.observations) {
          expect(entry.prefixUnknown).toBe(entry.field === field);
        }
      },
    );

    test("unbaselined canceled gap a field absent from the first poll establishes its own later recovery boundary", async () => {
      const { session, native, seen, finish, poll, usage } = await canceledGap();
      native.getSessionStats = async () => ({ tokens: stats(180).tokens });
      const b = await session.startTurn("B");
      await flush();
      native.getSessionStats = async () => ({ tokens: stats(185).tokens });
      poll();
      await flush();
      native.getSessionStats = async () => stats(190);
      poll();
      await flush();
      native.getSessionStats = async () => stats(200);
      await finish();
      const row = await record(usage, "b", (await seen.terminal(b.turnId)).accountingSample!);
      expect(row.usage?.inputTokens).toBe(20);
      expect(row.usage?.totalCostUsd).toBeUndefined();
      expect(row.nativeAccounting?.estimatedCostUsd).toBe(0.1);
      expect(
        row.nativeAccounting?.observations.find((entry) => entry.field === "totalCostUsd"),
      ).toMatchObject({ prefixUnknown: true, observed: true });
    });

    test("unbaselined canceled gap UI-suppressed cache-write reading still supports terminal-only recovery", async () => {
      const { session, native, seen, finish, poll } = await setup();
      const usage = await ledger();
      native.stats = stats(100);
      const a = await session.startTurn("A");
      await flush();
      native.stats = stats(150);
      await finish();
      await record(usage, "a", (await seen.terminal(a.turnId)).accountingSample!);
      const c = await session.startTurn("C");
      await flush();
      native.stats = { ...stats(150), tokens: { ...stats(150).tokens, cacheWrite: 18 } };
      await session.interrupt();
      expect((await seen.terminal(c.turnId)).accountingSample).toBeUndefined();
      native.getSessionStats = async () => ({
        ...stats(150),
        tokens: { input: 150, output: 75, cacheRead: 30 },
      });
      const b = await session.startTurn("B");
      await flush();
      const count = seen.events.filter((event) => event.type === "usage_updated").length;
      native.getSessionStats = async () => ({
        ...stats(150),
        tokens: { ...stats(150).tokens, cacheWrite: 18 },
      });
      poll();
      await flush();
      expect(seen.events.filter((event) => event.type === "usage_updated")).toHaveLength(count);
      native.getSessionStats = async () => ({
        ...stats(150),
        tokens: { ...stats(150).tokens, cacheWrite: 20 },
      });
      await finish();
      expect(seen.events.filter((event) => event.type === "usage_updated")).toHaveLength(count);
      const row = await record(usage, "b", (await seen.terminal(b.turnId)).accountingSample!);
      expect(row.usage?.cachedWriteTokens).toBe(2);
      expect(
        row.nativeAccounting?.observations.find((entry) => entry.field === "cachedWriteTokens"),
      ).toMatchObject({ prefixUnknown: true, observed: true });
    });

    test("unbaselined canceled gap late hung baseline cannot replace the first recovery reading", async () => {
      const { session, native, seen, finish, poll, usage } = await canceledGap();
      const late = deferred<ReturnType<typeof stats>>();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => vi.useRealTimers());
      native.getSessionStats = () => late.promise;
      const b = await session.startTurn("B");
      await vi.advanceTimersByTimeAsync(1501);
      expect(native.prompts).toHaveLength(3);
      vi.useRealTimers();
      native.getSessionStats = async () => stats(180);
      poll();
      await flush();
      late.resolve(stats(100));
      await flush();
      native.getSessionStats = async () => stats(200);
      await finish();
      const final = await seen.terminal(b.turnId);
      const row = await record(usage, "b", final.accountingSample!);
      expect(row.usage?.inputTokens).toBe(20);
      expect(row.nativeAccounting?.estimatedCostUsd).toBe(0.2);
      expect(row.nativeAccounting?.observations.every((entry) => entry.prefixUnknown)).toBe(true);
      native.getSessionStats = async () => stats(240);
      const next = await session.startTurn("next");
      await flush();
      native.getSessionStats = async () => stats(250);
      await finish();
      expect(
        (await record(usage, "next", (await seen.terminal(next.turnId)).accountingSample!)).usage
          ?.inputTokens,
      ).toBe(10);
    });

    test("unbaselined canceled gap poll invalidated by finalization cannot establish a recovery boundary", async () => {
      const { session, native, seen, finish, poll, usage } = await canceledGap();
      native.getSessionStats = async () => {
        throw new Error("B baseline unavailable");
      };
      const b = await session.startTurn("B");
      await flush();
      const stale = deferred<ReturnType<typeof stats>>();
      native.getSessionStats = () => stale.promise;
      poll();
      await flush();
      const finalReading = deferred<ReturnType<typeof stats>>();
      native.getSessionStats = () => finalReading.promise;
      await finish();
      stale.resolve(stats(180));
      await flush();
      finalReading.resolve(stats(200));
      const final = await seen.terminal(b.turnId);
      const row = await record(usage, "b", final.accountingSample!);
      expect(row.usage).toBeUndefined();
      expect(row.nativeAccounting?.estimatedCostUsd).toBeUndefined();
      expect(row.nativeAccounting?.observations.every((entry) => entry.prefixUnknown)).toBe(true);
    });
    test("awaits native baseline before prompt and attaches final even when UI is unchanged", async () => {
      const { session, native, seen, finish } = await setup();
      const baseline = deferred<ReturnType<typeof stats>>();
      native.getSessionStats = () => baseline.promise;
      const first = await session.startTurn("first");
      await flush();
      expect(native.prompts).toHaveLength(0);
      baseline.resolve(stats(100));
      await flush();
      expect(native.prompts).toHaveLength(1);
      native.getSessionStats = async () => stats(150);
      await finish();
      const terminal = await seen.terminal(first.turnId);
      expect(terminal.accountingSample).toMatchObject({
        turnId: first.turnId,
        nativeSessionId: native.state.sessionId,
        observations: expect.arrayContaining([
          expect.objectContaining({
            field: "inputTokens",
            value: 150,
            baseline: { value: 100, sequence: 1 },
          }),
          expect.objectContaining({
            field: "cachedWriteTokens",
            value: 15,
            baseline: { value: 10, sequence: 1 },
          }),
        ]),
      });
      const second = await session.startTurn("second");
      await flush();
      await finish();
      const final = await seen.terminal(second.turnId);
      expect(final.accountingSample?.turnId).toBe(second.turnId);
      expect(final.accountingSample?.observations.length).toBe(5);
      expect(seen.events.filter((event) => event.type === "usage_updated")).toHaveLength(1);
      const usage = await ledger();
      const a = await record(usage, "a", terminal.accountingSample!);
      const b = await record(usage, "b", final.accountingSample!);
      expect(a.usage).toMatchObject({ inputTokens: 50, cachedWriteTokens: 5 });
      expect(b.usage?.inputTokens).toBe(0);
      expect(a.usage?.totalCostUsd).toBeUndefined();
      expect(a.nativeAccounting?.estimatedCostUsd).toBe(0.5);
      expect(final.accountingSample!.observations[4]?.pricing).toEqual({
        kind: "provider-estimate",
        pricingSource: "unknown",
        currency: "USD",
      });
    });

    test.each(["interrupt", "close"] as const)(
      "does not send prompt after %s during baseline await",
      async (action) => {
        const { session, native } = await setup();
        const baseline = deferred<ReturnType<typeof stats>>();
        native.getSessionStats = () => baseline.promise;
        await session.startTurn("never send");
        await flush();
        await session[action]();
        baseline.resolve(stats(100));
        await flush();
        expect(native.prompts).toHaveLength(0);
      },
    );

    test("cancellation intent blocks pending delivery before the abort acknowledgment", async () => {
      const { session, native, seen, finish } = await setup();
      const baseline = deferred<ReturnType<typeof stats>>();
      const abort = deferred<void>();
      native.getSessionStats = () => baseline.promise;
      native.abort = () => abort.promise;
      const turn = await session.startTurn("never deliver canceled prompt");
      await flush();
      const interruption = session.interrupt();
      try {
        baseline.resolve(stats(100));
        await flush();
        expect(native.prompts).toHaveLength(0);
        expect(seen.events.some((event) => event.type === "turn_canceled")).toBe(false);
        await expect(session.startTurn("abort still pending")).rejects.toThrow("already active");
      } finally {
        abort.resolve();
        await interruption;
      }
      expect((await seen.terminal(turn.turnId)).type).toBe("turn_canceled");
      native.getSessionStats = async () => stats(100);
      const next = await session.startTurn("next prompt");
      await flush();
      expect(native.prompts).toHaveLength(1);
      native.getSessionStats = async () => stats(140);
      await finish();
      const final = await seen.terminal(next.turnId);
      expect(
        (await record(await ledger(), "next", final.accountingSample!)).usage?.inputTokens,
      ).toBe(40);
    });

    test("cancellation after baseline acquisition still invalidates the pending delivery token", async () => {
      let cancel: (() => void) | undefined;
      const { session, native, seen } = await setup(() => cancel?.());
      const abort = deferred<void>();
      native.abort = () => abort.promise;
      let interruption: Promise<void> | undefined;
      cancel = () => {
        cancel = undefined;
        interruption = session.interrupt();
      };
      const turn = await session.startTurn("never deliver");
      try {
        await flush();
        expect(interruption).toBeDefined();
        expect(native.prompts).toHaveLength(0);
      } finally {
        abort.resolve();
        await interruption;
      }
      expect((await seen.terminal(turn.turnId)).type).toBe("turn_canceled");
    });

    test("baseline failure does not block prompt and restored prefix stays unknown", async () => {
      const { session, native, seen, finish } = await setup();
      native.getSessionStats = async () => {
        throw new Error("stats unavailable");
      };
      const turn = await session.startTurn("restored");
      await flush();
      expect(native.prompts).toHaveLength(1);
      native.getSessionStats = async () => stats(120);
      await finish();
      const final = await seen.terminal(turn.turnId);
      const row = await record(await ledger(), "restored", final.accountingSample!);
      expect(row.usage?.inputTokens).toBeUndefined();
      expect(row.nativeAccounting?.unknownCoverage).toBe(true);
      expect(final.accountingSample!.observations[0]?.baseline).toBeUndefined();
    });

    test("missing native fields are absent, context is not consumption", async () => {
      const { session, native, seen, finish } = await setup();
      native.stats = { tokens: { input: 100 } };
      const turn = await session.startTurn("partial");
      await flush();
      native.stats = { tokens: { input: 150 }, contextUsage: { tokens: 99000 } };
      await finish();
      const final = await seen.terminal(turn.turnId);
      expect(final.accountingSample?.observations.map((entry) => entry.field)).toEqual([
        "inputTokens",
      ]);
      const row = await record(await ledger(), "partial", final.accountingSample!);
      expect(row.usage?.inputTokens).toBe(50);
      expect(row.usage?.outputTokens).toBeUndefined();
      expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    });

    test("failure final is actual stats, cancellation has no fabricated final", async () => {
      const { session, native, seen, finish } = await setup();
      native.stats = stats(100);
      const turn = await session.startTurn("fails");
      await flush();
      native.stats = stats(140);
      native.emit({ type: "turn_start" });
      native.finishTurn({
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "failed",
      });
      const final = await seen.terminal(turn.turnId);
      expect(final.type).toBe("turn_failed");
      expect(final.accountingSample?.observations[0]?.value).toBe(140);
      const next = await session.startTurn("canceled");
      await flush();
      await session.interrupt();
      const canceled = await seen.terminal(next.turnId);
      expect(
        canceled.accountingSample?.observations.every((entry) => entry.coverage === "unknown") ??
          true,
      ).toBe(true);
      expect(canceled.accountingSample?.turnId ?? next.turnId).toBe(next.turnId);
      void finish;
    });

    test("final read failure never reuses previous turn and duplicate final is idempotent", async () => {
      const { session, native, seen, finish } = await setup();
      native.stats = stats(100);
      const first = await session.startTurn("one");
      await flush();
      native.stats = stats(150);
      await finish();
      const a = await seen.terminal(first.turnId);
      const usage = await ledger();
      await record(usage, "a", a.accountingSample!);
      await usage.recordSample("a", a.accountingSample!);
      expect((await usage.snapshot()).rows[0]?.usage?.inputTokens).toBe(50);
      const second = await session.startTurn("two");
      await flush();
      native.getSessionStats = async () => {
        throw new Error("final missing");
      };
      await finish();
      const b = await seen.terminal(second.turnId);
      expect(b.accountingSample).toBeUndefined();
    });

    test("restored unknown prefix records only later poll increments and rejects stale poll after final", async () => {
      const { session, native, seen, finish, poll } = await setup();
      native.getSessionStats = async () => {
        throw new Error("baseline unavailable");
      };
      const turn = await session.startTurn("restored");
      await flush();
      native.getSessionStats = async () => stats(100);
      poll();
      await flush();
      const first = seen.events.find((event) => event.type === "usage_updated");
      expect(first?.type === "usage_updated" && first.accountingSample).toBeTruthy();
      const usage = await ledger();
      await record(
        usage,
        "restored",
        (first as Extract<AgentStreamEvent, { type: "usage_updated" }>).accountingSample!,
      );
      const old = deferred<ReturnType<typeof stats>>();
      native.getSessionStats = () => old.promise;
      poll();
      await flush();
      native.getSessionStats = async () => stats(120);
      await finish();
      const final = await seen.terminal(turn.turnId);
      await usage.recordSample("restored", final.accountingSample!);
      old.resolve(stats(500));
      await flush();
      expect(seen.events.filter((event) => event.type === "usage_updated")).toHaveLength(2);
      const row = (await usage.snapshot()).rows[0]!;
      expect(row.usage?.inputTokens).toBe(20);
      expect(row.nativeAccounting?.unknownCoverage).toBe(true);
      const input = final.accountingSample?.observations.filter(
        (entry) => entry.field === "inputTokens",
      );
      expect(input?.[0]).toMatchObject({ value: 100, coverage: "unknown" });
      expect(input?.at(-1)).toMatchObject({
        value: 120,
        baseline: { value: 100, sequence: input?.[0]?.sequence },
      });
    });

    test("late old baseline cannot contaminate a new turn or deliver an old prompt", async () => {
      const { session, native, seen, finish } = await setup();
      const old = deferred<ReturnType<typeof stats>>();
      native.getSessionStats = () => old.promise;
      await session.startTurn("old");
      await flush();
      await session.interrupt();
      native.getSessionStats = async () => stats(100);
      const next = await session.startTurn("next");
      await flush();
      old.resolve(stats(900));
      await flush();
      native.stats = stats(140);
      native.getSessionStats = async () => native.stats as ReturnType<typeof stats>;
      await finish();
      const final = await seen.terminal(next.turnId);
      expect(native.prompts).toHaveLength(1);
      expect(
        (await record(await ledger(), "next", final.accountingSample!)).usage?.inputTokens,
      ).toBe(40);
    });

    test("hung baseline is bounded and a late resolution never becomes a trusted baseline", async () => {
      const { session, native, seen, finish } = await setup();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => vi.useRealTimers());
      const late = deferred<ReturnType<typeof stats>>();
      native.getSessionStats = () => late.promise;
      const turn = await session.startTurn("continue despite stats");
      await vi.advanceTimersByTimeAsync(1501);
      expect(native.prompts).toHaveLength(1);
      late.resolve(stats(100));
      await flush();
      vi.useRealTimers();
      native.getSessionStats = async () => stats(140);
      await finish();
      const final = await seen.terminal(turn.turnId);
      expect(final.accountingSample?.observations[0]?.baseline).toBeUndefined();
    });

    test("close while final stats await suppresses late UI and terminal delivery", async () => {
      const { session, native, seen, finish } = await setup();
      native.stats = stats(100);
      await session.startTurn("closing");
      await flush();
      const late = deferred<ReturnType<typeof stats>>();
      native.getSessionStats = () => late.promise;
      await finish();
      await session.close();
      const count = seen.events.length;
      late.resolve(stats(140));
      await flush();
      expect(seen.events).toHaveLength(count);
    });
  });
}

interface QueryFixture {
  prompts: unknown[];
  emit(message: Record<string, unknown>): void;
  end(): void;
}

async function claude() {
  const queries: QueryFixture[] = [];
  const queryFactory = vi.fn(({ prompt }: { prompt: AsyncIterable<unknown> }) => {
    const messages: Record<string, unknown>[] = [];
    const waiters: Array<(value: IteratorResult<Record<string, unknown>>) => void> = [];
    let ended = false;
    const query = {
      prompts: [] as unknown[],
      emit(message: Record<string, unknown>) {
        const waiter = waiters.shift();
        if (waiter) waiter({ done: false, value: message });
        else messages.push(message);
      },
      end() {
        ended = true;
        for (const waiter of waiters.splice(0)) waiter({ done: true, value: undefined });
      },
      async next() {
        const message = messages.shift();
        if (message) return { done: false, value: message };
        if (ended) return { done: true, value: undefined };
        return new Promise<IteratorResult<Record<string, unknown>>>((resolve) =>
          waiters.push(resolve),
        );
      },
      [Symbol.asyncIterator]() {
        return this;
      },
      close() {
        this.end();
      },
      async return() {
        this.end();
        return { done: true, value: undefined };
      },
      interrupt: vi.fn(async () => {}),
      supportedModels: async () => [],
      supportedCommands: async () => [],
      setPermissionMode: async () => {},
      setModel: async () => {},
      applyFlagSettings: async () => {},
    };
    queries.push(query);
    void (async () => {
      for await (const value of prompt) query.prompts.push(value);
    })();
    return query;
  });
  const client = new ClaudeAgentClient({
    logger,
    queryFactory,
    resolveBinary: async () => "/test/claude",
  });
  const session = await client.createSession({
    provider: "claude",
    cwd: "/tmp/paseo-u2a2",
    model: "opus",
  });
  const seen = observe(session);
  return { session, seen, queries, queryFactory };
}

function result(input: number, basis: "list" | "unknown" | "managed" | undefined = "list") {
  return {
    type: "result",
    subtype: "success",
    session_id: "native-claude",
    uuid: `result-${input}`,
    result: "",
    total_cost_usd: input / 100,
    usage: {
      input_tokens: 10,
      output_tokens: 4,
      cache_read_input_tokens: 3,
      cache_creation_input_tokens: 2,
    },
    modelUsage: {
      opus: {
        inputTokens: input,
        outputTokens: input / 2,
        cacheReadInputTokens: input / 5,
        cacheCreationInputTokens: input / 10,
        costUSD: input / 100,
        costBasis: basis,
      },
    },
  };
}

describe("claude native accounting boundary", () => {
  test("a result suppressed after event construction never advances emitted accounting history", async () => {
    const { session, seen, queries } = await claude();
    const usage = await ledger();
    const first = await session.startTurn("first");
    await flush();
    queries[0]!.emit(result(20, "managed"));
    await record(usage, "first", (await seen.terminal(first.turnId)).accountingSample!);
    const recovery = await session.startTurn("recovery");
    await flush();
    const pump = session as unknown as {
      pendingInterruptAbort: boolean;
      buildPumpedMessageEvents(
        message: SDKMessage,
        messageId: string | null,
        turnId: string | null,
      ): Promise<AgentStreamEvent[]>;
    };
    const build = pump.buildPumpedMessageEvents.bind(pump);
    const built = deferred<void>();
    const release = deferred<void>();
    const spy = vi
      .spyOn(pump, "buildPumpedMessageEvents")
      .mockImplementationOnce(async (...args) => {
        const events = await build(...args);
        built.resolve();
        await release.promise;
        return events;
      });
    onTestFinished(() => spy.mockRestore());
    queries[0]!.emit(result(40, "managed"));
    await built.promise;
    // Reproduce interrupt intent arriving across the pump's asynchronous construction boundary.
    pump.pendingInterruptAbort = true;
    release.resolve();
    await flush();
    await flush();
    expect(
      seen.events.some(
        (event) => event.type === "turn_completed" && event.turnId === recovery.turnId,
      ),
    ).toBe(false);
    queries[0]!.emit(result(60, "managed"));
    const row = await record(
      usage,
      "recovery",
      (await seen.terminal(recovery.turnId)).accountingSample!,
    );
    expect(row.usage?.inputTokens).toBeUndefined();
    expect(row.usage?.totalCostUsd).toBeUndefined();
    expect(row.nativeAccounting).toMatchObject({ unknownCoverage: true, estimatedCostUsd: 0.4 });
    const next = await session.startTurn("next");
    await flush();
    queries[0]!.emit(result(80, "managed"));
    expect(
      (await record(usage, "next", (await seen.terminal(next.turnId)).accountingSample!)).usage,
    ).toMatchObject({
      inputTokens: 20,
      totalCostUsd: 0.2,
    });
  });

  test("truncated model fields recover on the same cursor after reordered reports", async () => {
    const { session, seen, queries } = await claude();
    const usage = await ledger();
    const samples: NativeUsageSample[] = [];
    for (const input of [20, 40, 60, 80]) {
      const turn = await session.startTurn("bounded model report");
      await flush();
      const message = result(input, "managed");
      const order =
        input >= 60
          ? [13, ...Array.from({ length: 13 }, (_, i) => i)]
          : Array.from({ length: 14 }, (_, i) => i);
      queries[0]!.emit({
        ...message,
        modelUsage: Object.fromEntries(
          order.map((index) => [`model-${index}`, message.modelUsage.opus]),
        ),
      });
      const final = await seen.terminal(turn.turnId);
      const sample = final.accountingSample!;
      samples.push(sample);
      expect(sample.observations).toHaveLength(64);
      const row = await record(usage, `${input}`, sample);
      const observation = row.nativeAccounting!.observations.find(
        (entry) => entry.model === "model-13" && entry.field === "inputTokens",
      );
      if (input === 60) {
        expect(sample.observations[0]).toMatchObject({ model: "model-13", coverage: "unknown" });
        expect(sample.observations[0]?.baseline).toBeUndefined();
        expect(observation?.observed).toBe(false);
        expect(row.usage).toMatchObject({ inputTokens: 240, totalCostUsd: 2.2 });
        expect(row.nativeAccounting?.estimatedCostUsd).toBeUndefined();
        expect(row.nativeAccounting?.unknownCoverage).toBe(true);
        expect(samples[0]!.observations[0]?.scopeId).toBe(sample.observations[0]?.scopeId);
      }
      if (input === 80) {
        expect(observation?.observed).toBe(true);
        expect(row.usage).toMatchObject({ inputTokens: 260, totalCostUsd: 2.4 });
      }
    }
  });

  test("an omitted previously observed helper makes main-only coverage incomplete", async () => {
    const { session, seen, queries } = await claude();
    const usage = await ledger();
    for (const input of [20, 40, 60, 80]) {
      const turn = await session.startTurn("model coverage");
      await flush();
      const message = result(input, "managed");
      queries[0]!.emit({
        ...message,
        modelUsage: {
          ...message.modelUsage,
          ...(input === 40 ? {} : { helper: message.modelUsage.opus }),
        },
      });
      const final = await seen.terminal(turn.turnId);
      const row = await record(usage, `${input}`, final.accountingSample!);
      if (input === 40) {
        expect(row.usage).toMatchObject({ inputTokens: 20, totalCostUsd: 0.2 });
        expect(row.nativeAccounting?.unknownCoverage).toBe(true);
        expect(
          final.accountingSample!.observations.every((entry) => entry.coverage !== "complete"),
        ).toBe(true);
      }
      if (input === 60) {
        expect(row.usage).toMatchObject({ inputTokens: 20, totalCostUsd: 0.2 });
        expect(row.nativeAccounting?.estimatedCostUsd).toBe(0.4);
        expect(row.nativeAccounting?.unknownCoverage).toBe(true);
      }
      if (input === 80) expect(row.usage).toMatchObject({ inputTokens: 40, totalCostUsd: 0.4 });
    }
  });

  test.each(["suppressed-result", "missing-result"] as const)(
    "an unresolved canceled query boundary stays unknown with %s",
    async (scenario) => {
      const { session, seen, queries, queryFactory } = await claude();
      const usage = await ledger();
      const first = await session.startTurn("first");
      await flush();
      queries[0]!.emit(result(20, "managed"));
      const firstSample = (await seen.terminal(first.turnId)).accountingSample!;
      await record(usage, "first", firstSample);
      const canceled = await session.startTurn("consumes 40 then cancels");
      await flush();
      await session.interrupt();
      expect((await seen.terminal(canceled.turnId)).accountingSample).toBeUndefined();
      const recovery = await session.startTurn("recovery");
      await flush();
      if (scenario === "suppressed-result") {
        queries[0]!.emit({
          ...result(40, "managed"),
          subtype: "error_during_execution",
          errors: ["Request was aborted."],
        });
        await flush();
        await flush();
        expect(
          seen.events.some(
            (event) => event.type === "turn_failed" && event.turnId === recovery.turnId,
          ),
        ).toBe(false);
        expect(
          seen.events.some(
            (event) => event.type === "turn_completed" && event.turnId === recovery.turnId,
          ),
        ).toBe(false);
      }
      queries[0]!.emit(result(60, "managed"));
      const recoverySample = (await seen.terminal(recovery.turnId)).accountingSample!;
      expect(recoverySample.observations[0]?.scopeId).toBe(firstSample.observations[0]?.scopeId);
      const recoveryRow = await record(usage, "recovery", recoverySample);
      expect(recoveryRow.usage?.inputTokens).toBeUndefined();
      expect(recoveryRow.usage?.totalCostUsd).toBeUndefined();
      expect(recoveryRow.nativeAccounting).toMatchObject({
        unknownCoverage: true,
        estimatedCostUsd: 0.4,
      });
      const next = await session.startTurn("known next delta");
      await flush();
      queries[0]!.emit(result(80, "managed"));
      const row = await record(usage, "next", (await seen.terminal(next.turnId)).accountingSample!);
      expect(row.usage).toMatchObject({ inputTokens: 20, totalCostUsd: 0.2 });
      expect(queryFactory).toHaveBeenCalledTimes(1);
    },
  );

  test("observation limit never upgrades an unknown token gap while truncating a large model report", async () => {
    const { session, seen, queries } = await claude();
    const usage = await ledger();
    for (const input of [20, 40, 60]) {
      const turn = await session.startTurn("many models");
      await flush();
      const message = result(input);
      const modelUsage = Object.fromEntries(
        Array.from({ length: 13 }, (_, index) => [
          `model-${index}`,
          {
            ...message.modelUsage.opus,
            inputTokens: input === 40 && index === 0 ? undefined : input,
          },
        ]),
      );
      queries[0]!.emit({ ...message, modelUsage });
      const final = await seen.terminal(turn.turnId);
      expect(final.accountingSample!.observations.length).toBeLessThanOrEqual(64);
      const row = await record(usage, `${input}`, final.accountingSample!);
      if (input === 60) {
        expect(final.accountingSample!.observations[0]?.coverage).toBe("unknown");
        expect(row.usage?.inputTokens).toBe(240);
      }
    }
  });

  test("a newly used helper model in the same query keeps its proven fresh-query zero", async () => {
    const { session, seen, queries } = await claude();
    const usage = await ledger();
    const a = await session.startTurn("one model");
    await flush();
    queries[0]!.emit(result(20));
    await record(usage, "a", (await seen.terminal(a.turnId)).accountingSample!);
    const b = await session.startTurn("helper added");
    await flush();
    const message = result(40);
    queries[0]!.emit({
      ...message,
      modelUsage: {
        ...message.modelUsage,
        helper: { ...message.modelUsage.opus, inputTokens: 5, costUSD: 0.05 },
      },
    });
    const row = await record(usage, "b", (await seen.terminal(b.turnId)).accountingSample!);
    expect(row.usage).toMatchObject({ inputTokens: 25, totalCostUsd: 0.25 });
  });

  test("query startup exception never fabricates accounting evidence", async () => {
    const { session, seen, queryFactory } = await claude();
    queryFactory.mockImplementationOnce(() => {
      throw new Error("startup failure");
    });
    const turn = await session.startTurn("startup");
    const final = await seen.terminal(turn.turnId);
    expect(final.type).toBe("turn_failed");
    expect(final.accountingSample).toBeUndefined();
  });

  test.each(["field", "model"] as const)(
    "reappearing %s counter never attributes missing invocation tokens to the next turn",
    async (missing) => {
      const { session, seen, queries } = await claude();
      const usage = await ledger();
      for (const input of [20, 40, 60, 80]) {
        const turn = await session.startTurn("work");
        await flush();
        const message = result(input);
        queries[0]!.emit(
          input === 40
            ? {
                ...message,
                modelUsage:
                  missing === "model"
                    ? undefined
                    : { opus: { ...message.modelUsage.opus, inputTokens: undefined } },
              }
            : message,
        );
        const final = await seen.terminal(turn.turnId);
        const row = await record(usage, `${input}`, final.accountingSample!);
        if (input === 60) {
          expect(row.usage?.inputTokens).toBeUndefined();
          expect(row.nativeAccounting?.unknownCoverage).toBe(true);
        }
        if (input === 80) expect(row.usage?.inputTokens).toBe(20);
      }
    },
  );

  test("nonempty malformed modelUsage cannot prove zero for a later unseen model", async () => {
    const { session, seen, queries } = await claude();
    const usage = await ledger();
    for (const input of [20, 40, 60]) {
      const turn = await session.startTurn("work");
      await flush();
      const message = result(input);
      queries[0]!.emit({
        ...message,
        modelUsage: {
          ...message.modelUsage,
          ...(input === 20
            ? { malformed: {} }
            : {
                helper: {
                  ...message.modelUsage.opus,
                  inputTokens: input === 40 ? 5 : 10,
                  costUSD: input === 40 ? 0.05 : 0.1,
                },
              }),
        },
      });
      const final = await seen.terminal(turn.turnId);
      const row = await record(usage, `${input}`, final.accountingSample!);
      if (input === 40) {
        expect(row.usage?.inputTokens).toBe(20);
        expect(row.nativeAccounting?.unknownCoverage).toBe(true);
      }
      if (input === 60) expect(row.usage?.inputTokens).toBe(25);
    }
  });

  test("duplicate and foreign result cannot terminalize the next foreground turn", async () => {
    const { session, seen, queries } = await claude();
    const first = await session.startTurn("one");
    await flush();
    queries[0]!.emit(result(20));
    await seen.terminal(first.turnId);
    const next = await session.startTurn("two");
    await flush();
    queries[0]!.emit(result(20));
    queries[0]!.emit({ ...result(30), user_message_uuid: "foreign-prompt" });
    await flush();
    await flush();
    expect(
      seen.events.some((event) => event.type === "turn_completed" && event.turnId === next.turnId),
    ).toBe(false);
    queries[0]!.emit(result(40));
    const final = await seen.terminal(next.turnId);
    expect(final.accountingSample?.observations[0]?.value).toBe(40);
  });

  test("missing cumulative cost cannot retroactively price its unknown interval", async () => {
    const { session, seen, queries } = await claude();
    const usage = await ledger();
    const a = await session.startTurn("cost missing");
    await flush();
    const first = result(20);
    queries[0]!.emit({
      ...first,
      modelUsage: { opus: { ...first.modelUsage.opus, costUSD: undefined } },
    });
    const finalA = await seen.terminal(a.turnId);
    await record(usage, "a", finalA.accountingSample!);
    const b = await session.startTurn("cost returns");
    await flush();
    queries[0]!.emit(result(40, "managed"));
    const finalB = await seen.terminal(b.turnId);
    expect(finalB.accountingSample?.observations.at(-1)?.baseline).toBeUndefined();
    expect(
      (await record(usage, "b", finalB.accountingSample!)).usage?.totalCostUsd,
    ).toBeUndefined();
    const c = await session.startTurn("reliable next delta");
    await flush();
    queries[0]!.emit(result(60, "managed"));
    expect(
      (await record(usage, "c", (await seen.terminal(c.turnId)).accountingSample!)).usage
        ?.totalCostUsd,
    ).toBe(0.2);
  });

  test("missing cost after a reliable counter keeps the gap estimate unpriced", async () => {
    const { session, seen, queries } = await claude();
    const usage = await ledger();
    for (const input of [20, 40, 60, 80]) {
      const turn = await session.startTurn("work");
      await flush();
      const message = result(input, "managed");
      queries[0]!.emit(
        input === 40
          ? { ...message, modelUsage: { opus: { ...message.modelUsage.opus, costUSD: undefined } } }
          : message,
      );
      const final = await seen.terminal(turn.turnId);
      const row = await record(usage, `${input}`, final.accountingSample!);
      if (input === 60) {
        expect(row.usage?.totalCostUsd).toBeUndefined();
        expect(row.nativeAccounting?.estimatedCostUsd).toBe(0.4);
      }
      if (input === 80) expect(row.usage?.totalCostUsd).toBe(0.2);
    }
  });

  test("reliable failed cumulative result records consumption and later native reset never refunds", async () => {
    const { session, seen, queries } = await claude();
    const usage = await ledger();
    const expected: Record<number, number | undefined> = { 20: 20, 5: undefined, 10: 5 };
    for (const input of [20, 5, 10]) {
      const turn = await session.startTurn("work");
      await flush();
      queries[0]!.emit({ ...result(input), subtype: "error_during_execution", errors: ["failed"] });
      const final = await seen.terminal(turn.turnId);
      expect(final.type).toBe("turn_failed");
      const row = await record(usage, `${input}`, final.accountingSample!);
      expect(row.usage?.inputTokens).toBe(expected[input]);
      if (input === 5) expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    }
    expect(
      (await usage.snapshot()).rows.reduce((sum, row) => sum + (row.usage?.inputTokens ?? 0), 0),
    ).toBe(25);
  });

  test("context UI without any reliable final still closes as unknown", async () => {
    const { session, seen, queries } = await claude();
    const home = await mkdtemp(join(tmpdir(), "paseo-u2a2-no-final-"));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    const accounting = createAgentInvocationAccounting(home, logger);
    const agent = {
      id: "agent",
      provider: "claude",
      persistence: null,
      config: {},
    } as ManagedAgent;
    accounting.attach({
      getAgent: () => agent,
      subscribe(callback: (event: AgentManagerEvent) => void) {
        return session.subscribe((event) =>
          callback({ type: "agent_stream", agentId: "agent", event }),
        );
      },
    });
    await accounting.accounting.beforeStart(agent, "no-final");
    const turn = await session.startTurn("no-final");
    await accounting.accounting.afterStart(agent, "no-final", turn.turnId);
    await flush();
    queries[0]!.emit({
      type: "stream_event",
      session_id: "native-claude",
      parent_tool_use_id: null,
      event: { type: "message_start", message: { usage: { input_tokens: 10 } } },
    });
    queries[0]!.end();
    const final = await seen.terminal(turn.turnId);
    expect(final.accountingSample).toBeUndefined();
    await accounting.stop();
    expect((await accounting.ledger.snapshot()).rows[0]?.nativeAccounting?.unknownCoverage).toBe(
      true,
    );
  });

  test("accounts per-model query cumulative differences across reused turns and helper models", async () => {
    const { session, seen, queries, queryFactory } = await claude();
    const usage = await ledger();
    const a = await session.startTurn("one");
    await flush();
    const first = result(20);
    queries[0]!.emit({
      ...first,
      modelUsage: {
        ...first.modelUsage,
        helper: { ...first.modelUsage.opus, inputTokens: 5, costUSD: 0.05 },
      },
    });
    const finalA = await seen.terminal(a.turnId);
    expect(finalA.accountingSample?.observations).toHaveLength(10);
    const b = await session.startTurn("two");
    await flush();
    const second = result(40);
    queries[0]!.emit({
      ...second,
      modelUsage: {
        ...second.modelUsage,
        helper: { ...second.modelUsage.opus, inputTokens: 8, costUSD: 0.08 },
      },
    });
    const finalB = await seen.terminal(b.turnId);
    expect(queryFactory).toHaveBeenCalledTimes(1);
    expect(finalA.accountingSample?.observations[0]?.scopeId).toBe(
      finalB.accountingSample?.observations[0]?.scopeId,
    );
    const rowA = await record(usage, "a", finalA.accountingSample!);
    const rowB = await record(usage, "b", finalB.accountingSample!);
    expect(rowA.usage).toMatchObject({ inputTokens: 25, totalCostUsd: 0.25, cachedWriteTokens: 4 });
    expect(rowB.usage).toMatchObject({ inputTokens: 23, totalCostUsd: 0.23 });
    expect(finalB.usage).toMatchObject({ inputTokens: 10, totalCostUsd: 0.4 });
  });

  test("new query after process end has independent scope and trusted zero even with same session", async () => {
    const { session, seen, queries } = await claude();
    const usage = await ledger();
    const a = await session.startTurn("first");
    await flush();
    queries[0]!.emit(result(20));
    const finalA = await seen.terminal(a.turnId);
    await record(usage, "a", finalA.accountingSample!);
    queries[0]!.end();
    await flush();
    const b = await session.startTurn("resumed");
    await flush();
    queries[1]!.emit(result(5));
    const finalB = await seen.terminal(b.turnId);
    expect(finalB.accountingSample?.observations[0]?.scopeId).not.toBe(
      finalA.accountingSample?.observations[0]?.scopeId,
    );
    expect((await record(usage, "b", finalB.accountingSample!)).usage?.inputTokens).toBe(5);
  });

  test("list then unknown then managed keeps estimates out of budget without repricing old segments", async () => {
    const { session, seen, queries } = await claude();
    const usage = await ledger();
    const rows = [];
    for (const [index, basis] of (["list", "unknown", "managed"] as const).entries()) {
      const turn = await session.startTurn(basis);
      await flush();
      queries[0]!.emit(result((index + 1) * 20, basis));
      const final = await seen.terminal(turn.turnId);
      expect(final.accountingSample?.observations.at(-1)?.pricing).toEqual({
        kind: "provider-estimate",
        pricingSource: basis,
        currency: "USD",
      });
      rows.push(await record(usage, basis, final.accountingSample!));
    }
    expect(rows[0]?.usage?.totalCostUsd).toBe(0.2);
    expect(rows[1]?.usage?.totalCostUsd).toBeUndefined();
    expect(rows[1]?.nativeAccounting?.estimatedCostUsd).toBe(0.2);
    expect(rows[2]?.usage?.totalCostUsd).toBe(0.2);
  });

  test.each(["success", "error_during_execution"])(
    "collects reliable %s result and missing modelUsage is main-loop only",
    async (subtype) => {
      const { session, seen, queries } = await claude();
      const turn = await session.startTurn("main only");
      await flush();
      queries[0]!.emit({ ...result(20), subtype, errors: ["failed"], modelUsage: undefined });
      const final = await seen.terminal(turn.turnId);
      expect(final.accountingSample?.observations.map((entry) => entry.coverage)).toEqual([
        "main-loop",
        "main-loop",
        "main-loop",
        "main-loop",
      ]);
      const row = await record(await ledger(), "main", final.accountingSample!);
      expect(row.usage).toMatchObject({ inputTokens: 10, outputTokens: 4, cachedWriteTokens: 2 });
      expect(row.usage?.totalCostUsd).toBeUndefined();
      expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    },
  );

  test("failed zero artifacts do not reset cursor or manufacture known zero", async () => {
    const { session, seen, queries } = await claude();
    const usage = await ledger();
    for (const [index, input] of [20, 0, 40, 60].entries()) {
      const turn = await session.startTurn("work");
      await flush();
      queries[0]!.emit({
        ...result(input),
        ...(input === 0
          ? {
              subtype: "error_during_execution",
              errors: ["startup"],
              num_turns: 0,
              usage: { input_tokens: 0, output_tokens: 0 },
            }
          : {}),
      });
      const final = await seen.terminal(turn.turnId);
      if (input === 0) {
        expect(final.accountingSample).toBeUndefined();
        expect((await usage.snapshot()).rows[0]?.usage?.inputTokens).toBe(20);
      } else {
        const row = await record(usage, `${index}`, final.accountingSample!);
        expect(row.usage?.inputTokens).toBe(input === 40 ? undefined : 20);
        if (input === 40) expect(row.nativeAccounting?.unknownCoverage).toBe(true);
      }
    }
  });

  test("context-only UI does not poison complete result and internal data does not serialize", async () => {
    const { session, seen, queries } = await claude();
    const home = await mkdtemp(join(tmpdir(), "paseo-u2a2-context-"));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    const accounting = createAgentInvocationAccounting(home, logger);
    const agent = {
      id: "agent",
      provider: "claude",
      persistence: null,
      config: {},
    } as ManagedAgent;
    accounting.attach({
      getAgent: () => agent,
      subscribe(callback: (event: AgentManagerEvent) => void) {
        return session.subscribe((event) =>
          callback({ type: "agent_stream", agentId: "agent", event }),
        );
      },
    });
    await accounting.accounting.beforeStart(agent, "context");
    const turn = await session.startTurn("context");
    await accounting.accounting.afterStart(agent, "context", turn.turnId);
    await flush();
    queries[0]!.emit({
      type: "stream_event",
      session_id: "native-claude",
      parent_tool_use_id: null,
      event: {
        type: "message_start",
        message: {
          usage: {
            input_tokens: 10,
            cache_creation_input_tokens: 2,
            cache_read_input_tokens: 3,
          },
        },
      },
    });
    queries[0]!.emit(result(20));
    const final = await seen.terminal(turn.turnId);
    await accounting.stop();
    const context = seen.events.find((event) => event.type === "usage_updated")!;
    expect(context).toMatchObject({
      accountingUsageKind: "context-only",
      usage: { contextWindowUsedTokens: 15 },
    });
    expect(serializeAgentStreamEvent(context)).toBeNull();
    expect(serializeAgentStreamEvent(final)).toEqual({
      type: "turn_completed",
      provider: "claude",
      turnId: turn.turnId,
      usage: final.type === "turn_completed" ? final.usage : undefined,
    });
    expect((await accounting.ledger.snapshot()).rows[0]?.nativeAccounting?.unknownCoverage).toBe(
      false,
    );
    for (const event of seen.events) {
      const serialized = serializeAgentStreamEvent(event);
      if (serialized === null) continue;
      expect(serialized).not.toHaveProperty("accountingUsageKind");
      expect(serialized).not.toHaveProperty("accountingSample");
    }
  });

  test("absent costBasis is documented list estimate and missing fields remain absent", async () => {
    const { session, seen, queries } = await claude();
    const turn = await session.startTurn("partial");
    await flush();
    queries[0]!.emit({ ...result(20), modelUsage: { opus: { inputTokens: 20, costUSD: 0.2 } } });
    const final = await seen.terminal(turn.turnId);
    expect(final.accountingSample?.observations.map((entry) => entry.field)).toEqual([
      "inputTokens",
      "totalCostUsd",
    ]);
    expect(final.accountingSample?.observations.at(-1)?.pricing?.pricingSource).toBe("list");
    expect(
      (await record(await ledger(), "partial", final.accountingSample!)).nativeAccounting
        ?.unknownCoverage,
    ).toBe(true);
  });
});
