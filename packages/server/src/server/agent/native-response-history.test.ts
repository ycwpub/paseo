import { describe, expect, test } from "vitest";
import {
  NativeResponseHistory,
  NATIVE_RESPONSE_HISTORY_BYTES,
  NATIVE_RESPONSE_HISTORY_CAPACITY,
} from "./native-response-history.js";

function id(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
}

describe("bounded conservative native response history", () => {
  test("retains every inserted identity beyond 128 without eviction", () => {
    const history = new NativeResponseHistory();
    for (let index = 0; index < 1024; index++) history.add(id(index));
    for (let index = 0; index < 1024; index++) expect(history.mayHaveSeen(id(index))).toBe(true);
    expect(history.mayHaveSeen(id(1_000_000))).toBe(false);
    expect(history.byteLength).toBe(NATIVE_RESPONSE_HISTORY_BYTES);
    expect(history.saturated).toBe(false);
  });

  test("pre-response snapshots cannot be changed by same-chunk notification observation", () => {
    const history = new NativeResponseHistory();
    history.add(id(1));
    const previous = history.snapshot();
    history.add(id(2));
    expect(previous.mayHaveSeen(id(1))).toBe(true);
    expect(previous.mayHaveSeen(id(2))).toBe(false);
    expect(history.mayHaveSeen(id(2))).toBe(true);
  });

  test("possible collisions are ambiguous, never identity proof, and saturation rejects all", () => {
    const history = new NativeResponseHistory();
    const inserted: string[] = [];
    let index = 0;
    while (history.recordedCount < NATIVE_RESPONSE_HISTORY_CAPACITY - 1) {
      const value = id(index++);
      history.add(value);
      inserted.push(value);
    }
    let collision: string | undefined;
    for (let candidate = 1_000_000; candidate < 3_000_000; candidate++) {
      if (history.mayHaveSeen(id(candidate))) {
        collision = id(candidate);
        break;
      }
    }
    expect(collision).toBeDefined();
    const count = history.recordedCount;
    history.add(collision!);
    expect(history.recordedCount).toBe(count);
    const previous = history.snapshot();
    while (!history.saturated) history.add(id(index++));
    expect(history.recordedCount).toBe(NATIVE_RESPONSE_HISTORY_CAPACITY);
    expect(history.byteLength).toBe(NATIVE_RESPONSE_HISTORY_BYTES);
    expect(previous.saturated).toBe(false);
    expect(history.mayHaveSeen("never returned by the native transport")).toBe(true);
    for (const value of inserted) expect(history.mayHaveSeen(value)).toBe(true);
    history.add("another new response");
    expect(history.recordedCount).toBe(NATIVE_RESPONSE_HISTORY_CAPACITY);
  });
});
