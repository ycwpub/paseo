import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelFailover, isModelUnavailable } from "./failover.js";

const models = [
  { provider: "a", model: "high", priority: 10 },
  { provider: "b", model: "low", priority: 100 },
];
afterEach(() => vi.useRealTimers());
function waitForAbort(signal: AbortSignal) {
  return new Promise<void>((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
  );
}
describe("model failover", () => {
  it("chooses the smallest priority number, falls back, probes and returns to the recovered model", async () => {
    vi.useFakeTimers();
    const probe = vi.fn().mockResolvedValue(undefined);
    const router = new ModelFailover(probe, { probeIntervalMs: 100, probeTimeoutMs: 50 });
    const calls: string[] = [];
    const result = await router.execute(models, "/project", async (candidate) => {
      calls.push(candidate.model);
      if (candidate.model === "high") throw new Error("HTTP 503 service unavailable");
      return "answer";
    });
    expect(result).toBe("answer");
    expect(calls).toEqual(["high", "low"]);
    expect(router.select(models, "/project")?.model).toBe("low");
    expect(router.select(models, "/other")?.model).toBe("high");
    await vi.advanceTimersByTimeAsync(100);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(router.select(models, "/project")?.model).toBe("high");
    router.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("backs off failed or timed out probes and aborts them on shutdown", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const probe = vi.fn(async (_candidate, _cwd, value: AbortSignal) => {
      signal = value;
      await waitForAbort(value);
    });
    const router = new ModelFailover(probe, { probeIntervalMs: 100, probeTimeoutMs: 50 });
    router.fail(models[0]!, "/p", new Error("rate limit 429"));
    await vi.advanceTimersByTimeAsync(150);
    expect(signal?.aborted).toBe(true);
    expect(router.select(models, "/p")?.model).toBe("low");
    await vi.advanceTimersByTimeAsync(200);
    expect(probe).toHaveBeenCalledTimes(2);
    router.stop();
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("does not overlap probes when a provider ignores cancellation", async () => {
    vi.useFakeTimers();
    const probe = vi.fn(async () => new Promise<void>(() => {}));
    const router = new ModelFailover(probe, { probeIntervalMs: 100, probeTimeoutMs: 50 });
    router.fail(models[0]!, "/p", new Error("503 unavailable"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(probe).toHaveBeenCalledTimes(1);
    router.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("preserves cancellation, permissions, project and attachment errors without retry", async () => {
    for (const message of [
      "Aborted",
      "permission denied",
      "Project directory missing",
      "attachment timeout",
    ]) {
      const router = new ModelFailover(async () => {});
      const attempt = vi.fn().mockRejectedValue(new Error(message));
      await expect(router.execute(models, "/p", attempt)).rejects.toThrow(message);
      expect(attempt).toHaveBeenCalledTimes(1);
      router.stop();
    }
    expect(isModelUnavailable(new Error("model not found"))).toBe(true);
  });
  it("classifies Ark 3004 / 访问量过大 as unavailable for candidate failover", () => {
    expect(isModelUnavailable(new Error("当前模型访问量过大，请稍后重试 (3004)"))).toBe(true);
    expect(isModelUnavailable(new Error("ark error code: 3004"))).toBe(true);
    expect(
      isModelUnavailable(
        new Error("[System Error] exceeded retry limit, last status: 429 Too Many Requests"),
      ),
    ).toBe(true);
    // Tool-replay guard keeps its own non-failover classification.
    expect(
      isModelUnavailable(
        new Error("Task has already executed tools; automatic replay stopped: (3004)"),
      ),
    ).toBe(false);
  });
  it("classifies task concurrency lock timeouts as unavailable but keeps cancellations non-failover", () => {
    expect(
      isModelUnavailable(new Error('Timed out waiting for model concurrency lock "model:ark:ep"')),
    ).toBe(true);
    expect(
      isModelUnavailable(new Error("Agent run canceled while waiting for model concurrency lock")),
    ).toBe(false);
  });
  it("honors the caller's failover decision for lock timeouts", async () => {
    const router = new ModelFailover(async () => {});
    const attempt = vi
      .fn()
      .mockRejectedValue(new Error('Timed out waiting for model concurrency lock "model:ark:ep"'));
    await expect(
      router.execute([models[0]!], "/p", attempt, undefined, { shouldFailover: () => false }),
    ).rejects.toThrow(/Timed out waiting for model concurrency lock/);
    expect(router.select([models[0]!], "/p")?.model).toBe("high");
    router.stop();
  });
  it("fails over from an Ark 3004 candidate to the next model", async () => {
    const router = new ModelFailover(async () => {});
    const calls: string[] = [];
    const result = await router.execute(models, "/project", async (candidate) => {
      calls.push(`${candidate.provider}/${candidate.model}`);
      if (candidate.provider === "a") throw new Error("当前模型访问量过大，请稍后重试 (3004)");
      return "ok";
    });
    expect(result).toBe("ok");
    expect(calls).toEqual(["a/high", "b/low"]);
    router.stop();
  });
  it("keeps stable ties, reports all failures and never retries an aborted request", async () => {
    const router = new ModelFailover(async () => {});
    const attempt = vi.fn().mockRejectedValue(new Error("503 unavailable"));
    await expect(router.execute(models, "/p", attempt)).rejects.toThrow(/a\/high.*b\/low/s);
    expect(attempt).toHaveBeenCalledTimes(2);
    const signal = AbortSignal.abort();
    await expect(router.execute(models, "/other", attempt, signal)).rejects.toThrow();
    expect(attempt).toHaveBeenCalledTimes(2);
    router.stop();
  });
});
