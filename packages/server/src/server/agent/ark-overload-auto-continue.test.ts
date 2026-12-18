import { describe, expect, it } from "vitest";
import { formatArkOverloadWaitDetail, isArkOverloadError } from "./ark-overload-auto-continue.js";

describe("isArkOverloadError", () => {
  it.each([
    [{ error: "当前模型访问量过大，请稍后重试 (3004)" }],
    [{ error: "request failed", code: "3004" }],
    [{ error: "request failed", code: "429" }],
    [
      {
        error:
          "[System Error] exceeded retry limit, last status: 429 Too Many Requests, request id: xxx",
      },
    ],
    [{ error: "429 Too Many Requests" }],
    [{ error: "rate limit exceeded" }],
  ])("recognizes transient overload failure %j", (failure) => {
    expect(isArkOverloadError(failure)).toBe(true);
  });

  it.each([
    [{ error: "invalid model id" }],
    [{ error: "request failed", code: "126" }],
    [{ error: "request id: abc3004def failed" }],
    [{ error: "HTTP 500 internal server error" }],
  ])("ignores unrelated failure %j", (failure) => {
    expect(isArkOverloadError(failure)).toBe(false);
  });
});

describe("formatArkOverloadWaitDetail", () => {
  it("formats the wait duration and attempt counter", () => {
    expect(formatArkOverloadWaitDetail(60_000, 2, 5)).toBe(
      "模型访问量过大，60 秒后自动继续（2/5）",
    );
  });
});
