import { describe, expect, it } from "vitest";
import {
  hasLegacyArkWireVersionPath,
  normalizeAggregatorBaseUrl,
  resolveAggregatorTargetUrl,
  resolveAggregatorWirePath,
} from "./model-aggregator-endpoint.js";

describe("model aggregator endpoint mapping", () => {
  it("maps ferry wire APIs under its shared /v1 base", () => {
    expect(resolveAggregatorWirePath("ferry", "http://127.0.0.1:8790/v1", "responses")).toBe(
      "/v1/responses",
    );
    expect(resolveAggregatorWirePath("ferry", "http://127.0.0.1:8790/v1", "chat_completions")).toBe(
      "/v1/chat/completions",
    );
    expect(resolveAggregatorWirePath("ferry", "http://127.0.0.1:8790/v1", "messages")).toBe(
      "/v1/messages",
    );
  });

  it("maps ark wire APIs from the shared /api prefix without storing /v3", () => {
    expect(
      resolveAggregatorTargetUrl(
        { sourceType: "ark", baseUrl: "https://ark.example/api" },
        "responses",
      ),
    ).toBe("https://ark.example/api/v3/responses");
    expect(
      resolveAggregatorTargetUrl(
        { sourceType: "ark", baseUrl: "https://ark.example/api" },
        "chat_completions",
      ),
    ).toBe("https://ark.example/api/v3/chat/completions");
    expect(
      resolveAggregatorTargetUrl(
        { sourceType: "ark", baseUrl: "https://ark.example/api" },
        "messages",
      ),
    ).toBe("https://ark.example/api/compatible/v1/messages");
  });

  it("maps custom third-party wire APIs under its own base path", () => {
    expect(
      resolveAggregatorTargetUrl(
        { sourceType: "custom", baseUrl: "https://thirdparty.example/v1" },
        "responses",
      ),
    ).toBe("https://thirdparty.example/v1/responses");
    expect(
      resolveAggregatorTargetUrl(
        { sourceType: "custom", baseUrl: "https://thirdparty.example/v1/" },
        "chat_completions",
      ),
    ).toBe("https://thirdparty.example/v1/chat/completions");
    expect(
      resolveAggregatorTargetUrl(
        { sourceType: "custom", baseUrl: "https://thirdparty.example/anthropic" },
        "messages",
      ),
    ).toBe("https://thirdparty.example/anthropic/messages");
  });

  it("normalizes legacy ark bases and reports legacy /v3 paths", () => {
    expect(normalizeAggregatorBaseUrl("ark", "https://ark.example/api/v3/")).toBe(
      "https://ark.example/api",
    );
    expect(normalizeAggregatorBaseUrl("ark", "https://ark.example/api/compatible/v1")).toBe(
      "https://ark.example/api",
    );
    expect(hasLegacyArkWireVersionPath("https://ark.example/api/v3")).toBe(true);
    expect(hasLegacyArkWireVersionPath("https://ark.example/api")).toBe(false);
  });
});
