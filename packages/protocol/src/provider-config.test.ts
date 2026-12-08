import { describe, expect, test } from "vitest";
import { ProviderOverridesSchema } from "./provider-config.js";

describe("ProviderOverridesSchema extends validation", () => {
  test('accepts extends: "terminal-tui" without requiring command', () => {
    const result = ProviderOverridesSchema.safeParse({
      reasonix: { extends: "terminal-tui", label: "Reasonix" },
    });

    expect(result.success).toBe(true);
    if (!result.success) {
      expect(result.error.issues).toEqual([]);
    }
  });

  test('accepts extends: "command-runner" without requiring command', () => {
    const result = ProviderOverridesSchema.safeParse({
      mir: { extends: "command-runner", label: "Mir" },
    });

    expect(result.success).toBe(true);
    if (!result.success) {
      expect(result.error.issues).toEqual([]);
    }
  });

  test('accepts extends: "remote-backend" without requiring command', () => {
    const result = ProviderOverridesSchema.safeParse({
      mira: { extends: "remote-backend", label: "Mira" },
    });

    expect(result.success).toBe(true);
    if (!result.success) {
      expect(result.error.issues).toEqual([]);
    }
  });

  test("still rejects unknown extends values", () => {
    const result = ProviderOverridesSchema.safeParse({
      reasonix: { extends: "unknown-provider", label: "Reasonix" },
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual([
        expect.objectContaining({
          path: ["reasonix", "extends"],
          message: 'Provider "reasonix" extends unknown provider "unknown-provider".',
        }),
      ]);
    }
  });
});
