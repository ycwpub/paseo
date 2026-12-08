import { describe, expect, it } from "vitest";
import { codexProviderWait, claudeProviderWait, openCodeProviderWait } from "./native-wait.js";

describe("native wait structured evidence only", () => {
  it.each(["serverOverloaded", "flexUnavailable", "policyCapacityUnavailable"])(
    "accepts Codex capacity enum %s",
    (code) => expect(codexProviderWait(code)).toEqual({ subtype: "capacity", code }),
  );
  it.each(["rateLimitExceeded", "usageLimitExceeded", "sessionBudgetExceeded"])(
    "accepts Codex limit enum %s",
    (code) => expect(codexProviderWait(code)).toEqual({ subtype: "limit", code }),
  );
  it.each([
    "contextWindowExceeded",
    "capacity unavailable",
    "serverError",
    { serverOverloaded: {} },
    { httpConnectionFailed: { httpStatusCode: 503 } },
    null,
  ])("rejects unsupported Codex error info %j", (raw) =>
    expect(codexProviderWait(raw)).toBeUndefined(),
  );
  it("accepts Claude typed root error but bounds optional retry hints", () => {
    expect(claudeProviderWait("overloaded", 300)).toEqual({
      subtype: "capacity",
      code: "overloaded",
      retryAfterMs: 300,
    });
    expect(claudeProviderWait("rate_limit", Infinity)).toEqual({
      subtype: "limit",
      code: "rate_limit",
    });
    expect(claudeProviderWait("server_error", 100)).toBeUndefined();
  });
  it("accepts OpenCode typed API 429 only, not retry text or generic 503", () => {
    expect(openCodeProviderWait({ name: "APIError", data: { statusCode: 429 } })).toEqual({
      subtype: "limit",
      code: "http-429",
    });
    expect(
      openCodeProviderWait({ name: "APIError", data: { statusCode: 503, message: "overloaded" } }),
    ).toBeUndefined();
    expect(
      openCodeProviderWait({ type: "retry", message: "rate limit", attempt: 1 }),
    ).toBeUndefined();
  });
});
