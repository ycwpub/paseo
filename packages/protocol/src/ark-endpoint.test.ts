import { describe, expect, it } from "vitest";
import {
  isLegacyArkV3BaseUrl,
  resolveArkNativeBaseUrl,
  resolveArkWireBaseUrl,
  resolveArkWireUrl,
} from "./ark-endpoint.js";

const publicPrefix = "https://ark-cn-beijing.bytedance.net/api";
const legacyPrefix = "https://ark-cn-beijing.bytedance.net/api/v3";

describe("Ark endpoint resolution", () => {
  it.each([
    ["responses", "https://ark-cn-beijing.bytedance.net/api/v3", "/api/v3/responses"],
    ["chat_completions", "https://ark-cn-beijing.bytedance.net/api/v3", "/api/v3/chat/completions"],
    [
      "messages",
      "https://ark-cn-beijing.bytedance.net/api/compatible/v1",
      "/api/compatible/v1/messages",
    ],
  ] as const)("maps the shared /api prefix for %s", (wire, base, route) => {
    expect(resolveArkWireBaseUrl(publicPrefix, wire)).toBe(base);
    expect(resolveArkWireUrl(publicPrefix, wire)).toBe(
      "https://ark-cn-beijing.bytedance.net" + route,
    );
  });

  it("derives the native CLI base for each Agent", () => {
    expect(resolveArkNativeBaseUrl(publicPrefix, "codex")).toBe(legacyPrefix);
    expect(resolveArkNativeBaseUrl(publicPrefix, "traecli")).toBe(legacyPrefix);
    expect(resolveArkNativeBaseUrl(publicPrefix, "opencode")).toBe(legacyPrefix);
    expect(resolveArkNativeBaseUrl(publicPrefix, "claude")).toBe(
      "https://ark-cn-beijing.bytedance.net/api/compatible",
    );
  });

  it("keeps legacy /api/v3 and arbitrary proxy URLs unchanged", () => {
    expect(resolveArkWireBaseUrl(legacyPrefix, "responses")).toBe(legacyPrefix);
    expect(resolveArkWireUrl(legacyPrefix, "responses")).toBe(legacyPrefix + "/responses");
    expect(resolveArkNativeBaseUrl(legacyPrefix, "claude")).toBe(legacyPrefix);
    expect(isLegacyArkV3BaseUrl(legacyPrefix)).toBe(true);
    expect(isLegacyArkV3BaseUrl(publicPrefix)).toBe(false);
    expect(resolveArkWireBaseUrl("https://proxy.example/v1", "chat_completions")).toBe(
      "https://proxy.example/v1",
    );
    expect(resolveArkWireUrl("https://proxy.example/v1", "chat_completions")).toBe(
      "https://proxy.example/v1/chat/completions",
    );
    expect(resolveArkNativeBaseUrl("https://proxy.example/v1", "claude")).toBe(
      "https://proxy.example/v1",
    );
  });

  it("does not apply Ark paths to a non-Ark host that happens to use /api", () => {
    expect(resolveArkWireUrl("https://example.com/api", "responses")).toBe(
      "https://example.com/api/responses",
    );
    expect(resolveArkNativeBaseUrl("https://example.com/api", "claude")).toBe(
      "https://example.com/api",
    );
  });
});
