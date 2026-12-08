import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import { CodexNativeAccounting } from "./codex-native-accounting.js";

describe("Codex retired response retention", () => {
  test.each([128, 255])(
    "explicit logical ownership cannot reuse retired response %i beyond 128",
    (reusedIndex) => {
      const accounting = new CodexNativeAccounting();
      accounting.acquire("thread", true);
      const ids = Array.from({ length: 256 }, () => randomUUID());
      for (const [index, id] of ids.entries()) {
        accounting.begin(`logical-${index}`);
        accounting.awaitingNativeStart();
        accounting.ownNativeTurn("thread", id, `logical-${index}`);
        expect(accounting.owns("thread", id)).toBe(true);
        accounting.finishNative("thread", id, false);
      }
      accounting.begin("successor");
      accounting.awaitingNativeStart();
      accounting.ownNativeTurn("thread", ids[reusedIndex]!, "successor");
      expect(accounting.owns("thread", ids[reusedIndex]!)).toBe(false);
      expect(accounting.hasOwnedNativeTurn()).toBe(false);
      const fresh = randomUUID();
      accounting.ownNativeTurn("thread", fresh, "successor");
      expect(accounting.owns("thread", fresh)).toBe(true);
    },
  );
});
