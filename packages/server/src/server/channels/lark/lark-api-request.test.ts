import { describe, expect, test, vi } from "vitest";
import {
  describeLarkApiError,
  mapLarkRequestsWithConcurrency,
  parseLarkRateLimitReset,
  withLarkReadRetry,
  withLarkRateLimitRetry,
} from "./lark-api-request.js";

function rateLimitError(reset = "2") {
  return {
    response: {
      data: {
        code: 99991400,
        msg: "request trigger frequency limit",
        log_id: "log-1",
      },
      headers: {
        "x-ogw-ratelimit-reset": reset,
        authorization: "Bearer secret-user-token",
      },
    },
  };
}

describe("Lark API request controls", () => {
  test("keeps DNS and gateway failure metadata without retaining Axios request data", () => {
    const error = describeLarkApiError(
      Object.assign(new Error("private request"), {
        code: "ERR_NETWORK",
        cause: { code: "ENOTFOUND", hostname: "private host" },
        config: { headers: { Authorization: "Bearer SECRET" } },
        response: { status: 503 },
      }),
    );
    expect(error).toMatchObject({ transportCode: "ENOTFOUND", httpStatus: 503, code: null });
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain("SECRET");
    expect(JSON.stringify(error)).not.toContain("private host");
  });

  test("rejects arbitrary strings and invalid HTTP status as diagnostic metadata", () => {
    expect(
      describeLarkApiError({ code: "Bearer SECRET", response: { status: 999 } }),
    ).toMatchObject({ transportCode: null, httpStatus: null });
  });

  test("recovers a read after transient DNS failures with bounded backoff", async () => {
    let attempts = 0;
    const sleep = vi.fn(async () => undefined);
    const result = await withLarkReadRetry(
      async () => {
        attempts += 1;
        if (attempts < 3)
          throw Object.assign(new Error("getaddrinfo failed"), { code: "ENOTFOUND" });
        return "ok";
      },
      { sleep },
    );
    expect(result).toBe("ok");
    expect(attempts).toBe(3);
    expect(sleep.mock.calls.map(([delay]) => delay)).toEqual([500, 1_000]);
  });

  test("stops a persistently failing read after three attempts", async () => {
    const operation = vi.fn(async () => {
      throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    });
    const sleep = vi.fn(async () => undefined);
    await expect(withLarkReadRetry(operation, { sleep })).rejects.toMatchObject({
      transportCode: "ECONNRESET",
    });
    expect(operation).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  test.each([408, 502, 503, 504])("retries transient HTTP %s reads", async (status) => {
    const operation = vi
      .fn()
      .mockRejectedValueOnce({ response: { status } })
      .mockResolvedValue("ok");
    await expect(withLarkReadRetry(operation, { sleep: async () => undefined })).resolves.toBe(
      "ok",
    );
    expect(operation).toHaveBeenCalledTimes(2);
  });

  test("retries a connection reset after successful HTTP headers but before the body completes", async () => {
    const operation = vi
      .fn()
      .mockRejectedValueOnce({ code: "ECONNRESET", response: { status: 200 } })
      .mockResolvedValue("complete");
    await expect(withLarkReadRetry(operation, { sleep: async () => undefined })).resolves.toBe(
      "complete",
    );
    expect(operation).toHaveBeenCalledTimes(2);
  });

  test.each([
    { code: "CERT_HAS_EXPIRED" },
    { code: "ERR_CANCELED" },
    { code: "CERT_HAS_EXPIRED", response: { status: 503 } },
    { code: "ERR_CANCELED", response: { status: 503 } },
    new Error("unknown network failure"),
    { response: { status: 401 } },
    { response: { status: 403 } },
    { code: "ECONNRESET", response: { status: 401 } },
    { code: "ECONNRESET", response: { status: 403 } },
    { response: { status: 429 } },
    { response: { status: 503, data: { code: 99991672 } } },
    rateLimitError(),
  ])("does not retry permanent, unknown, or business failures: %j", async (error) => {
    const operation = vi.fn().mockRejectedValue(error);
    const sleep = vi.fn(async () => undefined);
    await expect(withLarkReadRetry(operation, { sleep })).rejects.toBeInstanceOf(Error);
    expect(operation).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test("extracts rate-limit details without retaining the original token-bearing error", () => {
    const error = describeLarkApiError(rateLimitError());

    expect(error).toMatchObject({
      code: 99991400,
      logId: "log-1",
      retryAfterMs: 2_000,
    });
    expect(error.message).toContain("request trigger frequency limit");
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain("secret-user-token");
  });

  test("redacts bearer tokens embedded in provider error messages", () => {
    const error = describeLarkApiError(
      new Error("request failed with Authorization: Bearer secret-user-token"),
    );

    expect(error.message).toContain("Bearer [redacted]");
    expect(error.message).not.toContain("secret-user-token");
  });

  test("parses relative and epoch reset headers", () => {
    expect(parseLarkRateLimitReset({ "X-Ogw-Ratelimit-Reset": "3" }, 1_000)).toBe(3_000);
    expect(
      parseLarkRateLimitReset({ "x-ogw-ratelimit-reset": "2000000000" }, 1_999_999_999_000),
    ).toBe(1_000);
  });

  test("waits for the provider reset before retrying a rate-limited request", async () => {
    const operation = vi.fn().mockRejectedValueOnce(rateLimitError("4")).mockResolvedValue("ok");
    const sleep = vi.fn(async () => undefined);

    await expect(withLarkRateLimitRetry(operation, { sleep })).resolves.toBe("ok");
    expect(sleep).toHaveBeenCalledWith(4_000);
    expect(operation).toHaveBeenCalledTimes(2);
  });

  test("limits detail request concurrency and keeps successful items", async () => {
    let active = 0;
    let maximumActive = 0;
    const result = await mapLarkRequestsWithConcurrency([1, 2, 3, 4, 5], 2, async (value) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await Promise.resolve();
      active -= 1;
      if (value === 3) throw new Error("single item failed");
      return value * 2;
    });

    expect(maximumActive).toBe(2);
    expect(result.values.sort((left, right) => left - right)).toEqual([2, 4, 8, 10]);
    expect(result.errors).toHaveLength(1);
  });
});
