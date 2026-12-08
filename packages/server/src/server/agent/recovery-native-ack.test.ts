import { describe, expect, it } from "vitest";
import {
  RecoveryNativeAck,
  awaitRecoveryStart,
  recoveryNativeAckTimeout,
} from "./recovery-native-ack.js";

function authority() {
  const abort = new AbortController();
  let current = true;
  const context = {
    signal: abort.signal,
    assertCurrent: () => {
      if (!current) throw new Error("owner lost");
    },
    submitted: () => {},
  };
  return {
    context,
    abort,
    lose: () => {
      current = false;
    },
  };
}

describe("recovery native proof waiter", () => {
  it("uses a finite independent deadline and rejects invalid injected limits", () => {
    expect(recoveryNativeAckTimeout()).toBe(5000);
    expect(recoveryNativeAckTimeout({ nativeAckTimeoutMs: 100 })).toBe(100);
    for (const nativeAckTimeoutMs of [0, -1, Infinity, NaN, 30_001])
      expect(() => recoveryNativeAckTimeout({ nativeAckTimeoutMs })).toThrow("deadline");
  });
  it("records foreign and historical identities before admission without recycling", async () => {
    const ack = new RecoveryNativeAck();
    const ingress = {};
    const a = authority();
    const first = ack.begin(a.context);
    ack.submitted(
      "local",
      () => true,
      (raw, source) => raw === "owned" && source === ingress,
    );
    ack.observe("foreign", "unowned", ingress);
    ack.observe("foreign", "owned", ingress);
    ack.observe("fresh", "owned", ingress);
    expect(await first.wait()).toEqual({ turnId: "local", nativeReplyId: "fresh" });
    first.dispose();
    const next = ack.begin(a.context);
    ack.submitted(
      "next",
      () => true,
      () => true,
    );
    ack.observe("fresh", "owned", ingress);
    ack.fail("no fresh reply");
    await expect(next.wait()).rejects.toThrow("no fresh reply");
    next.dispose();
  });

  it("abort removes the waiter and late proof cannot settle a later owner", async () => {
    const ack = new RecoveryNativeAck();
    const a = authority();
    const first = ack.begin(a.context);
    ack.submitted(
      "local",
      () => true,
      () => true,
    );
    const wait = first.wait();
    a.abort.abort(new Error("canceled"));
    await expect(wait).rejects.toThrow("canceled");
    first.dispose();
    ack.observe("late", {}, {});
    const b = authority();
    const second = ack.begin(b.context);
    ack.submitted(
      "successor",
      () => true,
      () => true,
    );
    ack.observe("late", {}, {});
    ack.fail("old identity");
    await expect(second.wait()).rejects.toThrow("old identity");
    second.dispose();
  });

  it("a proof cannot outlive its actual provider owner", async () => {
    const ack = new RecoveryNativeAck();
    const a = authority();
    const attempt = ack.begin(a.context);
    let owns = true;
    ack.submitted(
      "local",
      () => owns,
      () => true,
    );
    ack.observe("fresh", {}, {});
    owns = false;
    await expect(attempt.wait()).rejects.toThrow("ownership expired");
    attempt.dispose();
  });

  it("fences late resolved operations after public authority loss", async () => {
    const a = authority();
    let resolve!: (value: string) => void;
    const operation = new Promise<string>((done) => {
      resolve = done;
    });
    const wait = awaitRecoveryStart(operation, a.context);
    a.lose();
    resolve("submitted");
    await expect(wait).rejects.toThrow("owner lost");
  });
});
