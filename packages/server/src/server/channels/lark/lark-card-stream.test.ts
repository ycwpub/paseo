import { describe, expect, it, vi } from "vitest";
import { getEventListeners } from "node:events";
import { LarkCardStream } from "./lark-card-stream.js";

function ports() {
  return {
    create: vi.fn(async () => "card-1"),
    send: vi.fn(async () => ({ messageId: "om-1", threadId: null })),
    content: vi.fn(async (_card: string, _text: string, _seq: number, _signal?: AbortSignal) => {}),
    finalize: vi.fn(
      async (_card: string, _seq: number, _summary: string, _signal?: AbortSignal) => {},
    ),
    patch: vi.fn(async (_message: string, _text: string, _signal?: AbortSignal) => {}),
    revoke: vi.fn(async () => {}),
  };
}

describe("Lark bounded native CardKit streaming", () => {
  it.each(["content", "patch"] as const)(
    "ends an active noncooperating %s pump at the product deadline before releasing the adapter",
    async (phase) => {
      vi.useFakeTimers();
      const api = ports();
      if (phase === "patch") api.create.mockRejectedValue(new Error("unsupported"));
      let release!: () => void;
      api[phase].mockImplementationOnce(() => new Promise<void>((done) => (release = done)));
      const onClosed = vi.fn();
      const stream = await LarkCardStream.start(api, { onClosed });
      try {
        stream.setText("active");
        stream.setText("queued");
        await vi.advanceTimersByTimeAsync(0);
        const signal = api[phase].mock.calls[0]!.at(-1) as AbortSignal;
        await vi.advanceTimersByTimeAsync(60_000);
        const state = stream as unknown as { pending: unknown; pumping: unknown; state: string };
        expect(state).toMatchObject({ state: "closed", pending: null, pumping: null });
        expect(onClosed).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        expect(signal.aborted).toBe(true);
        expect(getEventListeners(signal, "abort")).toHaveLength(0);
        await expect(stream.setText("late")).rejects.toThrow("closed");
        await expect(stream.finish("late")).rejects.toThrow();
        const calls = [api.content.mock.calls.length, api.patch.mock.calls.length];
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect([api.content.mock.calls.length, api.patch.mock.calls.length]).toEqual(calls);
        expect(api.finalize).not.toHaveBeenCalled();
        await Promise.all([stream.halt(), stream.revoke(), stream.revoke()]);
        expect(onClosed).toHaveBeenCalledTimes(1);
        expect(api.revoke).toHaveBeenCalledTimes(1);
      } finally {
        release();
        await stream.halt();
        vi.useRealTimers();
      }
    },
  );

  it("halts queued writes during shutdown without revoking the visible message", async () => {
    const api = ports();
    let release!: () => void;
    api.content.mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          release = done;
        }),
    );
    const stream = await LarkCardStream.start(api);
    await stream.setText("first");
    await stream.setText("queued");
    const halting = stream.halt();
    release();
    await halting;
    expect(api.content).toHaveBeenCalledTimes(1);
    expect(api.finalize).not.toHaveBeenCalled();
    expect(api.revoke).not.toHaveBeenCalled();
  });
  it("restarts the pump when a snapshot arrives between drain and finally cleanup", async () => {
    const api = ports();
    const stream = await LarkCardStream.start(api);
    await stream.setText("a");
    const setNextSnapshot = async () => await stream.setText("b");
    queueMicrotask(() => queueMicrotask(setNextSnapshot));
    await vi.waitFor(() => expect(api.content).toHaveBeenCalledTimes(2));
    expect(api.content.mock.calls[1]![1]).toBe("b");
    await stream.finish("b");
  });
  it("coalesces pending snapshots and orders final content before exactly one terminal settings call", async () => {
    const api = ports();
    let release!: () => void;
    api.content.mockImplementationOnce(
      async () =>
        new Promise<void>((done) => {
          release = done;
        }),
    );
    const stream = await LarkCardStream.start(api);
    await stream.setText("a");
    await vi.waitFor(() => expect(api.content).toHaveBeenCalledTimes(1));
    for (let i = 0; i < 1000; i++) await stream.setText(`a-${i}`);
    const finishing = stream.finish("final");
    release();
    await finishing;
    await stream.finish("final");
    expect(api.content.mock.calls.map((call) => call.slice(1, 3))).toEqual([
      ["a", 1],
      ["final", 2],
    ]);
    expect(api.finalize).toHaveBeenCalledExactlyOnceWith(
      "card-1",
      3,
      "final",
      expect.any(AbortSignal),
    );
    await expect(stream.setText("late")).rejects.toThrow("closed");
  });

  it("falls back before delivery when CardKit is unavailable", async () => {
    const api = ports();
    api.create.mockRejectedValue(new Error("CardKit unsupported"));
    const stream = await LarkCardStream.start(api);
    await stream.setText("answer");
    await stream.finish("answer");
    expect(api.send).toHaveBeenCalledExactlyOnceWith(null, expect.any(AbortSignal));
    expect(api.patch).toHaveBeenLastCalledWith("om-1", "answer", expect.any(AbortSignal));
    expect(api.finalize).not.toHaveBeenCalled();
  });

  it("falls back on native update failure, finalizes native cursor, and uses the same message", async () => {
    const api = ports();
    api.content.mockRejectedValue(new Error("missing scope"));
    const stream = await LarkCardStream.start(api);
    await stream.finish("answer");
    expect(api.patch).toHaveBeenCalledWith("om-1", "answer", expect.any(AbortSignal));
    expect(api.finalize).toHaveBeenCalledTimes(1);
    expect(api.send).toHaveBeenCalledTimes(1);
  });

  it("bounds content and refuses fallback after ambiguous message send failure", async () => {
    const api = ports();
    const stream = await LarkCardStream.start(api, { maxBytes: 16 });
    await expect(stream.setText("a".repeat(17))).rejects.toThrow("limit");
    await stream.finish("ok");
    api.send.mockRejectedValue(new Error("unknown outcome"));
    await expect(LarkCardStream.start(api)).rejects.toThrow("unknown outcome");
    expect(api.send).toHaveBeenCalledTimes(2);
  });

  it("waits for in-flight content before revoke and does not finalize or accept more chunks", async () => {
    const api = ports();
    let release!: () => void;
    api.content.mockImplementationOnce(
      async () =>
        new Promise<void>((done) => {
          release = done;
        }),
    );
    const stream = await LarkCardStream.start(api);
    await stream.setText("a");
    await vi.waitFor(() => expect(api.content).toHaveBeenCalledTimes(1));
    const revoking = stream.revoke();
    expect(api.revoke).not.toHaveBeenCalled();
    release();
    await revoking;
    expect(api.revoke).toHaveBeenCalledTimes(1);
    expect(api.finalize).not.toHaveBeenCalled();
    await expect(stream.setText("late")).rejects.toThrow("closed");
  });

  it("falls back to a final static card when terminal settings fail", async () => {
    const api = ports();
    api.finalize.mockRejectedValue(new Error("settings unavailable"));
    const stream = await LarkCardStream.start(api);
    await stream.finish("final");
    expect(api.patch).toHaveBeenCalledExactlyOnceWith("om-1", "final", expect.any(AbortSignal));
  });

  it("orders revoke after in-flight finalization and single-flights duplicate revoke", async () => {
    const api = ports();
    let release!: () => void;
    api.finalize.mockImplementationOnce(
      async () =>
        new Promise<void>((done) => {
          release = done;
        }),
    );
    const stream = await LarkCardStream.start(api);
    const finishing = stream.finish("final");
    await vi.waitFor(() => expect(api.finalize).toHaveBeenCalledTimes(1));
    const revoking = stream.revoke();
    await Promise.resolve();
    expect(api.revoke).not.toHaveBeenCalled();
    release();
    await Promise.all([finishing, revoking]);
    await stream.revoke();
    expect(api.revoke).toHaveBeenCalledTimes(1);
  });
});
